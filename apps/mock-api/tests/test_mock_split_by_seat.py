"""#1289 (contract v0.71.0): a split by seat on the mock. A dish with no seat is shared by the
checks of the split; a guest paying one check sees that check's dishes and the shared ones."""

import datetime as dt
from uuid import uuid4

from qr_rig import ZERO, bill, line, new_token, push

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.qr_pay import GuestBill
from tamal_mock_api import demo


def _by_seat_order() -> tuple[p.Order, str]:
    now = dt.datetime.now(dt.UTC)
    one, two = uuid4(), uuid4()
    table = uuid4()
    seated = line("P001", "1", one, now).model_copy(update={"seat": 1})
    other = line("P001", "2", two, now).model_copy(update={"seat": 2})
    shared = line("P001", "3", one, now)  # no seat: shared by both checks
    order = compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="Q-0002",
            channel=p.OrderChannel.dine_in,
            table_id=table,
            table_label="QR",
            status=p.OrderStatus.open,
            split_mode=p.SplitMode.by_seat,
            opened_at=now,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now,
            checks=[
                p.Check(id=c, seq=n, status=p.CheckStatus.open, totals=ZERO)
                for n, c in enumerate((one, two), start=1)
            ],
            lines=[seated, other, shared],
            totals=ZERO,
        )
    )
    push(order)
    return order, new_token(table)


def test_the_shared_dishes_are_divided_between_the_checks_of_the_split() -> None:
    order, token = _by_seat_order()
    by_id = {x.id: x.amounts.net for x in order.lines}
    seat_one, seat_two, shared = (by_id[x.id] for x in order.lines)
    assert [c.totals.total for c in order.checks] == [
        seat_one + (shared + 1) // 2,
        seat_two + shared // 2,
    ]
    answer = bill(token)
    assert answer.status_code == 200, answer.text
    shown = GuestBill.model_validate(answer.json())
    # the dish with no seat belongs to no check on the guest's bill: it is every check's
    assert sorted(x.check_id is None for x in shown.lines) == [False, False, True]
    # the guest's whole-table bill: the checks add up to what the lines say
    assert sum(c.total for c in shown.checks) == sum(by_id.values())
