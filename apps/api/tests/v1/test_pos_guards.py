"""TM-161 round 2: what guards `/v1/pos/*` before the database (security review F1-F3, F5).

- A token that is not of the issued shape is `401` with no connection opened (F1), and on the
  push before the body is read (F2).
- The POS routes hold at most `TAMAL_POS_DB_CONNECTIONS` connections; past it `503` +
  `Retry-After`, and no connection is opened (F1).
- A crafted `X-Tamal-App-Version` is `426`, never a `500`, and is not echoed (F3).
- A malformed setting or an ambiguous secret version stops the service at startup (F5).
"""

import base64
import logging
import secrets
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app
from mermia_api.server_secret import ServerSecrets
from mermia_api.v1 import pos_config, pos_device
from mermia_api.v1.errors import unavailable
from mermia_api.v1.pos_device import (
    connection_slot,
    new_device_token,
    pos_connection,
    pos_secrets,
    well_formed,
)
from tamal_contracts import MIN_APP_VERSION
from tamal_contracts.sync import MAX_PUSH_BYTES

LOCATION = str(uuid4())
SNAPSHOT = f"/v1/pos/snapshot?location_id={LOCATION}"
PULL = f"/v1/pos/sync/pull?location_id={LOCATION}&cursor=c1.0.00000000"
PUSH = "/v1/pos/sync/push"
BODY = {"device_id": str(uuid4()), "location_id": str(uuid4()), "sent_at": "2026-12-03T14:00:00Z"}
REACHED = 418  # what the stand-in connection answers: the request got as far as the database


def _no_database() -> Iterator[object]:
    raise AssertionError("this request must be answered before a connection is opened")
    yield  # pragma: no cover


def _reached() -> Iterator[object]:
    error = unavailable(1)
    error.status = REACHED
    raise error
    yield  # pragma: no cover


@pytest.fixture
def client() -> Iterator[TestClient]:
    app.dependency_overrides[pos_connection] = _no_database
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        with TestClient(app) as c:
            yield c
    finally:
        app.dependency_overrides.clear()


def raw(text: str) -> bytes:
    """A header as a client may send it: Latin-1 where it can, else UTF-8 bytes (the server
    decodes headers as Latin-1, so `²` arrives as `²`)."""
    return text.encode("latin-1") if max(map(ord, text), default=0) < 256 else text.encode()


def bearer(token: str) -> dict[str, Any]:
    return {"Authorization": raw(f"Bearer {token}")}


def body_of(response: Any, status: int) -> dict[str, Any]:
    assert response.status_code == status, response.text
    error: dict[str, Any] = response.json()["error"]
    assert error["message_es"] and error["request_id"]
    return error


# The token's shape ------------------------------------------------------------------------------

GOOD = new_device_token()
BAD = [
    "x",
    GOOD[:-1],
    GOOD + "A",
    GOOD.replace("tamal_device_", "tamal_devicx_"),
    GOOD[:20] + "+" + GOOD[21:],  # base64, not base64url
    secrets.token_urlsafe(32),  # the right bytes without the prefix
    "tamal_device_" + "é" * 43,
]


def test_an_issued_token_is_well_formed_and_new_each_time() -> None:
    assert well_formed(GOOD) and len(GOOD) == len("tamal_device_") + 43
    assert new_device_token() != new_device_token()


@pytest.mark.parametrize("token", BAD)
def test_a_token_of_another_shape_is_not_well_formed(token: str) -> None:
    assert not well_formed(token)


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
@pytest.mark.parametrize("token", BAD)
def test_a_malformed_token_is_401_without_a_connection(
    client: TestClient, path: str, token: str
) -> None:
    assert body_of(client.get(path, headers=bearer(token)), 401)["code"] == "unauthenticated"


@pytest.mark.parametrize("token", BAD)
def test_a_malformed_token_on_a_push_is_401_without_a_connection(
    client: TestClient, token: str
) -> None:
    error = body_of(client.post(PUSH, json=BODY, headers=bearer(token)), 401)
    assert error["code"] == "unauthenticated"


@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_a_well_formed_token_goes_on_to_the_database(client: TestClient, path: str) -> None:
    app.dependency_overrides[pos_connection] = _reached
    assert client.get(path, headers=bearer(GOOD)).status_code == REACHED


def test_a_push_is_refused_on_its_token_before_its_body_is_read(client: TestClient) -> None:
    """Declared over 1 MiB and streamed: a bad token is answered first, so nothing is buffered."""
    big = {"Content-Length": str(MAX_PUSH_BYTES + 1), **bearer("x")}
    assert body_of(client.post(PUSH, content=b"{}", headers=big), 401)["code"] == "unauthenticated"

    def chunks() -> Iterator[bytes]:
        raise AssertionError("the body must not be read")
        yield b""  # pragma: no cover

    answer = client.post(PUSH, content=chunks(), headers=bearer("x"))
    assert body_of(answer, 401)["code"] == "unauthenticated"


