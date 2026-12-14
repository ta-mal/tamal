"""#659 (proposed): the cost figures no real route reads yet, read through the very session a
route gets for a PIN token (`session.open_session`: the token's holder and its claims).

A manager who typed their PIN on a shared tablet reads no count's expected cost, no alert that
carries money (only `low_stock`), and no pending change or audit row (proposed prices); the same
manager with their own account reads all of them. So the first count-variance, alerts or
pending-changes route answers a PIN session without the cost, whatever permission it asks for.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.security import HTTPAuthorizationCredentials
from pin_session_rig import Pins, manager_account, pin_rig
from push_rig import Rig
from starlette.requests import Request
from v1_rig import VERIFIER

from mermia_api.v1.session import Session, open_session

pytestmark = pytest.mark.db


@pytest.fixture
def pins(rig: Rig, db_url: str) -> Iterator[Pins]:
    with pin_rig(rig, db_url) as p:
        yield p


@contextmanager
def read_as(token: str) -> Iterator[Session]:
    """The session a `GET` route would get with this bearer token (a PIN one or an account's)."""
    scope = {
        "type": "http",
        "method": "GET",
        "path": "/v1/me",
        "headers": [],
        "query_string": b"",
        "client": ("127.0.0.1", 50000),
        "state": {"request_id": "tm-659"},
    }
    bearer = HTTPAuthorizationCredentials(scheme="Bearer", credentials=token)
    with contextmanager(open_session)(Request(scope), bearer, VERIFIER) as session:
        yield session  # the test only reads


@dataclass(frozen=True)
class Rows:
    expected: UUID
    alerts: dict[str, UUID]
    pending: UUID
    audit: UUID


@contextmanager
def cost_rows(pins: Pins) -> Iterator[Rows]:
    """A count of a new ingredient with its expected cost, one alert of each kind, a proposed
    price and its audit row, all in the rig's restaurant; removed after."""
    rig, conn = pins.rig, pins.rig.conn
    ingredient, count, line, expected = uuid4(), uuid4(), uuid4(), uuid4()
    alerts = {
        k: uuid4() for k in ("low_stock", "margin_breach", "price_increase", "inventory_variance")
    }
    pending, audit = uuid4(), uuid4()
    conn.execute(
        "insert into public.ingredient (id, tenant_id, name, base_unit) values (%s, %s, %s, 'g')",
        (ingredient, rig.tenant, f"Harina {ingredient}"),
    )
    conn.execute(
        """insert into public.stock_count (id, tenant_id, location_id, started_by)
           values (%s, %s, %s, %s)""",
        (count, rig.tenant, rig.here, pins.manager),
    )
    conn.execute(
        """insert into public.stock_count_line (id, tenant_id, location_id, count_id, ingredient_id)
           values (%s, %s, %s, %s, %s)""",
        (line, rig.tenant, rig.here, count, ingredient),
    )
    conn.execute(
        """insert into public.stock_count_expected
             (id, tenant_id, location_id, count_line_id, expected_qty, unit_cost)
           values (%s, %s, %s, %s, 7000, '0.185')""",
        (expected, rig.tenant, rig.here, line),
    )
    conn.execute(
        """insert into public.alert (id, tenant_id, location_id, kind, ingredient_id, menu_item_id,
             stock_count_id, as_of, value, threshold, confidence, old_unit_price, new_unit_price,
             avg_unit_price)
           values (%(low_stock)s, %(t)s, %(here)s, 'low_stock', %(ing)s, null, null,
                   current_date, 2, 5, null, null, null, null),
                  (%(margin_breach)s, %(t)s, %(here)s, 'margin_breach', null, %(item)s, null,
                   current_date, 41, 35, 'confirmed', null, null, null),
                  (%(price_increase)s, %(t)s, null, 'price_increase', %(ing)s, null, null,
                   current_date, 20, 10, null, '0.150', '0.180', '0.155'),
                  (%(inventory_variance)s, %(t)s, %(here)s, 'inventory_variance', null, null,
                   %(count)s, current_date, 90000, 50000, null, null, null, null)""",
        {**alerts, "t": rig.tenant, "here": rig.here, "ing": ingredient, "item": rig.item}
        | {"count": count},
    )
    conn.execute(
        """insert into public.pending_change (id, tenant_id, kind, payload, proposed_via)
           values (%s, %s, 'ingredient_price', '{"unit_price": "0.185"}', 'agent')""",
        (pending, rig.tenant),
    )
    conn.execute(
        """insert into public.audit_log (id, tenant_id, actor_kind, action, after)
           values (%s, %s, 'system', 'ingredient_price.set', '{"unit_price_net": "0.185"}')""",
        (audit, rig.tenant),
    )
    conn.commit()
    try:
        yield Rows(expected=expected, alerts=alerts, pending=pending, audit=audit)
    finally:
        with psycopg.connect(rig.db_url, autocommit=True) as admin:
            admin.execute("set session_replication_role = replica")  # the audit log is append-only
            admin.execute("delete from public.audit_log where id = %s", (audit,))
            admin.execute("delete from public.pending_change where id = %s", (pending,))
            admin.execute("delete from public.alert where id = any(%s)", (list(alerts.values()),))
            admin.execute("delete from public.stock_count_expected where id = %s", (expected,))
            admin.execute("delete from public.stock_count_line where id = %s", (line,))
            admin.execute("delete from public.stock_count where id = %s", (count,))
            admin.execute("delete from public.ingredient where id = %s", (ingredient,))


def seen(session: Session, rows: Rows) -> dict[str, list[str]]:
    """What the session reads of the rows: by table, the sorted values of one column."""

    def one_column(sql: str, ids: list[UUID]) -> list[str]:
        return sorted(str(r[0]) for r in session.conn.execute(sql, (ids,)).fetchall())

    return {
        "expected": one_column(
            "select unit_cost from public.stock_count_expected where id = any(%s)", [rows.expected]
        ),
        "alerts": one_column(
            "select kind from public.alert where id = any(%s)", list(rows.alerts.values())
        ),
        "pending": one_column(
            "select payload from public.pending_change where id = any(%s)", [rows.pending]
        ),
        "audit": one_column("select after from public.audit_log where id = any(%s)", [rows.audit]),
    }


def test_a_pin_session_reads_no_count_cost_cost_alert_or_proposed_price(pins: Pins) -> None:
    token = pins.staff_token(pins.session())
    with cost_rows(pins) as rows, manager_account(pins) as bearer:
        with read_as(token) as by_pin:
            assert seen(by_pin, rows) == {
                "expected": [],
                "alerts": ["low_stock"],
                "pending": [],
                "audit": [],
            }
        with read_as(bearer["Authorization"].removeprefix("Bearer ")) as by_account:
            assert seen(by_account, rows) == {
                "expected": ["0.185000"],
                "alerts": sorted(rows.alerts),
                "pending": ["{'unit_price': '0.185'}"],
                "audit": ["{'unit_price_net': '0.185'}"],
            }
