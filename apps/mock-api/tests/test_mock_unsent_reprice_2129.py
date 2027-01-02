"""TM-2129 (waiter loop r123): the owner changes a dish's price while a waiter's line of it is
unsent. The mock answers as the contract says (section 5.2 `price_changed`): a line it receives
for the first time is checked against the menu's price now, and one it already holds is never
checked again. So the tablet's new version of an unsent line at the new price raises nothing, a
version rung at the old price after the change is stored with the price the tablet sent and held
`price_changed` for the manager (never refused), and a line sent before the change keeps its
price with no flag. A rise and a drop alike."""

import datetime as dt
from collections.abc import Iterator
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
OLD = 4500


@pytest.fixture(autouse=True)
def _leave_the_demo_menu_as_it_was() -> Iterator[None]:
    menu, categories = dict(STATE.menu), list(STATE.new_categories)
    yield
    STATE.menu.clear()
    STATE.menu.update(menu)
    STATE.new_categories[:] = categories


def _dish() -> UUID:
    """A dish of this test's own at $45.00, so no other test's prices move."""
    made = client.post(
        "/v1/menu/items",
        json={"name": "Cerveza 2129", "category_id": str(demo.CATEGORIES[0].id), "price": OLD},
    )
    assert made.status_code == 201, made.text
    return UUID(made.json()["id"])


def _reprice(dish: UUID, price: int) -> None:
    answer = client.patch(f"/v1/menu/items/{dish}", json={"price": price})
    assert answer.status_code == 200, answer.text


def _line(
    dish: UUID,
    check: UUID,
    at: dt.datetime,
    price: int,
    qty: int = 1,
    replaces: UUID | None = None,
    sent: bool = False,
) -> p.OrderLine:
    return p.OrderLine(
        id=uuid4(),
        menu_item_id=dish,
        name="Cerveza 2129",
        qty=Decimal(qty),
        price=price,
        tax_rate=Decimal("0.16"),
        check_id=check,
        created_at=at,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        sent_at=at if sent else None,
        replaces_line_id=replaces,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def _order(check: UUID, at: dt.datetime, *lines: p.OrderLine) -> p.Order:
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="R123-2129",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=at,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=at,
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=list(lines),
            totals=ZERO,
        )
    )


def _with(order: p.Order, *lines: p.OrderLine) -> p.Order:
    """The order with these lines, each line a newer one replaces marked superseded (rule 10)."""
    by = {line.replaces_line_id: line.id for line in lines if line.replaces_line_id is not None}
    marked = [line.model_copy(update={"superseded_by": by.get(line.id)}) for line in lines]
    at = max(line.created_at for line in lines)
    return compute_order(order.model_copy(update={"lines": marked, "updated_at": at}))


def _push(order: p.Order) -> PushResult:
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
    [result] = PushResponse.model_validate(answer.json()).results
    return result


@pytest.mark.parametrize("new", [5500, 3500], ids=["rise", "drop"])
def test_the_tablets_new_version_at_the_new_price_raises_nothing(new: int) -> None:
    dish, check = _dish(), uuid4()
    now = dt.datetime.now(dt.UTC)
    rung = _line(dish, check, now - dt.timedelta(minutes=3), OLD)
    order = _order(check, now - dt.timedelta(minutes=4), rung)
    assert _push(order).flags == []
    _reprice(dish, new)
    again = _line(dish, check, now - dt.timedelta(minutes=1), new, qty=2, replaces=rung.id)
    result = _push(_with(order, rung, again))
    assert result.outcome is not PushOutcome.rejected
    assert result.flags == []
    stored = client.get(f"/v1/orders/{order.id}").json()
    assert stored["totals"]["total"] == 2 * new


@pytest.mark.parametrize("new", [5500, 3500], ids=["rise", "drop"])
def test_a_version_rung_at_the_old_price_after_the_change_is_kept_and_held(new: int) -> None:
    dish, check = _dish(), uuid4()
    now = dt.datetime.now(dt.UTC)
    rung = _line(dish, check, now - dt.timedelta(minutes=3), OLD)
    order = _order(check, now - dt.timedelta(minutes=4), rung)
    assert _push(order).flags == []
    _reprice(dish, new)
    stale = _line(dish, check, now - dt.timedelta(minutes=1), OLD, qty=2, replaces=rung.id)
    result = _push(_with(order, rung, stale))
    assert result.outcome is not PushOutcome.rejected
    assert result.flags == [p.SyncFlag.price_changed]
    stored = client.get(f"/v1/orders/{order.id}").json()
    assert stored["totals"]["total"] == 2 * OLD  # the price the tablet sent, never rewritten
    assert stored["flags"] == ["price_changed"]


@pytest.mark.parametrize("new", [5500, 3500], ids=["rise", "drop"])
def test_a_line_sent_before_the_change_keeps_its_price_with_no_flag(new: int) -> None:
    dish, check = _dish(), uuid4()
    now = dt.datetime.now(dt.UTC)
    sent = _line(dish, check, now - dt.timedelta(minutes=3), OLD, sent=True)
    order = _order(check, now - dt.timedelta(minutes=4), sent)
    assert _push(order).flags == []
    _reprice(dish, new)
    more = _line(dish, check, now - dt.timedelta(minutes=1), new)
    result = _push(_with(order, sent, more))
    assert result.flags == []
    stored = client.get(f"/v1/orders/{order.id}").json()
    assert stored["totals"]["total"] == OLD + new
