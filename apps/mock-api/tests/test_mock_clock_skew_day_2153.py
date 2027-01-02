"""TM-2153 (proposed, recommended default, waiter loop r131): a sale a tablet makes on a clock
27 h ahead is stored with the business day of the server's clock when the push arrives, flagged
`clock_skew`, never refused; and a sale on a right clock keeps the day of its opening."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
DISH = demo.MENU_ITEMS[0]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _order(opened: dt.datetime) -> p.Order:
    """A bill as a tablet whose clock reads `opened` writes it: opened, dated and stamped then."""
    check_id = uuid4()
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
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=STATE.business_date_of(opened),
            folio=f"C-{uuid4().hex[:4].upper()}",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=opened,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            totals=ZERO,
        )
    )


def _push(order: p.Order, sent_at: dt.datetime) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2, location_id=demo.LOC, sent_at=sent_at, orders=as_json([order])
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json())


def test_a_sale_on_a_clock_27_hours_ahead_is_filed_on_the_servers_day() -> None:
    now = dt.datetime.now(dt.UTC)
    ahead = now + dt.timedelta(hours=27)
    sale = _order(ahead)
    assert sale.business_date != STATE.business_date_of(now)
    result = _push(sale, ahead).results[0]
    assert result.outcome is PushOutcome.applied  # stored, never refused
    assert p.SyncFlag.clock_skew in result.flags
    _, stored = STATE.orders[sale.id]
    assert stored.business_date == STATE.business_date_of(now)
    assert stored.opened_at == sale.opened_at  # the tablet's instant, as it sent it


def test_a_sale_on_a_right_clock_keeps_the_day_of_its_opening() -> None:
    now = dt.datetime.now(dt.UTC)
    sale = _order(now)
    result = _push(sale, now).results[0]
    assert p.SyncFlag.clock_skew not in result.flags
    _, stored = STATE.orders[sale.id]
    assert stored.business_date == sale.business_date