# The connection cap -----------------------------------------------------------------------------


@pytest.fixture
def one_connection(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.setenv(pos_config.MAX_CONNECTIONS_ENV, "1")
    monkeypatch.setenv("MERMIA_DB_URL", "postgresql://nobody@127.0.0.1:1/none")

    def no_connect(*_: object, **__: object) -> None:
        raise AssertionError("no connection may be opened past the cap")

    monkeypatch.setattr(psycopg, "connect", no_connect)
    pos_device.connection_slots.cache_clear()
    try:
        yield
    finally:
        pos_device.connection_slots.cache_clear()


@pytest.mark.usefixtures("one_connection")
@pytest.mark.parametrize("path", [SNAPSHOT, PULL, PUSH])
def test_past_the_connection_cap_a_request_is_503_with_retry_after(path: str) -> None:
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        with TestClient(app) as c, connection_slot():  # the only slot is taken
            if path == PUSH:
                answer = c.post(PUSH, json=BODY, headers=bearer(GOOD))
            else:
                answer = c.get(path, headers=bearer(GOOD))
    finally:
        app.dependency_overrides.clear()
    assert body_of(answer, 503)["code"] == "unavailable"
    assert answer.headers["Retry-After"].isdigit()


@pytest.mark.usefixtures("one_connection")
def test_a_slot_is_given_back_when_the_request_ends() -> None:
    for _ in range(3):
        with connection_slot():
            pass
    with connection_slot(), pytest.raises(Exception) as e, connection_slot():
        pass  # pragma: no cover
    assert getattr(e.value, "status", None) == 503


# The app version --------------------------------------------------------------------------------


@pytest.mark.parametrize("version", ["1.²", "1.٣", "9" * 5000, "abc", "", "1..2", "1.2.3.4.5"])
@pytest.mark.parametrize("path", [SNAPSHOT, PULL])
def test_a_crafted_app_version_is_426_and_not_echoed(
    client: TestClient, path: str, version: str
) -> None:
    answer = client.get(path, headers={"X-Tamal-App-Version": raw(version), **bearer(GOOD)})
    error = body_of(answer, 426)
    assert error["code"] == "upgrade_required"
    if version:
        assert raw(version).decode("latin-1") not in error["message"]


@pytest.mark.parametrize("version", [MIN_APP_VERSION, "1.4.0-beta.2", "1.4.0+57", "10.0"])
def test_a_current_app_version_passes(client: TestClient, version: str) -> None:
    answer = client.get(SNAPSHOT, headers={"X-Tamal-App-Version": version})
    assert body_of(answer, 401)["code"] == "unauthenticated"  # past the version, at the token


# At startup -------------------------------------------------------------------------------------


def _secret() -> str:
    return base64.b64encode(secrets.token_bytes(32)).decode()


@pytest.mark.parametrize(
    "environ",
    [
        {"TAMAL_SERVER_SECRET_V01": _secret()},
        {"TAMAL_SERVER_SECRET_V1": _secret(), "TAMAL_SERVER_SECRET_V01": _secret()},
        {"TAMAL_SERVER_SECRET_V1": "short"},
        {"TAMAL_MIN_APP_VERSION": "1.²"},
        {"TAMAL_MIN_APP_VERSION": "latest"},
        {"TAMAL_POS_DB_CONNECTIONS": "-3"},
        {"TAMAL_POS_DB_CONNECTIONS": "9999"},
        {"TAMAL_POS_DB_CONNECTIONS": "ten"},
    ],
)
def test_a_malformed_pos_setting_stops_the_service_at_startup(environ: dict[str, str]) -> None:
    with pytest.raises(RuntimeError) as e:
        pos_config.check_environment(environ)
    for value in environ.values():
        assert value not in str(e.value)  # names only, never a value


def test_no_secret_does_not_stop_the_service() -> None:
    """The POS routes then answer 500 and the rest of the API keeps serving."""
    pos_config.check_environment({})
    pos_config.check_environment({"TAMAL_SERVER_SECRET_V1": _secret(), "OTHER": "x"})


@pytest.mark.parametrize(
    ("setting", "app", "status"),
    [("1.4", "1.4.0", 401), ("1.4.0", "1.4", 401), ("1.4.0", "1.3.9", 426), ("1.4", "1.3", 426)],
)
def test_the_minimum_and_the_app_compare_with_missing_parts_as_zero(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, setting: str, app: str, status: int
) -> None:
    monkeypatch.setenv(pos_config.MIN_APP_VERSION_ENV, setting)
    answer = client.get(SNAPSHOT, headers={"X-Tamal-App-Version": app})
    body_of(answer, status)  # 401: past the version, at the token


# The database is down ---------------------------------------------------------------------------


PASSWORD = "hunter2-secret"
DSN = f"postgresql://nobody:{PASSWORD}@db.internal.example:6543/none"
REFUSED = (
    'connection failed: connection to server at "127.0.0.1", port 1 failed: Connection refused'
)
TIMED_OUT = (
    'connection failed: connection to server at "10.0.0.1", port 5432 failed: timeout expired'
)
WRONG_PASSWORD = 'connection failed: FATAL:  password authentication failed for user "nobody"'
AT = 'connection failed: connection to server at "db.internal.example" (10.9.8.7), port 6543 '
AT += "failed: "
"""How libpq starts a connect failure: the host, quoted, and its address in brackets."""
CLOSED = "server closed the connection unexpectedly\n\tThis probably means the server terminated"

TRANSIENT = [
    psycopg.OperationalError(REFUSED),
    psycopg.OperationalError(TIMED_OUT),
    psycopg.errors.TooManyConnections("sorry, too many clients already"),
    psycopg.OperationalError("FATAL:  remaining connection slots are reserved"),
    psycopg.errors.AdminShutdown("terminating connection due to administrator command"),
    psycopg.errors.CannotConnectNow("the database system is shutting down"),
    # TM-309: crash recovery, a connection dropped while it opened, a full Supavisor pooler
    psycopg.OperationalError(f"{AT}FATAL:  the database system is in recovery mode"),
    psycopg.OperationalError(f"{AT}FATAL:  the database system is not yet accepting connections"),
    psycopg.OperationalError(f"{AT}FATAL:  the database system is not accepting connections"),
    psycopg.OperationalError(f"{AT}{CLOSED}"),
    psycopg.OperationalError(
        f"{AT}FATAL:  (EMAXCONNSESSION) max clients reached in session mode - max clients are "
        "limited to pool_size: 15"
    ),
    psycopg.OperationalError(f"{AT}FATAL:  (EMAXCONN) max client connections reached, limit: 200"),
    psycopg.OperationalError(f"{AT}FATAL:  Max client connections reached"),
]
MISCONFIGURED = [
    psycopg.errors.InvalidPassword("password authentication failed"),
    psycopg.errors.InvalidAuthorizationSpecification("no pg_hba.conf entry"),
    psycopg.errors.InvalidCatalogName('database "none" does not exist'),
    psycopg.OperationalError(WRONG_PASSWORD),
    psycopg.OperationalError('connection failed: FATAL:  database "none" does not exist'),
    psycopg.OperationalError("connection failed: FATAL:  no pg_hba.conf entry for host"),
    psycopg.ProgrammingError('invalid URI query parameter: "bogus"'),
    psycopg.OperationalError("some message nobody has seen before"),
]
IDS_T = [f"transient-{i}" for i in range(len(TRANSIENT))]
IDS_M = [f"misconfigured-{i}" for i in range(len(MISCONFIGURED))]


@pytest.fixture
def database_down(monkeypatch: pytest.MonkeyPatch) -> Iterator["DatabaseDown"]:
    """`psycopg.connect` raises whatever `failure[0]` is; the list also counts the calls."""
    monkeypatch.setenv("MERMIA_DB_URL", DSN)
    calls: list[BaseException] = []
    failure: list[BaseException] = [psycopg.OperationalError(REFUSED)]

    def refuse(*_: object, **__: object) -> None:
        calls.append(failure[0])
        raise failure[0]

    monkeypatch.setattr(psycopg, "connect", refuse)
    pos_device.connection_slots.cache_clear()
    app.dependency_overrides[pos_secrets] = lambda: ServerSecrets({1: secrets.token_bytes(32)})
    try:
        yield DatabaseDown(failure, calls)
    finally:
        app.dependency_overrides.clear()
        pos_device.connection_slots.cache_clear()


class DatabaseDown:
    """`.set(error)` chooses what connect raises; the list itself holds the calls made."""

    def __init__(self, failure: list[BaseException], calls: list[BaseException]) -> None:
        self._failure = failure
        self._calls = calls

    def set(self, error: BaseException) -> None:
        self._failure[0] = error

    @property
    def calls(self) -> int:
        return len(self._calls)


def _send(c: TestClient, path: str) -> Any:
    if path == PUSH:
        return c.post(PUSH, json=BODY, headers=bearer(GOOD))
    return c.get(path, headers=bearer(GOOD))


def _every_slot_is_free() -> bool:
    """The whole cap can be taken again: nothing leaked. Gives them back."""
    slots = pos_device.connection_slots()
    taken = 0
    try:
        for _ in range(pos_config.max_connections()):
            if not slots.acquire(blocking=False):
                return False
            taken += 1
        return not slots.acquire(blocking=False)  # and no more than the cap exists
    finally:
        for _ in range(taken):
            slots.release()


@pytest.mark.parametrize("path", [SNAPSHOT, PULL, PUSH])
@pytest.mark.parametrize("error", TRANSIENT, ids=IDS_T)
def test_a_transient_connection_failure_is_503_with_retry_after_and_gives_the_slot_back(
    database_down: DatabaseDown, path: str, error: BaseException
) -> None:
    database_down.set(error)
    rounds = pos_config.max_connections() + 2
    with TestClient(app) as c:
        for _ in range(rounds):
            answer = _send(c, path)
            assert body_of(answer, 503)["code"] == "unavailable"
            assert answer.headers["Retry-After"].isdigit()
            assert _every_slot_is_free()  # a leak is seen here, not inferred from a later 503
    assert database_down.calls == rounds  # a leaked slot would have refused before connecting


@pytest.mark.parametrize("path", [SNAPSHOT, PUSH])
@pytest.mark.parametrize("error", MISCONFIGURED, ids=IDS_M)
def test_a_login_or_configuration_failure_is_the_contract_500_logged_as_an_error(
    database_down: DatabaseDown,
    caplog: pytest.LogCaptureFixture,
    path: str,
    error: BaseException,
) -> None:
    database_down.set(error)
    rounds = pos_config.max_connections() + 2
    with caplog.at_level(logging.DEBUG), TestClient(app) as c:
        for _ in range(rounds):
            answer = _send(c, path)
            body = body_of(answer, 500)
            assert body["code"] == "internal"
            assert "Retry-After" not in answer.headers
            assert _every_slot_is_free()
    assert database_down.calls == rounds
    errors = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert errors, "a database that refuses the login must be loud"
    assert not any(r.levelno == logging.WARNING for r in caplog.records)
    logged = caplog.text
    assert PASSWORD not in logged
    assert DSN not in logged
    assert "db.internal.example" not in logged


# TM-309: one log line per failure, which says what failed without naming the host or the user.
CAUSES = [
    (psycopg.OperationalError(WRONG_PASSWORD), logging.ERROR, "password authentication failed"),
    (
        psycopg.OperationalError(f'{AT}FATAL:  database "none" does not exist'),
        logging.ERROR,
        "does not exist",
    ),
    (
        psycopg.OperationalError(
            f"{AT}FATAL:  (EMAXCONN) max client connections reached, limit: 2"
        ),
        logging.WARNING,
        "max client connections reached",
    ),
    (
        psycopg.OperationalError(f"{AT}FATAL:  the database system is in recovery mode"),
        logging.WARNING,
        "in recovery mode",
    ),
]


@pytest.mark.parametrize(("error", "level", "cause"), CAUSES, ids=[c[2] for c in CAUSES])
def test_the_one_log_line_names_the_cause_and_not_the_host_or_user(
    database_down: DatabaseDown,
    caplog: pytest.LogCaptureFixture,
    error: BaseException,
    level: int,
    cause: str,
) -> None:
    database_down.set(error)
    with caplog.at_level(logging.DEBUG), TestClient(app) as c:
        _send(c, PUSH)
    lines = [r for r in caplog.records if r.name == pos_device.__name__]
    assert [r.levelno for r in lines] == [level], "one line per failure"
    assert lines[0].exc_info is None, "no traceback: it repeats the message, host and all"
    logged = caplog.text
    assert cause in logged, "on-call can tell a bad password from a full pooler"
    for secret in ("db.internal.example", "10.9.8.7", '"nobody"', '"none"', PASSWORD):
        assert secret not in logged


@pytest.mark.parametrize(
    "error",
    [psycopg.ProgrammingError('invalid URI query parameter: "bogus"'), RuntimeError("bogus")],
    ids=["url", "runtime"],
)
def test_a_url_or_setting_error_logs_its_class_and_never_its_message(
    database_down: DatabaseDown, caplog: pytest.LogCaptureFixture, error: BaseException
) -> None:
    database_down.set(error)
    with caplog.at_level(logging.DEBUG), TestClient(app) as c:
        body_of(_send(c, PUSH), 500)
    assert type(error).__name__ in caplog.text
    assert "bogus" not in caplog.text
