"""#1988 (waiter loop r96): the mock keeps a dish a tablet sent offline on a bill another tablet
charged and closed meanwhile: stored on the closed bill with what it still owes, flagged
`sync_conflict`, never refused; the next pull brings both to every tablet."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import (
    PullResponse,
    PushOutcome,
    PushRequest,
    PushResponse,
    PushResult,
    as_json,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _line(check: UUID, at: dt.datetime, item: int) -> p.OrderLine:
    """One of the demo's dishes at its menu price (another price would raise `price_changed`)."""
    zero = p.LineAmounts(gross=0, discount=0, net=0, tax=0)
    dish = demo.MENU_ITEMS[item]
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=dish.id,
        name=dish.name,
        qty=Decimal(1),
        price=dish.price,
        tax_rate=dish.tax_rate,
        check_id=check,
        created_at=at,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        sent_at=at,
        amounts=zero,
    )


def _push(device: UUID, *orders: p.Order) -> list[PushResult]:
    body = PushRequest(
        device_id=device,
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


def test_a_dish_sent_offline_onto_a_bill_closed_meanwhile_is_kept_owed_and_flagged() -> None:
    now = dt.datetime.now(dt.UTC)
    check = uuid4()
    first = _line(check, now - dt.timedelta(minutes=10), 0)
    base = compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="R96-1988",
            channel=p.OrderChannel.dine_in,
            table_id=None,
            status=p.OrderStatus.open,
            opened_at=now - dt.timedelta(minutes=11),
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now - dt.timedelta(minutes=10),
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[first],
            totals=ZERO,
        )
    )
    assert _push(demo.DEVICE_2, base)[0].outcome is PushOutcome.applied
    # tablet A, offline, sends one more dish
    late = _line(check, now - dt.timedelta(minutes=5), 1)
    on_a = compute_order(
        base.model_copy(update={"lines": [first, late], "updated_at": late.created_at})
    )
    # tablet B, which never saw it, charges the first dish and closes the bill
    closed_at = now - dt.timedelta(minutes=3)
    paid = p.Payment(
        id=uuid4(),
        check_id=check,
        shift_id=demo.OPEN_SHIFT.id,
        method=p.PaymentMethod.cash,
        amount=first.price,
        tip=0,
        created_at=closed_at,
        created_by=demo.BETO,  # the cashier
        device_id=demo.DEVICE_2,
    )
    on_b = compute_order(
        base.model_copy(
            update={
                "status": p.OrderStatus.closed,
                "closed_at": closed_at,
                "payments": [paid],
                "updated_at": closed_at,
            }
        )
    )
    assert _push(demo.DEVICE_2, on_b)[0].flags == []
    [answer] = _push(demo.DEVICE_2, on_a)
    assert answer.outcome is PushOutcome.merged
    assert answer.flags == [p.SyncFlag.sync_conflict]
    where = {"location_id": str(demo.LOC), "cursor": "0", "limit": "500"}
    kept: p.Order | None = None
    while kept is None:
        page = PullResponse.model_validate(client.get("/v1/pos/sync/pull", params=where).json())
        kept = next((o for o in page.changes.orders if o.id == base.id), None)
        if kept is None:
            assert page.has_more, "the bill never came back in the pull"
            where["cursor"] = page.cursor
    assert kept.status is p.OrderStatus.closed
    both = first.price + late.price
    assert (kept.totals.total, kept.totals.paid, kept.totals.due) == (both, first.price, late.price)
    assert kept.flags == [p.SyncFlag.sync_conflict]
