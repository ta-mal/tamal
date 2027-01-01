"""TM-2151 (waiter loop r130): two tablets charge the same $130.00 bill seconds apart. The mock
keeps both payments and flags the bill `sync_conflict` in either order of arrival, never refusing;
the pull brings every tablet the merged bill, on which the later payment is the extra one
(`double_charges`: the second tablet's notice, Alertas and Caja read it). The second tablet's
"Deshacer mi cobro" (its charger's own undo, by id) and the close after it clear the flag and the
extra payment."""

import datetime as dt
from decimal import Decimal
from itertools import permutations
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PullResponse, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_pos_core.double_charge import double_charges

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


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


def _pulled(order_id: UUID) -> p.Order:
    where = {"location_id": str(demo.LOC), "cursor": "0", "limit": "500"}
    while True:
        page = PullResponse.model_validate(client.get("/v1/pos/sync/pull", params=where).json())
        kept = next((o for o in page.changes.orders if o.id == order_id), None)
        if kept is not None:
            return kept
        assert page.has_more, "the bill never came back in the pull"
        where["cursor"] = page.cursor


def _bill(now: dt.datetime) -> p.Order:
    check = uuid4()
    dish = demo.MENU_ITEMS[0]
    sent = now - dt.timedelta(minutes=10)
    line = p.OrderLine(
        id=uuid4(),
        menu_item_id=dish.id,
        name=dish.name,
        qty=Decimal(1),
        price=dish.price,
        tax_rate=dish.tax_rate,
        check_id=check,
        created_at=sent,
        created_by=demo.ANA,
        device_id=demo.DEVICE,
        sent_at=sent,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="R130-2151",
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            opened_at=sent,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE,
            updated_at=sent,
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            totals=ZERO,
        )
    )


def _charged(base: p.Order, when: dt.datetime, by: UUID, device: UUID) -> p.Order:
    """A tablet charges the whole bill in cash, exact, and closes it."""
    paid = p.Payment(
        id=uuid4(),
        check_id=base.checks[0].id,
        shift_id=demo.OPEN_SHIFT.id,
        method=p.PaymentMethod.cash,
        amount=base.totals.total,
        tip=0,
        created_at=when,
        created_by=by,
        device_id=device,
    )
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=when, by=by, device_id=device
    )
    return compute_order(
        base.model_copy(
            update={
                "status": p.OrderStatus.closed,
                "closed_at": when,
                "payments": [paid],
                "events": [closing],
                "updated_at": when,
            }
        )
    )


def _undone(charged: p.Order, when: dt.datetime, by: UUID, device: UUID) -> p.Order:
    """ "Deshacer mi cobro": the charger's own undo of that payment by id (#1287), then the bill,
    still paid by the other tablet, closed again."""
    [paid] = charged.payments
    back = p.PaymentReversal(at=when, by=by, reason_code="undo_charge", device_id=device)
    reopened = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.reopened,
        at=when,
        by=by,
        device_id=device,
        reason_code="undo_charge",
        data={"cycle": 1, "payment_id": str(paid.id)},
    )
    again = when + dt.timedelta(seconds=1)
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=again, by=by, device_id=device
    )
    return compute_order(
        charged.model_copy(
            update={
                "payments": [paid.model_copy(update={"reversal": back})],
                "reopen_count": 1,
                "events": [*charged.events, reopened, closing],
                "updated_at": again,
            }
        )
    )


def test_two_tablets_charging_one_bill_are_one_flagged_overpay_cleared_by_the_undo() -> None:
    for order_of_arrival in permutations((0, 1)):
        now = dt.datetime.now(dt.UTC)
        base = _bill(now)
        assert _push(demo.DEVICE, base)[0].flags == []
        total = base.totals.total
        # The manager charges first; the cashier, with no `pos.void` nor `pos.reopen`, second.
        charges = (
            _charged(base, now - dt.timedelta(seconds=8), demo.MARISOL, demo.DEVICE),
            _charged(base, now - dt.timedelta(seconds=6), demo.BETO, demo.DEVICE_2),
        )
        devices = (demo.DEVICE, demo.DEVICE_2)
        answers = [_push(devices[n], charges[n])[0] for n in order_of_arrival]
        assert p.SyncFlag.sync_conflict in answers[-1].flags, order_of_arrival
        kept = _pulled(base.id)
        assert (kept.totals.paid, kept.totals.due) == (2 * total, -total)
        [extra] = double_charges(kept)
        assert (extra.payment_id, extra.by, extra.amount) == (
            charges[1].payments[0].id,
            demo.BETO,
            total,
        )
        assert (extra.first_payment_id, extra.first_by) == (
            charges[0].payments[0].id,
            demo.MARISOL,
        )

        undo = _undone(charges[1], now - dt.timedelta(seconds=3), demo.BETO, demo.DEVICE_2)
        [answer] = _push(demo.DEVICE_2, undo)
        assert answer.flags == [], order_of_arrival
        kept = _pulled(base.id)
        assert double_charges(kept) == []
        assert kept.status is p.OrderStatus.closed
        assert (kept.totals.paid, kept.totals.due) == (total, 0)
        assert kept.flags == []
