"""TM-313: the service runs its hourly jobs itself, when the host turns them on.

`TAMAL_HOURLY_JOBS=on` starts one background thread in the API process (the one always-on
service) that runs each job once an hour; off or unset runs nothing. A job that fails is logged
with its exception class only, and the others still run.
"""

import asyncio
import logging
import logging.config
import threading
import time
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from mermia_api import depletion, hourly, main
from mermia_api.pos import reproject_job

URL = "postgresql://job@db.invalid:5432/postgres"


@pytest.mark.parametrize("environ", [{}, {hourly.ENV: "off"}])
def test_nothing_runs_unless_the_host_turns_it_on(environ: dict[str, str]) -> None:
    assert hourly.from_env({**environ, "MERMIA_DB_URL": URL}) is None


@pytest.mark.parametrize("environ", [{hourly.ENV: "yes", "MERMIA_DB_URL": URL}, {hourly.ENV: "on"}])
def test_a_bad_setting_stops_the_service_at_start(environ: dict[str, str]) -> None:
    with pytest.raises(ValueError, match=hourly.ENV):
        hourly.from_env(environ)


def test_the_new_database_setting_wins_and_the_old_one_still_works() -> None:
    new = "postgresql://job@new.invalid:5432/postgres"
    both = hourly.from_env({hourly.ENV: "on", "TAMAL_DB_URL": new, "MERMIA_DB_URL": URL})
    only_new = hourly.from_env({hourly.ENV: "on", "TAMAL_DB_URL": new})
    only_old = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert both is not None and only_new is not None and only_old is not None
    first = "pos sales re-project"
    assert both.jobs[first].args[0] == new  # type: ignore[attr-defined]
    assert only_new.jobs[first].args[0] == new  # type: ignore[attr-defined]
    assert only_old.jobs[first].args[0] == URL  # type: ignore[attr-defined]


def test_on_runs_the_pos_sales_re_project_and_the_pin_token_cleanup() -> None:
    jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert jobs is not None
    assert list(jobs.jobs) == ["pos sales re-project", "pin token cleanup"]


def test_the_re_project_keeps_one_memory_of_its_runs_from_hour_to_hour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#351: every run gets the same `Tried`, so a day tried last hour goes after one not tried."""
    seen: list[object] = []
    monkeypatch.setattr(
        reproject_job, "run_job", lambda _url, _stop=None, *, tried: seen.append(tried)
    )
    jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert jobs is not None
    jobs.run_once()
    jobs.run_once()
    assert len(seen) == 2 and seen[0] is seen[1] and isinstance(seen[0], reproject_job.Tried)


