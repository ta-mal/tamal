"""The world the finance tests run in (TM-193, TM-194): two tenants of the tests' own (`Account`, removed
whole, never the seed's), a location pair, members of any role, direct writes to the database, and a PIN
session. The fixtures are named `w` and `pins`; a test module imports `world_fixture` and `pins_fixture`
(under those names, so its own `w` and `pins` arguments do not shadow an import)."""

# ruff: noqa: E501

from collections.abc import Iterator
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from conformance_rig import Account
from fastapi.testclient import TestClient
from pin_session_rig import Pins, pin_rig
from push_rig import Rig
from v1_rig import VERIFIER, token

from mermia_api.main import app
from mermia_api.v1.session import token_verifier

Conn = psycopg.Connection[Any]


@dataclass
class World:
    api: TestClient
    admin: Conn
    mine: Account
    other: Account
    loc: UUID = field(default_factory=uuid4)
    loc2: UUID = field(default_factory=uuid4)
    extra_users: list[UUID] = field(default_factory=list)
    shift: UUID = field(default_factory=uuid4)
    """#1760: the drawer the movements are in (a correction counts only in its own drawer, so a
    correction and the cash out it corrects share it, as a tablet writes them)."""

    def as_(self, who: Account | UUID) -> dict[str, str]:
        return {
            "Authorization": f"Bearer {token(who.auth_id if isinstance(who, Account) else who)}"
        }

    def member(self, role: str, *, locations: list[UUID] | None = None) -> UUID:
        """A member of `mine` with a role (and the locations it is limited to): its auth id."""
        user, sub = uuid4(), uuid4()
        self.admin.execute(
            "insert into public.app_user (id, name, auth_user_id) values (%s, %s, %s)",
            (user, f"TM-193 {role}", sub),
        )
        self.admin.execute(
            "insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)"
            " values (%s, %s, %s::app.member_role, %s, %s)",
            (self.mine.tenant, user, role, locations, locations is None),
        )
        self.extra_users.append(user)
        return sub

    def one(self, sql: str, *args: Any) -> Any:
        row = self.admin.execute(sql, args).fetchone()
        return None if row is None else row[0]

    def cat(self, name: str) -> UUID:
        got: UUID = self.one(
            "select id from public.expense_category where tenant_id = %s and name = %s",
            self.mine.tenant, name,
        )  # fmt: skip
        return got

    def cash(self, kind: str, amount: int, *, category: Any = None, corrects: UUID | None = None,
             note: str | None = None, at: str = "2026-12-10T15:00:00Z", loc: UUID | None = None,
             by: UUID | None = None, shift: UUID | None = None) -> UUID:  # fmt: skip
        """A movement as a push stores it (as the owner of the tables; the trigger is the system's),
        in the world's drawer unless `shift` names another."""
        mid = uuid4()
        self.admin.execute(
            """insert into public.pos_cash_movement
                 (id, tenant_id, location_id, shift_id, kind, amount, reason_code, note,
                  expense_category_id, corrects_id, created_at_device, created_by, device_id, change_seq)
               values (%s, %s, %s, %s, %s::app.cash_movement_kind, %s, 'otro', %s, %s, %s, %s, %s, %s, 0)""",
            (mid, self.mine.tenant, loc or self.loc, shift or self.shift, kind, amount, note, category, corrects,
             at, by or uuid4(), uuid4()),
        )  # fmt: skip
        return mid

    def expense_of(self, movement: UUID) -> tuple[Any, ...] | None:
        return self.admin.execute(
            """select id, location_id, category_id, amount, business_date, payment_method::text,
                      description, created_by from public.expense where cash_movement_id = %s""",
            (movement,),
        ).fetchone()

    def audits(self, entity: UUID) -> list[str]:
        return [
            r[0]
            for r in self.admin.execute(
                "select action from public.audit_log where entity_id = %s order by ts, id",
                (entity,),
            ).fetchall()
        ]


@pytest.fixture(name="w")
def world_fixture(db_url: str) -> Iterator[World]:
    app.dependency_overrides[token_verifier] = lambda: VERIFIER
    with psycopg.connect(db_url, autocommit=True) as admin, TestClient(app) as api:
        mine, other = Account(admin), Account(admin)
        for a in (mine, other):
            a.create()
            admin.execute("select app.seed_expense_categories(%s)", (a.tenant,))
        world = World(api=api, admin=admin, mine=mine, other=other)
        for loc in (world.loc, world.loc2):
            admin.execute(
                "insert into public.location (id, tenant_id, name, timezone, business_day_cutoff)"
                " values (%s, %s, %s, 'America/Mexico_City', '04:00')",
                (loc, mine.tenant, f"Sucursal {loc}"),
            )
        try:
            yield world
        finally:
            app.dependency_overrides.pop(token_verifier, None)
            mine.remove()
            other.remove()
            admin.execute("delete from public.app_user where id = any(%s)", (world.extra_users,))


@pytest.fixture(name="pins")
def pins_fixture(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p
