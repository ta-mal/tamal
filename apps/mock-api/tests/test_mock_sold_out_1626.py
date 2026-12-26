"""#1626 (proposed): a push that carries a dish sent while it was agotado is stored as sent and
flagged `sold_out_sent`, never refused; the next pull carries the flag to the kitchen's screen."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import (
    PosSnapshot,
    PullResponse,
    PushOutcome,
    PushRequest,
    PushResponse,
    as_json,
)
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
# The second last dish of the demo menu: no other test of the shared mock marks it agotado.
DISH = demo.MENU_ITEMS[-2]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _order(sent_at: dt.datetime) -> p.Order:
    check_id = uuid4()
    opened = sent_at - dt.timedelta(minutes=2)
    line = p.OrderLine(
        id=uuid4(),
        menu_item_id=DISH.id,
        name=DISH.name,
        qty=D("1"),
        price=DISH.price,
        tax_rate=DISH.tax_rate,
        check_id=check_id,
        created_at=opened,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        sent_at=sent_at,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-1626",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=sent_at,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            totals=ZERO,
        )
    )


def _push(order: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json())


def _set(available: bool, at: dt.datetime | None) -> None:
    held = next(m for m in STATE.full_menu() if m.id == DISH.id)
    STATE.change_menu_item(held.model_copy(update={"is_available": available}))
    if at is None:
        STATE.availability_clock.pop(DISH.id, None)
    else:
        STATE.availability_clock[DISH.id] = at


def test_a_dish_sent_after_it_ran_out_is_stored_and_flagged_for_the_kitchen() -> None:
    now = dt.datetime.now(dt.UTC)
    where = {"location_id": str(demo.LOC)}
    cursor = PosSnapshot.model_validate(client.get("/v1/pos/snapshot", params=where).json()).cursor
    try:
        _set(False, now - dt.timedelta(minutes=1))
        late = _order(now)
        result = _push(late).results[0]
        assert (result.outcome, result.flags) == (PushOutcome.applied, [p.SyncFlag.sold_out_sent])
        # Sent before the mark: nothing to flag.
        early = _push(_order(now - dt.timedelta(minutes=5))).results[0]
        assert (early.outcome, early.flags) == (PushOutcome.applied, [])
        pulled = PullResponse.model_validate(
            client.get("/v1/pos/sync/pull", params={**where, "cursor": cursor}).json()
        )
        mine = next(o for o in pulled.changes.orders if o.id == late.id)
        assert mine.flags == [p.SyncFlag.sold_out_sent]
        assert [x.sent_at for x in mine.lines] == [now]
    finally:
        _set(True, None)