def test_a_failing_job_is_logged_by_class_and_the_others_still_run(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ran: list[str] = []

    def broken(_stop: threading.Event) -> None:
        raise RuntimeError("postgresql://job:secret@db.invalid")

    jobs = hourly.HourlyJobs({"broken": broken, "fine": lambda _stop: ran.append("fine")})
    caplog.set_level(logging.INFO, logger=hourly.__name__)

    jobs.run_once()

    assert ran == ["fine"]
    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert errors == ["hourly job broken failed: RuntimeError"]
    assert all(r.exc_info is None for r in caplog.records)  # no message, no traceback


def test_the_thread_runs_the_jobs_and_stops_when_asked() -> None:
    ran = threading.Event()
    jobs = hourly.HourlyJobs({"tick": lambda _stop: ran.set()}, every_s=0.01, first_after_s=0)

    jobs.start()
    try:
        assert ran.wait(timeout=10)
    finally:
        jobs.stop()

    assert not jobs.running


def test_stop_reaches_a_running_job_instead_of_waiting_for_it() -> None:
    started, finished = threading.Event(), threading.Event()

    def long_job(stop: threading.Event) -> None:
        started.set()
        stop.wait(timeout=hourly.STOP_WAIT_S * 2)  # a job checks the event between its steps
        finished.set()

    jobs = hourly.HourlyJobs({"long": long_job}, first_after_s=0)
    jobs.start()
    assert started.wait(timeout=10)

    begun = time.monotonic()
    jobs.stop()

    assert time.monotonic() - begun < hourly.STOP_WAIT_S / 3
    assert finished.is_set() and not jobs.running


def test_the_re_project_gets_the_threads_stop_event(monkeypatch: pytest.MonkeyPatch) -> None:
    got: list[tuple[str, object]] = []
    monkeypatch.setattr(
        reproject_job,
        "run_job",
        lambda url, stop=None, *, tried=None: got.append((url, stop)),
    )
    jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert jobs is not None

    jobs.run_once()

    assert len(got) == 1 and got[0][0] == URL and isinstance(got[0][1], threading.Event)


def test_the_api_stops_the_jobs_off_its_event_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    on_loop: list[bool] = []

    def stop(self: hourly.HourlyJobs) -> None:
        try:
            asyncio.get_running_loop()
            on_loop.append(True)
        except RuntimeError:
            on_loop.append(False)

    monkeypatch.setenv(hourly.ENV, "on")
    monkeypatch.setenv("MERMIA_DB_URL", URL)
    monkeypatch.setattr(hourly.HourlyJobs, "start", lambda self: None)
    monkeypatch.setattr(hourly.HourlyJobs, "stop", stop)

    with TestClient(main.app):
        pass

    assert on_loop == [False, False]  # a stop that waits must not freeze the other requests' loop


def test_the_api_starts_and_stops_the_jobs_with_the_service(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[str] = []
    monkeypatch.setenv(hourly.ENV, "on")
    monkeypatch.setenv("MERMIA_DB_URL", URL)
    monkeypatch.setattr(hourly.HourlyJobs, "start", lambda self: calls.append("start"))
    monkeypatch.setattr(hourly.HourlyJobs, "stop", lambda self: calls.append("stop"))

    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
        assert calls == ["start", "start"]  # the hourly runner and the depletion one

    assert calls == ["start", "start", "stop", "stop"]


@pytest.fixture
def uvicorn_logging() -> Iterator[None]:
    """Logging as `uvicorn mermia_api.main:app` leaves it: only the `uvicorn.*` loggers are set."""
    from uvicorn.config import LOGGING_CONFIG

    names = [hourly.__name__, reproject_job.__name__]
    saved = [(n, logging.getLogger(n).handlers[:], logging.getLogger(n).level) for n in names]
    logging.config.dictConfig(LOGGING_CONFIG)
    yield
    for name, handlers, level in saved:
        logging.getLogger(name).handlers[:] = handlers
        logging.getLogger(name).setLevel(level)


def test_the_hourly_summary_is_emitted_under_the_services_logging(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str], uvicorn_logging: None
) -> None:
    monkeypatch.setenv(hourly.ENV, "on")
    monkeypatch.setenv("MERMIA_DB_URL", URL)
    monkeypatch.setattr(hourly.HourlyJobs, "start", lambda self: None)
    monkeypatch.setattr(hourly.HourlyJobs, "stop", lambda self: None)

    with TestClient(main.app):
        logging.getLogger(reproject_job.__name__).info("pos sales re-project on db: 0 tenants")
        logging.getLogger("mermia_api.v1.pos_push").info("a route's chatter")

    out = capsys.readouterr().err
    assert "pos sales re-project on db: 0 tenants" in out
    assert "a route's chatter" not in out  # other modules keep their volume


def test_the_sale_depletion_runs_every_30_seconds_and_only_when_the_switch_is_on() -> None:
    """TM-182: its own runner, 30 s apart and the first run 5 s in, never the hourly one."""
    assert hourly.depletion_from_env({"MERMIA_DB_URL": URL}) is None
    assert hourly.depletion_from_env({hourly.ENV: "off", "MERMIA_DB_URL": URL}) is None
    with pytest.raises(ValueError, match=hourly.ENV):
        hourly.depletion_from_env({hourly.ENV: "on"})
    runner = hourly.depletion_from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert runner is not None
    assert list(runner.jobs) == ["sale depletion"]
    assert (runner._every_s, runner._first_after_s) == (30.0, 5.0)
    hourly_jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert hourly_jobs is not None and "sale depletion" not in hourly_jobs.jobs
    assert hourly_jobs._every_s == 3600.0


def test_the_depletion_job_gets_the_database_url_and_the_stop_event(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    got: list[tuple[str, object]] = []
    monkeypatch.setattr(depletion, "run_job", lambda url, stop=None: got.append((url, stop)))
    runner = hourly.depletion_from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert runner is not None

    runner.run_once()

    assert len(got) == 1 and got[0][0] == URL and isinstance(got[0][1], threading.Event)
