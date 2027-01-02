"""#2168 (proposed, recommended default): a take-out that still owes ("Falta cobrar $120.00") and
was handed out with "Entregar sin cobrar" stays in front of the manager: the server keeps flagging
it `sync_conflict` (what already flags a closed bill with something due, so "Ventas por revisar"
lists it) and the corte lists it among the closed bills that still owe (`owing_orders`, #1991).
Every number is worked out by hand in the comments."""

from pos_documents import shift, shift_close
from shift_vectors_open_orders import _closed, _mesa, _pay
from shift_vectors_owing import lucia_handed_out_owing, owing_flood, owing_orders, owing_shift
from shift_vectors_walkouts import walkouts

from tamal_contracts import pos as p
from tamal_pos_core.flags import needs_a_person
from tamal_pos_core.shift_report import shift_report


def _report(s: p.Shift, orders: list[p.Order]) -> p.ShiftReport:
    return shift_report(s, orders, [], location_name="Centro", names={}, shifts=[s])


def test_a_bag_handed_out_owing_is_still_flagged_for_the_manager() -> None:
    lucia = lucia_handed_out_owing()
    # $160.00 + $120.00 = $280.00 sold, $160.00 paid: $120.00 still due, and it went out
    assert (lucia.totals.total, lucia.totals.paid, lucia.totals.due) == (28000, 16000, 12000)
    assert any(e.kind is p.OrderEventKind.picked_up for e in lucia.events)
    assert needs_a_person(lucia)


def test_the_corte_lists_the_closed_bills_that_still_owe() -> None:
    report = _report(owing_shift(), owing_orders())
    # Lucía's bag owes $120.00; Mesa 1 paid in full and the $0.00 bag owe nothing
    assert (report.owing_orders_count, report.owing_orders_due) == (1, 12000)
    assert [
        (r.channel.value, r.name, r.total, r.paid, r.due, r.handed_out) for r in report.owing_orders
    ] == [("takeout", "Lucía", 28000, 16000, 12000, True)]
    # the sale counts as sold, and only what was paid is in the money
    assert report.net_sales == 28000 + 9000
    assert report.open_orders_count == 0


def test_a_bag_not_yet_handed_out_is_listed_too_and_says_so() -> None:
    bag = _mesa(3, [16000, 12000], [_pay(3, 16000, method="cash", t=30)])
    bag = _closed(bag.model_copy(update={"channel": p.OrderChannel.takeout}), 31, 3)
    # the late dish: the closing tablet charged $160.00 of $280.00
    report = _report(owing_shift(), [bag])
    assert [(r.due, r.handed_out) for r in report.owing_orders] == [(12000, False)]


def test_a_walkout_bill_is_not_listed_again_as_one_that_still_owes() -> None:
    """#1994: a bill closed with a standing walkout is listed under "Se fueron sin pagar" only;
    one whose walkout counts for nothing (unproven, an earlier cycle) still owes."""
    _, _, _, shifts, bills, _, _ = walkouts()[0]
    report = _report(shifts[0], bills)
    assert [r.folio for r in report.walkout_items] == ["F-0001", "F-0002", "F-0005"]
    # Mesas 3 and 4 owe $80.00 each; Mesas 1, 2 and 5 are walkouts, not bills still to charge
    assert [r.folio for r in report.owing_orders] == ["F-0003", "F-0004"]
    assert (report.owing_orders_count, report.owing_orders_due) == (2, 16000)


def test_the_list_keeps_the_biggest_dues_past_fifty() -> None:
    report = _report(shift(51, close=shift_close(300, counted=0)), owing_flood())
    # 52 bills owe $1.00 ... $52.00; the two smallest are left out of the list, never the count
    assert report.owing_orders_count == 52
    assert report.owing_orders_due == sum(100 * (n + 1) for n in range(52))
    assert len(report.owing_orders) == p.SHIFT_REPORT_LIST_MAX
    assert min(r.due for r in report.owing_orders) == 300
    # the biggest dues are kept, not the latest closed: bills 0 and 45 ($1.00, $2.00) are out
    assert {r.folio for r in report.owing_orders} & {"R-0100", "R-0145"} == set()
    assert [r.folio for r in report.owing_orders][:2] == ["R-0101", "R-0102"]
    # by close then id: the last two closed at the same instant, handed in higher id first
    assert [r.folio for r in report.owing_orders][-2:] == ["R-0150", "R-0151"]
    assert report.owing_orders[-1].closed_at == report.owing_orders[-2].closed_at
