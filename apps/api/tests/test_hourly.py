"""TM-313: the service runs its hourly jobs itself, when the host turns them on.

`TAMAL_HOURLY_JOBS=on` starts one background thread in the API process (the one always-on
service) that runs each job once an hour; off or unset runs nothing. A job that fails is logged
with its exception class only, and the others still run.
"""

import logging
import logging.config
import threading
from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from mermia_api import hourly, main
from mermia_api.pos import reproject_job

URL = "postgresql://job@db.invalid:5432/postgres"


@pytest.mark.parametrize("environ", [{}, {hourly.ENV: "off"}])
def test_nothing_runs_unless_the_host_turns_it_on(environ: dict[str, str]) -> None:
    assert hourly.from_env({**environ, "MERMIA_DB_URL": URL}) is None


@pytest.mark.parametrize("environ", [{hourly.ENV: "yes", "MERMIA_DB_URL": URL}, {hourly.ENV: "on"}])
def test_a_bad_setting_stops_the_service_at_start(environ: dict[str, str]) -> None:
    with pytest.raises(ValueError, match=hourly.ENV):
        hourly.from_env(environ)


def test_on_runs_the_pos_sales_re_project() -> None:
    jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert jobs is not None
    assert list(jobs.jobs) == ["pos sales re-project"]


def test_the_re_project_keeps_one_memory_of_its_runs_from_hour_to_hour(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#351: every run gets the same `Tried`, so a day tried last hour goes after one not tried."""
    seen: list[object] = []
    monkeypatch.setattr(reproject_job, "run_job", lambda _url, *, tried: seen.append(tried))
    jobs = hourly.from_env({hourly.ENV: "on", "MERMIA_DB_URL": URL})
    assert jobs is not None
    jobs.run_once()
    jobs.run_once()
    assert len(seen) == 2 and seen[0] is seen[1] and isinstance(seen[0], reproject_job.Tried)


def test_a_failing_job_is_logged_by_class_and_the_others_still_run(
    caplog: pytest.LogCaptureFixture,
) -> None:
    ran: list[str] = []

    def broken() -> None:
        raise RuntimeError("postgresql://job:secret@db.invalid")

    jobs = hourly.HourlyJobs({"broken": broken, "fine": lambda: ran.append("fine")})
    caplog.set_level(logging.INFO, logger=hourly.__name__)

    jobs.run_once()

    assert ran == ["fine"]
    errors = [r.getMessage() for r in caplog.records if r.levelno == logging.ERROR]
    assert errors == ["hourly job broken failed: RuntimeError"]
    assert all(r.exc_info is None for r in caplog.records)  # no message, no traceback


def test_the_thread_runs_the_jobs_and_stops_when_asked() -> None:
    ran = threading.Event()
    jobs = hourly.HourlyJobs({"tick": ran.set}, every_s=0.01, first_after_s=0)

    jobs.start()
    try:
        assert ran.wait(timeout=10)
    finally:
        jobs.stop()

    assert not jobs.running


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
        assert calls == ["start"]

    assert calls == ["start", "stop"]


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
