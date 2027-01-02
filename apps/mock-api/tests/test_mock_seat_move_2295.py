"""TM-2295 (waiter loop r159): a sent dish moved to another seat, on the mock.

The seat is a fact with its own clock: the later move stands whichever tablet pushes first, and
the pull brings it. A move a tablet made without seeing a cobro on the dish's check is stored,
never applied to the paid check: the order keeps the paying tablet's seat and check and is
flagged `totals_mismatch`, in either order of arrival."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PullResponse, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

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
        assert page.has_more, "the order never came back in the pull"
        where["cursor"] = page.cursor


def _table(now: dt.datetime) -> p.Order:
    """Two gringas on seats 1 and 2 and a beer rung on seat 1 that is seat 2's, all sent, split
    by seat: check 1 is seat 1's, check 2 seat 2's."""
    sent = now - dt.timedelta(minutes=10)
    one, two = uuid4(), uuid4()
    dish = demo.MENU_ITEMS[0]

    def dish_on(seat: int, check: UUID, n: int) -> p.OrderLine:
        return p.OrderLine(
            id=uuid4(),
            menu_item_id=dish.id,
            name=dish.name,
            qty=Decimal(1),
            price=dish.price,
            tax_rate=dish.tax_rate,
            seat=seat,
            check_id=check,
            created_at=sent + dt.timedelta(seconds=n),
            created_by=demo.ANA,
            device_id=demo.DEVICE,
            sent_at=sent + dt.timedelta(seconds=5),
            amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
        )

    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="R159-2295",
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            split_mode=p.SplitMode.by_seat,
            opened_at=sent,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE,
            guests=2,
            updated_at=sent,
            checks=[
                p.Check(id=one, seq=1, status=p.CheckStatus.open, totals=ZERO),
                p.Check(id=two, seq=2, status=p.CheckStatus.open, totals=ZERO),
            ],
            lines=[dish_on(1, one, 1), dish_on(2, two, 2), dish_on(1, one, 3)],
            totals=ZERO,
        )
    )


def _moved(base: p.Order, when: dt.datetime) -> p.Order:
    """The beer (the third line) to seat 2 and its check, at `when`."""
    beer = base.lines[2]
    two = base.checks[1].id
    clocks = beer.changed_at.model_copy(update={"seat": when, "check": when})
    moved = beer.model_copy(update={"seat": 2, "check_id": two, "changed_at": clocks})
    return compute_order(
        base.model_copy(update={"lines": [*base.lines[:2], moved], "updated_at": when})
    )


def _charged(base: p.Order, when: dt.datetime) -> p.Order:
    """Seat 1's check charged in full, in cash."""
    paid = p.Payment(
        id=uuid4(),
        check_id=base.checks[0].id,
        shift_id=demo.OPEN_SHIFT.id,
        method=p.PaymentMethod.cash,
        amount=base.checks[0].totals.total,
        tip=0,
        created_at=when,
        created_by=demo.MARISOL,
        device_id=demo.DEVICE,
    )
    return compute_order(base.model_copy(update={"payments": [paid], "updated_at": when}))


def test_two_tablets_moving_a_sent_dish_end_on_the_later_seat_in_either_order() -> None:
    for first, then in ((0, 1), (1, 0)):
        now = dt.datetime.now(dt.UTC)
        base = _table(now)
        assert _push(demo.DEVICE, base)[0].flags == []
        back = _moved(base, now - dt.timedelta(seconds=5))
        beer = back.lines[2]
        three = beer.model_copy(
            update={
                "seat": 3,
                "check_id": base.checks[0].id,
                "changed_at": beer.changed_at.model_copy(
                    update={"seat": now - dt.timedelta(seconds=2), "check": None}
                ),
            }
        )
        later = compute_order(base.model_copy(update={"lines": [*base.lines[:2], three]}))
        copies = (back, later)
        devices = (demo.DEVICE, demo.DEVICE_2)
        for n in (first, then):
            assert _push(devices[n], copies[n])[0].flags == []
        kept = _pulled(base.id)
        assert kept.lines[2].seat == 3
        assert kept.lines[2].sent_at == base.lines[2].sent_at  # no new kitchen ticket
        assert kept.totals.total == base.totals.total


def test_a_late_move_across_a_cobro_is_stored_flagged_and_never_applied() -> None:
    for first, then in ((0, 1), (1, 0)):
        now = dt.datetime.now(dt.UTC)
        base = _table(now)
        assert _push(demo.DEVICE, base)[0].flags == []
        charged = _charged(base, now - dt.timedelta(seconds=6))
        moved = _moved(base, now - dt.timedelta(seconds=3))  # never saw the cobro
        copies = (charged, moved)
        devices = (demo.DEVICE, demo.DEVICE_2)
        answers = [_push(devices[n], copies[n])[0] for n in (first, then)]
        assert p.SyncFlag.totals_mismatch in answers[-1].flags, (first, then)
        kept = _pulled(base.id)
        beer = kept.lines[2]
        assert (beer.seat, beer.check_id) == (1, base.checks[0].id)
        assert kept.checks[0].totals.due == 0
        assert p.SyncFlag.totals_mismatch in kept.flags
