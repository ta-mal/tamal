"""TM-2126 (waiter loop r122): two tablets tap "Enviar" on one table 1.5 s apart, before either
pulled the other's send. The mock stores both `sent` events (a union by id) and keeps the dish's
earliest `sent_at`; what the order then draws at Cocina (`tamal_pos_core.kitchen_tickets`, which
every screen and printer reads) is one ticket for the dish, whichever push arrives first."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PullResponse, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_pos_core import ticket_lines

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _push(order: p.Order) -> list[PushResult]:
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
    return PushResponse.model_validate(answer.json()).results


def _pulled(order_id: UUID) -> p.Order:
    where = {"location_id": str(demo.LOC), "cursor": "0", "limit": "500"}
    while True:
        page = PullResponse.model_validate(client.get("/v1/pos/sync/pull", params=where).json())
        found = next((o for o in page.changes.orders if o.id == order_id), None)
        if found is not None:
            return found
        assert page.has_more, "the order never came back in the pull"
        where["cursor"] = page.cursor


def _dish(check: UUID, at: dt.datetime, item: int) -> p.OrderLine:
    """One of the demo's dishes at its menu price, not sent yet."""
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
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def _base(lines: list[p.OrderLine], at: dt.datetime, check: UUID) -> p.Order:
    return p.Order(
        id=uuid4(),
        location_id=demo.LOC,
        business_date=demo.TODAY,
        folio="R122-2126",
        channel=p.OrderChannel.dine_in,
        table_id=None,
        status=p.OrderStatus.open,
        opened_at=at,
        opened_by=demo.ANA,
        assigned_to=demo.ANA,
        device_id=demo.DEVICE_2,
        updated_at=at,
        checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
        lines=lines,
        totals=ZERO,
    )


def _sent(base: p.Order, who: UUID, at: dt.datetime, dishes: list[p.OrderLine]) -> p.Order:
    """The order as one tablet pushes it after its "Enviar" at Cocina of `dishes`."""
    ids = {d.id for d in dishes}
    round_id = uuid4()
    event = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.sent,
        at=at,
        by=who,
        device_id=demo.DEVICE_2,
        data={"station_id": str(demo.KITCHEN), "line_ids": [str(d.id) for d in dishes]},
    )
    lines = [
        d.model_copy(update={"sent_at": at, "round_id": round_id}) if d.id in ids else d
        for d in base.lines
    ]
    return compute_order(
        base.model_copy(update={"lines": lines, "events": [event], "updated_at": at})
    )


def _tickets(order: p.Order) -> list[list[UUID]]:
    drawn = ticket_lines(order)
    sends = sorted(
        (e for e in order.events if e.kind is p.OrderEventKind.sent), key=lambda e: (e.at, e.id)
    )
    return [drawn[e.id] for e in sends if drawn[e.id]]


@pytest.mark.parametrize("ana_first", [True, False])
def test_two_tablets_sending_one_dish_give_cocina_one_ticket(ana_first: bool) -> None:
    now = dt.datetime.now(dt.UTC)
    check = uuid4()
    gringa = _dish(check, now - dt.timedelta(seconds=20), 0)
    base = compute_order(_base([gringa], now - dt.timedelta(seconds=30), check))
    assert _push(base)[0].outcome.value in ("applied", "merged")
    ana = _sent(base, demo.ANA, now - dt.timedelta(seconds=3), [gringa])
    marisol = _sent(base, demo.MARISOL, now - dt.timedelta(seconds=1.5), [gringa])
    for pushed in (ana, marisol) if ana_first else (marisol, ana):
        _push(pushed)
    kept = _pulled(base.id)
    assert len([e for e in kept.events if e.kind is p.OrderEventKind.sent]) == 2
    (line,) = kept.lines
    assert line.sent_at == ana.lines[0].sent_at
    assert line.round_id == ana.lines[0].round_id
    assert _tickets(kept) == [[gringa.id]]


@pytest.mark.parametrize("ana_first", [True, False])
def test_a_later_send_with_a_new_dish_draws_only_the_new_one(ana_first: bool) -> None:
    now = dt.datetime.now(dt.UTC)
    check = uuid4()
    gringa = _dish(check, now - dt.timedelta(seconds=20), 0)
    beer = _dish(check, now - dt.timedelta(seconds=19), 1)
    base = compute_order(_base([gringa, beer], now - dt.timedelta(seconds=30), check))
    _push(base)
    ana = _sent(base, demo.ANA, now - dt.timedelta(seconds=3), [gringa])
    marisol = _sent(base, demo.MARISOL, now - dt.timedelta(seconds=1.5), [gringa, beer])
    for pushed in (ana, marisol) if ana_first else (marisol, ana):
        _push(pushed)
    assert _tickets(_pulled(base.id)) == [[gringa.id], [beer.id]]
