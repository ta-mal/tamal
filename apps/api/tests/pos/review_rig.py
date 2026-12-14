"""#312: what the sales review route tests share. The app runs against the test database with the
sales tests' business today pinned (`app.today` in the connection's options), the seed's owner
(Rodrigo, every location), Lupita (manager of Centro, the rig's `here`) and Iván (manager of
Polanco, `there`) get a Supabase account, and a test may add an admin, a support person or a
cashier. Held, merged-away and plain orders are pushed through the push rig."""

import datetime as dt
from collections.abc import Iterator
from dataclasses import dataclass, field
from decimal import Decimal
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from merge_rig import merged, reopened, reversed_, void
from push_rig import Rig
from sales_rig import IVAN, LUPITA, OWNER, SALES_TODAY, edited, held_seq, on, paid_order
from v1_rig import VERIFIER, token

from mermia_api.main import app
from mermia_api.v1.session import token_verifier
from tamal_contracts import pos as p

Conn = psycopg.Connection[Any]

REVIEW = "/v1/sales/review"
CUTOVERS = "/v1/sales/cutovers"
DAY = dt.date(2027, 6, 21)


@dataclass
class Review:
    rig: Rig
    api: TestClient
    admin: Conn
    """Autocommit, as the owner of the tables: setup and checks."""
    auth: dict[UUID, UUID] = field(default_factory=dict)
    users: list[UUID] = field(default_factory=list)

    def bearer(self, user: UUID, **headers: str) -> dict[str, str]:
        return {"Authorization": f"Bearer {token(self.auth[user])}", **headers}

    def user(self, role: str) -> UUID:
        """A person of the seed's restaurant with `role` at every location, and an account."""
        user = uuid4()
        self.admin.execute("insert into public.app_user (id, name) values (%s, 'Prueba')", (user,))
        self.admin.execute(
            """insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
               values (%s, %s, %s, null, true)""",
            (self.rig.tenant, user, role),
        )
        self.users.append(user)
        self.auth[user] = uuid4()
        self.admin.execute(
            "update public.app_user set auth_user_id = %s where id = %s", (self.auth[user], user)
        )
        return user

    def get(self, user: UUID, path: str, **params: Any) -> Any:
        return self.api.get(path, params=params, headers=self.bearer(user))

    def clear(self, user: UUID, order: UUID, seq: int, key: str | None = None) -> Any:
        return self._decide(user, order, seq, "clear", key)

    def acknowledge(self, user: UUID, order: UUID, seq: int, key: str | None = None) -> Any:
        return self._decide(user, order, seq, "acknowledge", key)

    def _decide(
        self, user: UUID, order: UUID, seq: int, what: str, key: str | None, **body: Any
    ) -> Any:
        headers = self.bearer(user, **({"Idempotency-Key": key} if key else {}))
        return self.api.post(
            f"{REVIEW}/{order}/{what}", json={"change_seq": seq, **body}, headers=headers
        )

    def clear_shift(
        self, user: UUID, shift: UUID, seq: int, *, key: str | None = None, **decision: Any
    ) -> Any:
        """`clear` with a `shift` decision (v0.8); no decision sends `shift: null`."""
        return self._decide(user, shift, seq, "clear", key, shift=decision or None)

    def put_date(self, user: UUID, location: UUID, day: dt.date | None) -> Any:
        body = {"cutover_date": None if day is None else day.isoformat()}
        return self.api.put(f"{CUTOVERS}/{location}", json=body, headers=self.bearer(user))

    def rows(self, user: UUID, **params: Any) -> dict[UUID, dict[str, Any]]:
        answer = self.get(user, REVIEW, **params)
        assert answer.status_code == 200, answer.text
        return {UUID(r.get("order_id") or r["shift_id"]): r for r in answer.json()["items"]}

    def one(self, sql: str, *args: object) -> Any:
        row = self.admin.execute(sql, args).fetchone()
        return None if row is None else row[0]

    def audit(self, action: str, entity: UUID) -> list[tuple[Any, ...]]:
        """(actor, after) of each audit row of `action` on `entity`, oldest first."""
        rows = self.admin.execute(
            """select actor_user_id, after from public.audit_log
               where tenant_id = %s and action = %s and entity_id = %s order by ts, id""",
            (self.rig.tenant, action, entity),
        ).fetchall()
        return [tuple(r) for r in rows]

    # Orders ------------------------------------------------------------------------------------

    def held(self, day: dt.date = DAY, by: UUID | None = None) -> tuple[p.Order, int]:
        """A paid order of `here` pushed with no PIN session behind it: held
        `identity_unverified`. Answers it and its change_seq as the reconcile lists it."""
        tablet = self.rig.device()
        person = by or self.rig.person("cashier")
        order = paid_order(self.rig, tablet, person, on(day), 2800, 4500)
        self.rig.prove = False
        self.rig.push(tablet, orders=[order])
        self.rig.prove = True
        return order, held_seq(self.rig, order.id)

    def merged_away(self, day: dt.date = DAY) -> tuple[p.Order, int]:
        """A paid order emptied (voids, reversal) and merged into another: `merged_away`."""
        rig = self.rig
        tablet = rig.device()
        cashier, manager = rig.person("cashier"), rig.person("manager")
        a = paid_order(rig, tablet, cashier, on(day), 2800)
        b = paid_order(rig, tablet, cashier, on(day, 15), 3100)
        rig.push(tablet, orders=[a, b])
        late = on(day, 18)
        emptied = reopened(
            a,
            manager,
            tablet,
            late,
            lines=[void(x, manager, late, "cliente_cambio") for x in a.lines],
            payments=[reversed_(a.payments[0], manager, late)],
        )
        rig.push(tablet, orders=[emptied])
        out = merged(emptied, b.id, manager, tablet, on(day, 19))
        rig.push(tablet, orders=[out])
        return out, held_seq(rig, a.id)

    def permission_held(
        self, day: dt.date = DAY, *, discount_by: UUID | None = None, on_line: bool = False
    ) -> tuple[p.Order, int]:
        """A paid order of `here`, every act PIN-proven, reopened by a waiter without
        `pos.reopen`: held `permission_missing`, its clean ticket kept. With `discount_by`, that
        person gave a 10 % discount on the order (`on_line`: on its first line) before it was
        paid, and did nothing else on it."""
        rig = self.rig
        tablet = rig.device()
        cashier, waiter = rig.person("cashier"), rig.person("waiter")
        when = on(day)
        order = paid_order(rig, tablet, cashier, when, 2800, 4500)
        if discount_by is not None:
            off = p.Discount(
                kind=p.DiscountKind.percent, percent=Decimal("10"), reason_code="promo",
                at=when + dt.timedelta(minutes=5), by=discount_by,
            )  # fmt: skip
            if on_line:
                first = order.lines[0].model_copy(update={"discount": off})
                order = edited(order, lines=[first, *order.lines[1:]])
            else:
                order = edited(order, discount=off)
            pay = order.payments[0].model_copy(update={"amount": order.totals.total})
            order = edited(order, payments=[pay])
        rig.prove = True
        rig.push(tablet, orders=[order])
        later = on(day, 18)
        reopen = p.OrderEvent(
            id=uuid4(), kind=p.OrderEventKind.reopened, at=later, by=waiter, device_id=tablet
        )
        reopened = edited(
            order, status=p.OrderStatus.open, reopen_count=1, events=[*order.events, reopen]
        )
        rig.push(tablet, orders=[reopened])
        return reopened, held_seq(rig, order.id)

    def linked_staff(self, user: UUID, location: UUID | None = None) -> UUID:
        """A POS person linked to the account `user` (their own PIN on a tablet), at `location`
        (here by default)."""
        person = self.rig.person("manager", linked=location is None)
        if location is not None:
            self.admin.execute(
                "insert into public.staff_location (tenant_id, staff_id, location_id)"
                " values (%s, %s, %s)",
                (self.rig.tenant, person, location),
            )
        self.admin.execute("update public.staff set user_id = %s where id = %s", (user, person))
        return person

    def audits(self, action: str, entity: UUID) -> list[tuple[Any, ...]]:
        """(actor, before, after) of each audit row of `action` on `entity`, oldest first."""
        rows = self.admin.execute(
            """select actor_user_id, before, after from public.audit_log
               where tenant_id = %s and action = %s and entity_id = %s order by ts, id""",
            (self.rig.tenant, action, entity),
        ).fetchall()
        return [tuple(r) for r in rows]

    # Cleanup -----------------------------------------------------------------------------------

    def cleanup(self) -> None:
        people = [*self.users, OWNER, LUPITA, IVAN]
        self.admin.execute("set session_replication_role = replica")
        self.admin.execute(
            "delete from public.api_idempotency_key where user_id = any(%s)", (people,)
        )
        self.admin.execute(
            """delete from public.audit_log where tenant_id = %s
                 and (action like 'pos_sales.%%' or action like 'pos_shift.conflict_%%')
                 and ts > now() - interval '1 hour'""",
            (self.rig.tenant,),
        )
        self.admin.execute(  # the bare orders of the re-count tests (folio R-<date>, no ticket)
            "delete from public.pos_order where tenant_id = %s and folio like 'R-2%%'",
            (self.rig.tenant,),
        )
        self.admin.execute("delete from public.membership where user_id = any(%s)", (self.users,))
        self.admin.execute("delete from public.app_user where id = any(%s)", (self.users,))
        self.admin.execute("set session_replication_role = origin")
        for user in (OWNER, LUPITA, IVAN):
            self.admin.execute(
                "update public.app_user set auth_user_id = null where id = %s", (user,)
            )


