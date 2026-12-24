"""TM-1240: the rigs that link the seed's people to test accounts leave their logins as found."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
import v1_rig
from pairing_rig import MANAGER, OWNER, pairing

pytestmark = pytest.mark.db


def _logins(conn: psycopg.Connection[Any]) -> dict[UUID, UUID | None]:
    rows = conn.execute(
        "select id, auth_user_id from public.app_user where id = any(%s)", ([OWNER, MANAGER],)
    )
    return dict(rows.fetchall())


def _set(conn: psycopg.Connection[Any], logins: dict[UUID, UUID | None]) -> None:
    for user, login in logins.items():
        conn.execute("update public.app_user set auth_user_id = %s where id = %s", (login, user))


@pytest.fixture(params=[OWNER, MANAGER], ids=["owner_linked", "manager_linked"])
def found(
    request: pytest.FixtureRequest, db_url: str
) -> Iterator[tuple[psycopg.Connection[Any], dict[UUID, UUID | None]]]:
    """One of the two linked to an account, the other not; the database's own values come back."""
    with psycopg.connect(db_url, autocommit=True) as conn:
        before = _logins(conn)
        logins = {user: uuid4() if user == request.param else None for user in (OWNER, MANAGER)}
        _set(conn, logins)
        try:
            yield conn, logins
        finally:
            _set(conn, before)


@pytest.mark.parametrize("fails", [False, True], ids=["passes", "test_fails"])
def test_the_rig_leaves_the_logins_as_found(
    db_url: str, found: tuple[psycopg.Connection[Any], dict[UUID, UUID | None]], fails: bool
) -> None:
    conn, logins = found
    try:
        with pairing(db_url) as rig:
            assert _logins(conn) == {user: rig.auth[user] for user in (OWNER, MANAGER)}
            if fails:
                raise LookupError("the test failed")
    except LookupError:
        pass
    assert _logins(conn) == logins


def test_a_setup_that_fails_halfway_leaves_the_logins_as_found(
    db_url: str,
    found: tuple[psycopg.Connection[Any], dict[UUID, UUID | None]],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    conn, logins = found
    one_account = iter([uuid4()])  # the owner is linked, then the manager's account fails

    def account() -> UUID:
        for made in one_account:
            return made
        raise LookupError("no second account")

    monkeypatch.setattr(v1_rig, "uuid4", account)
    with pytest.raises(LookupError), pairing(db_url):
        pass
    assert _logins(conn) == logins
