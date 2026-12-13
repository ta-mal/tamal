"""#590: what the PIN session token tests share. A rig tablet with a real token, a manager of its
location with a PIN sealed by the test's secret, and the app with the test's accounts verifier.
Sessions start at the real clock: the route and the token check read the database's."""

import datetime as dt
import hashlib
import secrets
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

import psycopg
from fastapi.testclient import TestClient
from push_rig import Rig
from route_rig import Clock, auth, client, give_token, seal_pins, session
from v1_rig import VERIFIER
from v1_rig import token as v1_token

from mermia_api.main import app
from mermia_api.v1 import pos_limits
from mermia_api.v1.session import token_verifier
from tamal_contracts import pos as p

SESSIONS = "/v1/pos/sessions"
ME = "/v1/me"


def now() -> dt.datetime:
    return dt.datetime.now(dt.UTC)


def error(answer: Any) -> tuple[int, str]:
    return answer.status_code, answer.json()["error"]["code"]


@dataclass
class Pins:
    rig: Rig
    api: TestClient
    tablet: UUID
    token: str
    """The tablet's device token."""
    manager: UUID

    def session(
        self,
        ago: dt.timedelta = dt.timedelta(seconds=5),
        *,
        who: UUID | None = None,
        device: UUID | None = None,
    ) -> p.PinSession:
        """What the tablet (or `device`) writes when the manager (or `who`) types their PIN."""
        return session(self.rig, device or self.tablet, who or self.manager, now() - ago)

    def start(self, s: p.PinSession, token: str | None = None) -> Any:
        body = s.model_dump(mode="json", exclude={"flags"})
        return self.api.post(SESSIONS, json=body, headers=auth(token or self.token))

    def staff_token(self, s: p.PinSession) -> str:
        answer = self.start(s)
        assert answer.status_code == 201, answer.text
        token: str = answer.json()["token"]
        return token

    def store(self, s: p.PinSession, flags: tuple[str, ...] = ()) -> None:
        """The session as a push stored it earlier."""
        self.rig.conn.execute(
            """insert into public.pos_pin_session
                 (id, tenant_id, location_id, staff_id, device_id, started_at, proof, flags)
               values (%s, %s, %s, %s, %s, %s, %s, %s)""",
            (
                s.id,
                self.rig.tenant,
                self.rig.here,
                s.staff_id,
                s.device_id,
                s.started_at,
                s.proof,
                list(flags),
            ),
        )
        self.rig.conn.commit()

    def had_token(self, s: p.PinSession, expired_ago: dt.timedelta) -> None:
        """A token the session got earlier, expired `expired_ago` ago."""
        self.rig.conn.execute(
            """insert into public.pos_session_token (tenant_id, location_id, pin_session_id,
                 device_id, staff_id, token_hash, expires_at, created_at)
               values (%s, %s, %s, %s, %s, md5(random()::text) || md5(random()::text),
                       now() - %s, now() - %s - interval '10 minutes')""",
            (
                self.rig.tenant,
                self.rig.here,
                s.id,
                s.device_id,
                s.staff_id,
                expired_ago,
                expired_ago,
            ),
        )
        self.rig.conn.commit()

    def given(self, s: p.PinSession, expires_in: dt.timedelta) -> str:
        """A token of the stored session `s` that the route gave earlier, made here."""
        token = "tamal_pin_" + secrets.token_urlsafe(32)
        self.rig.conn.execute(
            """insert into public.pos_session_token (tenant_id, location_id, pin_session_id,
                 device_id, staff_id, token_hash, expires_at, created_at)
               values (%s, %s, %s, %s, %s, %s, now() + %s, now() - interval '1 minute')""",
            (
                self.rig.tenant,
                self.rig.here,
                s.id,
                s.device_id,
                s.staff_id,
                hashlib.sha256(token.encode()).hexdigest(),
                expires_in,
            ),
        )
        self.rig.conn.commit()
        return token

    def one(self, sql: str, args: tuple[Any, ...] = ()) -> Any:
        row = self.rig.conn.execute(sql, args).fetchone()
        self.rig.conn.commit()
        return None if row is None else row[0]


@contextmanager
def owner(pins: Pins) -> Iterator[dict[str, str]]:
    """An owner of the rig's restaurant with an account (its bearer header), removed after with
    the audit rows it or the rig tablet wrote."""
    with account(pins, "owner") as bearer:
        yield bearer


@contextmanager
def manager_account(pins: Pins) -> Iterator[dict[str, str]]:
    """A manager of the rig's restaurant who signs in with their own account (#643)."""
    with account(pins, "manager") as bearer:
        yield bearer


@contextmanager
def account(pins: Pins, role: str) -> Iterator[dict[str, str]]:
    """A person of the rig's restaurant with an account, this role and every location, removed
    after with the audit rows it or the rig tablet wrote."""
    user, sub = uuid4(), uuid4()
    conn = pins.rig.conn
    conn.execute(
        "insert into public.app_user (id, name, auth_user_id) values (%s, 'Dueña', %s)", (user, sub)
    )
    conn.execute(
        """insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
           values (%s, %s, %s, null, true)""",
        (pins.rig.tenant, user, role),
    )
    conn.commit()
    try:
        yield {"Authorization": f"Bearer {v1_token(sub)}"}
    finally:
        with psycopg.connect(pins.rig.db_url, autocommit=True) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute(
                "delete from public.audit_log where entity_id = %s or actor_user_id = %s",
                (pins.tablet, user),
            )
            admin.execute("delete from public.membership where user_id = %s", (user,))
            admin.execute("delete from public.app_user where id = %s", (user,))


@contextmanager
def pin_rig(rig: Rig, db_url: str) -> Iterator[Pins]:
    pos_limits.reset()
    tablet = rig.device()
    token = give_token(rig, tablet)
    manager = rig.person("manager")
    seal_pins(rig)
    with client(db_url, Clock()) as api:
        app.dependency_overrides[token_verifier] = lambda: VERIFIER
        try:
            yield Pins(rig=rig, api=api, tablet=tablet, token=token, manager=manager)
        finally:
            app.dependency_overrides.pop(token_verifier, None)
            pos_limits.reset()
