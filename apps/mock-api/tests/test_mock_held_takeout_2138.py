"""TM-2138 (proposed, recommended default, waiter loop r126): on the mock, a dish of a take-out
still held from the kitchen ("Programado") is taken off, or the take-out cancelled, by a waiter
with no manager's PIN; after the release (the fire time, or "Mandar ya") the same void is stored
and held `permission_missing`. The mock's clock is the server's: pickup 30 minutes ahead is held,
10 minutes ahead already fired (the kitchen gets it 15 minutes before)."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _takeout(pickup_in: dt.timedelta) -> p.Order:
    """Ana rings two dishes on a take-out, sends them and sets the pickup time."""
    check_id = uuid4()
    now = dt.datetime.now(dt.UTC)
    item = demo.ITEM[demo.item_id("P001")]

    def dish() -> p.OrderLine:
        return p.OrderLine(
            id=uuid4(), menu_item_id=item.id, name=item.name, qty=D("1"), price=item.price,
            tax_rate=item.tax_rate, check_id=check_id, created_at=now, created_by=demo.ANA,
            device_id=demo.DEVICE_2, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
            sent_at=now,
        )  # fmt: skip

    sent = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.sent, at=now, by=demo.ANA, device_id=demo.DEVICE_2
    )
    return compute_order(
        p.Order(
            id=uuid4(), location_id=demo.LOC, business_date=demo.TODAY, folio="C-2138",
            channel=p.OrderChannel.takeout, status=p.OrderStatus.open, opened_at=now,
            opened_by=demo.ANA, assigned_to=demo.ANA, device_id=demo.DEVICE_2, updated_at=now,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[dish(), dish()], events=[sent], totals=ZERO, name="Nena",
            pickup_at=now + pickup_in, changed_at=p.OrderChangedAt(pickup=now),
        )
    )  # fmt: skip


def _push(order: p.Order) -> PushResponse:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    response = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert response.status_code == 200, response.text
    return PushResponse.model_validate(response.json())


def _void(order: p.Order, *, every: bool = False) -> p.Order:
    now = dt.datetime.now(dt.UTC)
    off = p.LineVoid(at=now, by=demo.ANA, reason_code="customer_changed", was_prepared=False)
    lines = [
        x.model_copy(update={"void": off}) if every or i == 1 else x
        for i, x in enumerate(order.lines)
    ]
    return compute_order(order.model_copy(update={"lines": lines, "updated_at": now}))


def _flags(order: p.Order) -> list[p.SyncFlag]:
    [result] = _push(order).results
    return result.flags


def test_a_held_dish_is_taken_off_by_the_waiter_with_no_pin() -> None:
    order = _takeout(dt.timedelta(minutes=30))
    assert p.SyncFlag.permission_missing not in _flags(order)
    voided = _void(order)
    assert p.SyncFlag.permission_missing not in _flags(voided)
    # pushed again (another sync): judged by the receipt the mock kept
    assert p.SyncFlag.permission_missing not in _flags(voided)


def test_a_dish_of_a_take_out_already_released_needs_the_pin() -> None:
    order = _takeout(dt.timedelta(minutes=10))  # its fire time already passed
    _push(order)
    assert p.SyncFlag.permission_missing in _flags(_void(order))


def test_after_mandar_ya_the_void_needs_the_pin() -> None:
    order = _takeout(dt.timedelta(minutes=30))
    now = dt.datetime.now(dt.UTC)
    fired = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.kitchen_fired, at=now, by=demo.ANA,
        device_id=demo.DEVICE_2,
    )  # fmt: skip
    order = order.model_copy(update={"events": [*order.events, fired]})
    _push(order)
    assert p.SyncFlag.permission_missing in _flags(_void(order))


def test_the_held_take_out_is_cancelled_with_no_pin() -> None:
    order = _takeout(dt.timedelta(minutes=30))
    _push(order)
    now = dt.datetime.now(dt.UTC)
    gone = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.cancelled, at=now, by=demo.ANA,
        device_id=demo.DEVICE_2, reason_code="customer_changed", data={"cycle": 0},
    )  # fmt: skip
    voided = _void(order, every=True)
    cancelled = voided.model_copy(
        update={
            "status": p.OrderStatus.cancelled,
            "cancelled_at": now,
            "events": [*voided.events, gone],
        }
    )
    assert p.SyncFlag.permission_missing not in _flags(cancelled)