def pinned_url(db_url: str) -> str:
    """The test database with the sales tests' business today in every connection."""
    joiner = "&" if "?" in db_url else "?"
    return f"{db_url}{joiner}options=-c%20app.today%3D{SALES_TODAY.isoformat()}"


@pytest.fixture
def review(
    rig: Rig, db_url: str, sales_day: None, monkeypatch: pytest.MonkeyPatch
) -> Iterator[Review]:
    monkeypatch.setenv("MERMIA_DB_URL", pinned_url(db_url))
    with psycopg.connect(db_url, autocommit=True) as admin, TestClient(app) as api:
        app.dependency_overrides[token_verifier] = lambda: VERIFIER
        r = Review(rig=rig, api=api, admin=admin)
        for user in (OWNER, LUPITA, IVAN):
            r.auth[user] = uuid4()
            admin.execute(
                "update public.app_user set auth_user_id = %s where id = %s", (r.auth[user], user)
            )
        try:
            yield r
        finally:
            app.dependency_overrides.pop(token_verifier, None)
            r.cleanup()


def error(answer: Any) -> tuple[int, str, str]:
    body = answer.json()["error"]
    return answer.status_code, body["code"], body["message_es"]


__all__ = ["CUTOVERS", "DAY", "IVAN", "LUPITA", "OWNER", "REVIEW", "Review", "error", "review"]
