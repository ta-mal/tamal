"""#2001 (proposed, "unir-con-descuento"): a waiter's join into a bill with a discount on all of it
is stored and held `permission_missing` (the dishes that come in fall under a discount nobody gave
for them); the same join with a manager on its `merged_in` event, or by a manager, is clean."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
PASTOR = demo.ITEM[demo.item_id("P001")]


def _push(*orders: p.Order) -> list[PushResult]:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(list(orders)),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json()).results


def _line(check: UUID, at: dt.datetime) -> p.OrderLine:
    return p.OrderLine(
        id=uuid4(),
        check_id=check,
        menu_item_id=PASTOR.id,
        name=PASTOR.name,
        qty=Decimal(1),
        price=PASTOR.price,
        tax_rate=PASTOR.tax_rate,
        created_at=at,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def _bill(folio: str) -> tuple[p.Order, dt.datetime]:
    """Mesa 5's bill: a dish and, 20 minutes ago, Marisol's 10 % on all of it."""
    now = dt.datetime.now(dt.UTC)
    opened = now - dt.timedelta(minutes=30)
    check = uuid4()
    bill = p.Order(
        id=uuid4(),
        location_id=demo.LOC,
        business_date=demo.TODAY,
        folio=folio,
        channel=p.OrderChannel.dine_in,
        status=p.OrderStatus.open,
        opened_at=opened,
        opened_by=demo.ANA,
        assigned_to=demo.ANA,
        device_id=demo.DEVICE_2,
        updated_at=now - dt.timedelta(minutes=20),
        checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        lines=[_line(check, opened)],
        discount=p.Discount(
            kind=p.DiscountKind.percent,
            percent=Decimal(10),
            reason_code="promo",
            at=now - dt.timedelta(minutes=20),
            by=demo.MARISOL,
        ),
        totals=ZERO,
    )
    return compute_order(bill), now


def _joined(bill: p.Order, now: dt.datetime, by: UUID, authorized_by: UUID | None) -> p.Order:
    """The bill after a join at `now`: a copy of the other bill's dish and the `merged_in`."""
    joined = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.merged_in,
        at=now,
        by=by,
        authorized_by=authorized_by,
        device_id=demo.DEVICE_2,
        data={"from_order_id": str(uuid4()), "line_count": 1, "cycle": 0},
    )
    copy = _line(bill.checks[0].id, now).model_copy(update={"created_by": by})
    return compute_order(
        bill.model_copy(
            update={"lines": [*bill.lines, copy], "events": [joined], "updated_at": now}
        )
    )


def test_a_waiter_s_join_into_a_discounted_bill_is_stored_and_held() -> None:
    bill, now = _bill("J-2001-1")
    [first] = _push(bill)
    assert (first.outcome, first.flags) == (PushOutcome.applied, [])
    [result] = _push(_joined(bill, now, demo.ANA, None))
    assert result.outcome is not PushOutcome.rejected  # stored, never refused
    assert result.flags == [p.SyncFlag.permission_missing]


def test_a_join_a_manager_allowed_or_made_is_clean() -> None:
    for folio, by, allowed in (
        ("J-2001-2", demo.ANA, demo.MARISOL),
        ("J-2001-3", demo.MARISOL, None),
    ):
        bill, now = _bill(folio)
        _push(bill)
        [result] = _push(_joined(bill, now, by, allowed))
        assert result.outcome is not PushOutcome.rejected
        assert result.flags == []
