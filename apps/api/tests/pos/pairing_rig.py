"""TM-141: what the pairing route tests share: the app with the test's secret and accounts, the
seed's owner and manager with a Supabase account, codes made straight in the database, and the
removal of every device, code, wrong code and audit row a test made."""

import hashlib
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
from fastapi.testclient import TestClient
from route_rig import SECRETS, Clock, client
from v1_rig import VERIFIER, token

from mermia_api.main import app
from mermia_api.v1.pos_device import code_hash, new_pairing_token
from mermia_api.v1.session import token_verifier

Conn = psycopg.Connection[Any]

OWNER = UUID("eb52f6ad-4d75-5b06-9881-9f68f4fb05a0")  # Rodrigo, the seed's owner
MANAGER = UUID("240e45f0-ef48-5654-a835-8fbc70de15bc")  # Lupita, manager of Centro only
CENTRO = UUID("705e8e51-376b-5785-adbb-405eff4e2a22")
POLANCO = UUID("fdda5e3b-6bcd-5c48-a6de-f524be37463e")
TENANT = UUID("03299e41-28bd-5779-bcc6-0e5e76580fad")
ADDRESS = SECRETS.pairing_address("testclient")
"""What the database keeps of the test client's address (Starlette's TestClient)."""
RETRY_SECRET = "r" * 42 + "w"
"""A device's retry secret (contract 5.8): 32 random bytes as base64url."""


def sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


@dataclass
class Pairing:
    """The app and a database connection as the owner of the tables, for setup and checks."""

    api: TestClient
    admin: Conn
    auth: dict[UUID, UUID] = field(default_factory=dict)
    """app_user id -> the auth user id of its test account."""
    devices: list[UUID] = field(default_factory=list)
    codes: list[str] = field(default_factory=list)
    users: list[UUID] = field(default_factory=list)

    def bearer(self, user: UUID) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.auth[user])}"}

    def code(
        self, location: UUID = CENTRO, *, minutes: int = 5, name: str = "Caja de prueba"
    ) -> str:
        """A pairing code made straight in the database: the token, and its hash in the table."""
        code = new_pairing_token()
        self.admin.execute(
            """insert into public.device_pairing_code
                 (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
               values (%s, %s, %s, now() + make_interval(mins => %s), %s, %s)""",
            (TENANT, location, sha256(code), minutes, OWNER, name),
        )
        self.codes.append(sha256(code))
        return code

    def made(self, code: str) -> None:
        """A code the route made: removed after the test."""
        self.codes.append(code_hash(code, SECRETS))

    def pair(self, code: str, device: UUID | None = None, **extra: Any) -> Any:
        device = device or uuid4()
        self.devices.append(device)
        body = {
            "code": code,
            "device_id": str(device),
            "platform": "android",
            "app_version": "1.0.0",
            "retry_secret": RETRY_SECRET,
            **extra,
        }
        return self.api.post("/v1/devices/pair", json=body)

    def look(self, code: str) -> Any:
        return self.api.post("/v1/devices/pairing-codes/lookup", json={"code": code})

    def one(self, sql: str, args: tuple[Any, ...] = ()) -> Any:
        row = self.admin.execute(sql, args).fetchone()
        return None if row is None else row[0]

    def cashier(self, role: str = "cashier") -> UUID:
        """A cashier (or another `role`) of the seed's restaurant with an account."""
        user = uuid4()
        self.admin.execute("insert into public.app_user (id, name) values (%s, 'Caja')", (user,))
        self.admin.execute(
            """insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
               values (%s, %s, %s::app.member_role, null, true)""",
            (TENANT, user, role),
        )
        self.users.append(user)
        self.auth[user] = uuid4()
        self.admin.execute(
            "update public.app_user set auth_user_id = %s where id = %s", (self.auth[user], user)
        )
        return user

    def cleanup(self) -> None:
        self.admin.execute("set session_replication_role = replica")
        self.admin.execute(
            "delete from public.device_pairing_code"
            " where code_hash = any(%s) or device_id = any(%s)",
            (self.codes, self.devices),
        )
        self.admin.execute(
            """delete from public.audit_log where tenant_id = %s
               and (entity_id = any(%s) or action = 'device.pairing_code_created')
               and ts > now() - interval '1 hour'""",
            (TENANT, self.devices),
        )
        self.admin.execute("delete from public.pos_device where id = any(%s)", (self.devices,))
        self.admin.execute(
            "delete from public.device_pairing_failure where address = %s", (ADDRESS,)
        )
        self.admin.execute("delete from public.membership where user_id = any(%s)", (self.users,))
        self.admin.execute("delete from public.app_user where id = any(%s)", (self.users,))
        self.admin.execute("set session_replication_role = origin")
        for user in (OWNER, MANAGER):
            self.admin.execute(
                "update public.app_user set auth_user_id = null where id = %s", (user,)
            )


@contextmanager
def pairing(db_url: str, clock: Clock | None = None) -> Iterator[Pairing]:
    with psycopg.connect(db_url, autocommit=True) as admin, client(db_url, clock or Clock()) as api:
        app.dependency_overrides[token_verifier] = lambda: VERIFIER
        rig = Pairing(api=api, admin=admin)
        admin.execute("delete from public.device_pairing_failure where address = %s", (ADDRESS,))
        for user in (OWNER, MANAGER):
            rig.auth[user] = uuid4()
            admin.execute(
                "update public.app_user set auth_user_id = %s where id = %s", (rig.auth[user], user)
            )
        try:
            yield rig
        finally:
            app.dependency_overrides.pop(token_verifier, None)
            rig.cleanup()
