"""TM-313: the hourly jobs, run by the API service itself.

The architecture is one always-on service on Render (`docs/kickoff/09-architecture.md` section 7);
Procrastinate is planned there but not wired in. Until it is, the smallest runner that fits is a
background thread in that service: `TAMAL_HOURLY_JOBS=on` starts it with the app (`main.py`'s
lifespan) and it runs each job once an hour, the first one minute after the start; off or unset
runs nothing (tests, local runs, the mock). Each job keeps its own database lock, so a second
process or worker that also runs them does no harm: its run is skipped.

A job that raises is logged at ERROR with its exception class only (a message can carry a
connection string or a value) and the next job still runs; the next hour tries again. Each job
gets the thread's stop event and checks it between its steps, so a shutdown waits for one step,
not a whole run (#355); the lifespan waits for it off the event loop.

Jobs today: the POS sales-fact re-project (`mermia_api.pos.reproject_job.run_job`, on
`TAMAL_DB_URL`, which must be a direct or session-mode URL), then the cleanup of PIN session
token rows that expired long ago (`mermia_api.pin_token_cleanup.run_job`, #593).

TM-182: the same switch also starts a second runner, `depletion_from_env`, whose one job takes the
sales sent to the kitchen from the inventory (`mermia_api.depletion.run_job`) every 30 s, the
first run 5 s after the start. It is a separate thread so an hour-long re-project never delays it.
"""

from __future__ import annotations

import logging
import sys
import threading
from collections.abc import Callable, Mapping
from functools import partial

from mermia_api import depletion, pin_token_cleanup
from mermia_api.pos import reproject_job
from mermia_contracts import envvars

ENV = "TAMAL_HOURLY_JOBS"
EVERY_S = 3600.0
FIRST_AFTER_S = 60.0
STOP_WAIT_S = 30.0
DEPLETION_EVERY_S = 30.0
DEPLETION_FIRST_AFTER_S = 5.0

log = logging.getLogger(__name__)

Job = Callable[[threading.Event], object]
"""Takes the stop event: set when the service shuts down, so the job ends after its step."""

JOB_LOGGERS = (__name__, reproject_job.__name__, depletion.__name__, pin_token_cleanup.__name__)


class _StderrHandler(logging.StreamHandler):  # type: ignore[type-arg]
    """Writes to whatever `sys.stderr` is when a record is emitted."""

    def __init__(self) -> None:
        super().__init__(sys.stderr)

    @property
    def stream(self):  # type: ignore[no-untyped-def]
        return sys.stderr

    @stream.setter
    def stream(self, _value: object) -> None:
        pass


def configure_logging() -> None:
    """Lets the jobs' INFO lines (the hourly summary, one line a tenant, `hourly jobs started`)
    reach stderr. The API sets up no logging and uvicorn configures only its own loggers, so
    without this only WARNING and above show. Only the job loggers get a handler and the INFO
    level: every other module logs as before. Safe to call again."""
    for name in JOB_LOGGERS:
        logger = logging.getLogger(name)
        logger.setLevel(logging.INFO)
        if not any(isinstance(h, _StderrHandler) for h in logger.handlers):
            handler = _StderrHandler()
            handler.setFormatter(logging.Formatter("%(levelname)s:     %(name)s: %(message)s"))
            logger.addHandler(handler)


class HourlyJobs:
    """Runs `jobs` (name -> callable) one after another, every `every_s` seconds, on a daemon
    thread, until `stop`."""

    def __init__(
        self,
        jobs: Mapping[str, Job],
        *,
        every_s: float = EVERY_S,
        first_after_s: float = FIRST_AFTER_S,
        label: str = "hourly",
    ) -> None:
        self.jobs = dict(jobs)
        self._label = label
        self._every_s = every_s
        self._first_after_s = first_after_s
        self._stopping = threading.Event()
        self._thread: threading.Thread | None = None

    @property
    def running(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def start(self) -> None:
        if self.running:
            return
        self._stopping.clear()
        self._thread = threading.Thread(target=self._loop, name=f"tamal-{self._label}", daemon=True)
        self._thread.start()
        log.info("%s jobs started: %s", self._label, ", ".join(self.jobs))

    def stop(self) -> None:
        """Asks the thread and its running job to end, and waits for the job's step in progress
        (at most STOP_WAIT_S). It blocks: from async code, call it in a worker thread."""
        self._stopping.set()
        if self._thread is not None:
            self._thread.join(timeout=STOP_WAIT_S)

    def run_once(self) -> None:
        for name, job in self.jobs.items():
            if self._stopping.is_set():
                return
            try:
                job(self._stopping)
            except Exception as error:  # the thread must outlive any job's failure
                log.error("%s job %s failed: %s", self._label, name, type(error).__name__)

    def _loop(self) -> None:
        if self._stopping.wait(self._first_after_s):
            return
        while True:
            self.run_once()
            if self._stopping.wait(self._every_s):
                return


def _db_url(environ: Mapping[str, str]) -> str | None:
    """`TAMAL_DB_URL` (else the old `MERMIA_DB_URL`) when `TAMAL_HOURLY_JOBS` is on, None when off
    or unset. A value other than on or off, or on without a database URL, raises ValueError: the
    service does not start with a setting it would silently ignore."""
    value = environ.get(ENV, "off")
    if value == "off":
        return None
    if value != "on":
        raise ValueError(f"{ENV} must be on or off")
    db_url = envvars.read("DB_URL", environ)
    if not db_url:
        raise ValueError(f"{ENV}=on needs TAMAL_DB_URL")
    return db_url


def from_env(environ: Mapping[str, str]) -> HourlyJobs | None:
    """The service's hourly jobs, or None when `TAMAL_HOURLY_JOBS` is off or unset (`_db_url`)."""
    db_url = _db_url(environ)
    if db_url is None:
        return None
    tried = reproject_job.Tried()  # the re-project's memory between runs (#351)
    return HourlyJobs(
        {
            "pos sales re-project": partial(reproject_job.run_job, db_url, tried=tried),
            "pin token cleanup": partial(pin_token_cleanup.run_job, db_url),
        }
    )


def depletion_from_env(environ: Mapping[str, str]) -> HourlyJobs | None:
    """TM-182: the 30 s runner of the sale depletion, on the same switch as `from_env`."""
    db_url = _db_url(environ)
    if db_url is None:
        return None
    return HourlyJobs(
        {"sale depletion": partial(depletion.run_job, db_url)},
        every_s=DEPLETION_EVERY_S,
        first_after_s=DEPLETION_FIRST_AFTER_S,
        label="depletion",
    )
