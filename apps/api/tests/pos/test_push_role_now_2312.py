"""TM-2312 (waiter loop r164): the real push's checks hold the role `app.pos_push_context` gives
each person for that push, and nothing the tablet says about them (the pushed documents carry no
role). The SQL reads `staff.pos_role` when the push arrives
(`20261229050000_pos_push_context_joined_tables.sql`); this test, with no database, stands in
for its rows as they read after a demotion and checks what the push then makes of them: a
manager demoted to waiter who gives a discount alone is flagged `permission_missing`, and so is
a waiter moved to the kitchen who rings a dish. The PIN token's holder is read again on every
call as well (`pin_tokens._find` selects `s.pos_role`)."""

import datetime as dt
from decimal import Decimal
from typing import Any
from uuid import UUID

from mermia_api.pos.push_store import load_known
from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Permission
from tamal_pos_core.context import UNCHECKED, PushContext
from tamal_pos_core.flags import state_flags_of_order

DEVICE = UUID("23120000-0000-7000-8000-000000000001")
LOCATION = UUID("23120000-0000-7000-8000-000000000002")
ITEM = UUID("23120000-0000-7000-8000-0000000000a1")
RENE = UUID("23120000-0000-7000-8000-0000000000b1")  # a manager at his PIN, a waiter now
OMAR = UUID("23120000-0000-7000-8000-0000000000b2")  # a waiter at his PIN, a cook now
CHECK = UUID("23120000-0000-7000-8000-0000000000c1")
AT = dt.datetime(2027, 1, 2, 14, 0, tzinfo=dt.UTC)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


class _Result:
    def __init__(self, rows: list[tuple[Any, ...]]) -> None:
        self._rows = rows

    def fetchall(self) -> list[tuple[Any, ...]]:
        return self._rows


class _Conn:
    """The database as the push finds it: Rene is a waiter and Omar a cook by now."""

    def execute(self, sql: str, *_args: Any, **_kwargs: Any) -> _Result:
        if "pos_push_stations" in sql:
            return _Result([])
        return _Result(
            [("menu_item", ITEM, ""), ("staff", RENE, "waiter"), ("staff", OMAR, "kitchen")]
        )


def _order(by: UUID, *, discount: bool) -> p.Order:
    line = p.OrderLine(
        id=UUID(int=by.int + 1),
        check_id=CHECK,
        menu_item_id=ITEM,
        name="Gringa de pastor",
        qty=Decimal(1),
        price=8500,
        tax_rate=Decimal("0.16"),
        created_at=AT,
        created_by=by,
        device_id=DEVICE,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    if discount:
        off = p.Discount(
            kind=p.DiscountKind.percent, percent=Decimal(50), reason_code="promo", at=AT, by=by
        )
        line = line.model_copy(update={"discount": off})
    return compute_order(
        p.Order(
            id=UUID(int=by.int + 2),
            location_id=LOCATION,
            business_date=AT.date(),
            folio="R-1",
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            opened_at=AT,
            opened_by=by,
            assigned_to=by,
            device_id=DEVICE,
            updated_at=AT,
            checks=[p.Check(id=CHECK, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            totals=ZERO,
        )
    )


def _flags(order: p.Order) -> set[p.SyncFlag]:
    known = load_known(_Conn(), DEVICE, [ITEM], AT, AT)  # type: ignore[arg-type]
    ctx = PushContext(
        location_id=LOCATION, device_id=DEVICE, proof_keys=UNCHECKED, staff=known.staff
    )
    return state_flags_of_order(order, ctx)


def test_the_push_holds_the_role_the_database_gives_now() -> None:
    known = load_known(_Conn(), DEVICE, [ITEM], AT, AT)  # type: ignore[arg-type]
    assert Permission.pos_discount not in known.staff[RENE]
    assert Permission.pos_sell in known.staff[RENE]
    assert Permission.pos_sell not in known.staff[OMAR]


def test_a_demoted_managers_own_discount_is_flagged() -> None:
    assert p.SyncFlag.permission_missing in _flags(_order(RENE, discount=True))
    assert p.SyncFlag.permission_missing not in _flags(_order(RENE, discount=False))


def test_a_waiter_moved_to_the_kitchen_who_rings_is_flagged() -> None:
    assert p.SyncFlag.permission_missing in _flags(_order(OMAR, discount=False))
