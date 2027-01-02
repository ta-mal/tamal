"""TM-2298 (proposed, recommended default (blind loop r160)): the corte's tip block adds up.

Under "Propinas" the corte says where every tip of its money is now:

- `tips_kept_by_waiters`: the cash tips waiters took at the table and kept (#1576, the hand-ins'
  `tips`), printed "Propina en efectivo (se la quedó el mesero)";
- `tips_paid_to_waiters` ("Pagadas a meseros") and `tips_owed_to_waiters` ("Por pagar a meseros")
  as before (#1632);
- `tips_owed_by_waiter`: the owed tips by waiter (who held the table when it was paid), so the
  close can name who is owed what.

With every tip a waiter's and paid out in this drawer, Propinas = kept + Pagadas + Por pagar. The
paper prints what is left ("Otras") when they do not: a counter sale's cash tip that stays in the
drawer, or a payout of another shift's tips.

Round 160: Ana collects Mesa A by card with a $25.50 tip and Mesa B in cash at the table with a
$17.00 tip: $42.50 = $17.00 + $0.00 + $25.50. Pedro (WAITER) is the waiter in these documents;
Ana (id 15) gets a table by a hand-over.
"""

from uuid import UUID

from pos_documents import CASHIER, MANAGER, WAITER, edit, reversal, shift
from shift_vectors_drawer_tips import ANA, S1, _closed, _handed_to_ana, _pay, _payout

from tamal_contracts import pos as p
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.tip_payout import tips_owed_by_waiter, tips_owed_of

OPEN, OTHER = shift(1), shift(2, device_id=UUID(int=21))


def _corte(orders: list[p.Order], moves: list[p.CashMovement], *, collects: bool = True
           ) -> p.ShiftReport:  # fmt: skip
    return shift_report(
        OPEN, orders, moves, location_name="Centro", names={ANA: "Ana", WAITER: "Pedro"},
        shifts=[OPEN, OTHER], waiters_collect=collects,
    )  # fmt: skip


def _adds_up(report: p.ShiftReport) -> bool:
    paid, owed = report.tips_paid_to_waiters, report.tips_owed_to_waiters
    return report.tips == report.tips_kept_by_waiters + paid + owed


def _r160() -> list[p.Order]:
    card = _closed(1, _pay(1, 17000, 2550, method="card", by=WAITER, t=20))  # Mesa A, 15 %
    cash = _closed(2, _pay(2, 17000, 1700, by=WAITER, table=True, t=22))  # Mesa B, 10 %, kept
    return [card, cash]


def test_the_r160_corte_adds_up_and_names_who_is_owed() -> None:
    report = _corte(_r160(), [])
    assert report.tips == 4250
    assert report.tips_kept_by_waiters == 1700
    assert (report.tips_paid_to_waiters, report.tips_owed_to_waiters) == (0, 2550)
    assert _adds_up(report)
    assert report.tips_owed_by_waiter == [p.WaiterTipsOwed(staff_id=WAITER, amount=2550)]
    assert report.tips_owed_by_waiter_omitted == 0
    # the close names her: her id is in the report's names
    assert report.staff_names[WAITER] == "Pedro"


def test_once_paid_the_block_still_adds_up() -> None:
    orders = _r160()
    payout = _payout(1, WAITER, 2550, [orders[0].payments[0].id])
    report = _corte(orders, [payout])
    assert (report.tips_paid_to_waiters, report.tips_owed_to_waiters) == (2550, 0)
    assert report.tips_owed_by_waiter == []
    assert _adds_up(report)


def test_several_waiters_with_odd_centavos() -> None:
    """Pedro: a card tip of 36.83 (paid) and 10.01 cash kept; Ana (a table handed to her before it
    was paid): a card tip of 15.17 and a transfer tip of 3.33, both owed, plus 0.99 cash kept."""
    pedro_card = _closed(1, _pay(1, 10000, 3683, method="card", by=WAITER, t=20))
    pedro_kept = _closed(2, _pay(2, 9999, 1001, by=WAITER, table=True, t=22))
    to_ana = _pay(3, 10101, 1517, method="card", by=ANA, t=40)
    ana_card = _closed(3, to_ana, _handed_to_ana(30))
    ana_spei = _pay(4, 3333, 333, method="transfer", by=ANA, t=42)
    ana_transfer = _closed(4, ana_spei, _handed_to_ana(30).model_copy(update={"id": UUID(int=77)}))
    ana_kept = _pay(5, 1001, 99, by=ANA, table=True, t=44)
    ana_cash = _closed(5, ana_kept, _handed_to_ana(30).model_copy(update={"id": UUID(int=78)}))
    orders = [pedro_card, pedro_kept, ana_card, ana_transfer, ana_cash]
    payout = _payout(1, WAITER, 3683, [pedro_card.payments[0].id])
    report = _corte(orders, [payout])
    assert report.tips == 3683 + 1001 + 1517 + 333 + 99
    assert report.tips_kept_by_waiters == 1001 + 99
    assert report.tips_paid_to_waiters == 3683
    assert report.tips_owed_to_waiters == 1517 + 333
    assert _adds_up(report)
    assert report.tips_owed_by_waiter == [p.WaiterTipsOwed(staff_id=ANA, amount=1850)]
    # the per-waiter sums are the total, in any order of the payments
    payments = [pay for o in reversed(orders) for pay in o.payments]
    by_waiter = tips_owed_by_waiter(payments, orders, [payout])
    assert by_waiter == {ANA: 1850}
    assert sum(by_waiter.values()) == tips_owed_of(payments, orders, [payout])


def test_two_waiters_owed_are_listed_the_biggest_first() -> None:
    pedro = _closed(1, _pay(1, 10000, 1001, method="card", by=WAITER, t=20))
    ana = _closed(2, _pay(2, 10000, 2551, method="card", by=ANA, t=40), _handed_to_ana(30))
    report = _corte([pedro, ana], [])
    assert report.tips_owed_by_waiter == [
        p.WaiterTipsOwed(staff_id=ANA, amount=2551),
        p.WaiterTipsOwed(staff_id=WAITER, amount=1001),
    ]
    assert report.staff_names[ANA] == "Ana"
    assert _adds_up(report)


def test_a_correction_of_a_payout_leaves_the_block_adding_up() -> None:
    """A correction of a tip payout counts nowhere (#1758): Pagadas stays the payout's amount and
    the tip stays paid, so the block still adds up."""
    orders = _r160()
    payout = _payout(1, WAITER, 2550, [orders[0].payments[0].id])
    fix = p.CashMovement(
        id=UUID(int=4001), shift_id=S1, kind=p.CashMovementKind.correction, amount=2550,
        reason_code="error_de_captura", corrects_id=payout.id, created_at=payout.created_at,
        created_by=MANAGER, device_id=payout.device_id,
    )  # fmt: skip
    report = _corte(orders, [payout, fix])
    assert (report.tips_paid_to_waiters, report.tips_owed_to_waiters) == (2550, 0)
    assert report.tips_kept_by_waiters == 1700
    assert _adds_up(report)


def test_where_waiters_do_not_collect_nothing_is_owed_and_nobody_is_named() -> None:
    report = _corte(_r160(), [], collects=False)
    assert report.tips_owed_to_waiters == 0
    assert report.tips_owed_by_waiter == []
    # the cash tip taken at the table is still in the waiter's hand
    assert report.tips_kept_by_waiters == 1700


def _adds_up_with_outside(report: p.ShiftReport) -> bool:
    paid, owed = report.tips_paid_to_waiters, report.tips_owed_to_waiters
    kept, outside = report.tips_kept_by_waiters, report.tips_paid_outside
    return report.tips == kept + paid + owed - outside


def test_a_payout_of_another_shift_is_taken_off_as_outside() -> None:
    """Skeptic review round 1: Recibir in the next shift pays the first shift's card tip. The
    second corte has no tips of its own; its payout is "Fuera de este corte", not "Otras"."""
    orders = _r160()
    payout = _payout(1, WAITER, 2550, [orders[0].payments[0].id], into=OTHER.id)
    later = shift_report(
        OTHER, orders, [payout], location_name="Centro", names={}, shifts=[OPEN, OTHER],
        waiters_collect=True,
    )  # fmt: skip
    assert (later.tips, later.tips_paid_to_waiters, later.tips_paid_outside) == (0, 2550, 2550)
    assert _adds_up_with_outside(later)
    # the first corte: the tip is no longer owed, and no payout of its own drawer paid it
    first = _corte(orders, [payout])
    assert (first.tips_paid_to_waiters, first.tips_owed_to_waiters) == (0, 0)
    assert first.tips_paid_outside == 0


def test_a_tip_paid_then_reversed_before_the_close_is_outside() -> None:
    """Skeptic review round 1: the card payment is reversed after its tip was paid out, before the
    close: its tip leaves `tips`, the payout stays in Pagadas, and the difference is outside."""
    orders = _r160()
    card = orders[0].payments[0]
    payout = _payout(1, WAITER, 2550, [card.id])
    gone = card.model_copy(update={"reversal": reversal(70)})
    reversed_doc = edit(orders[0], 70, payments=[gone])
    report = _corte([reversed_doc, orders[1]], [payout])
    assert (report.tips, report.tips_paid_to_waiters) == (1700, 2550)
    assert report.tips_paid_outside == 2550
    assert report.tips_paid_reversed == 2550
    assert _adds_up_with_outside(report)


def test_a_short_payout_puts_outside_no_more_than_it_paid() -> None:
    """Skeptic review round 3: a $5.00 payout of the $25.50 tip reversed before the close puts
    $5.00 outside, never the whole tip: Fuera de este corte is what the drawer paid."""
    orders = _r160()
    card = orders[0].payments[0]
    short = _payout(1, WAITER, 500, [card.id])
    gone = card.model_copy(update={"reversal": reversal(70)})
    report = _corte([edit(orders[0], 70, payments=[gone]), orders[1]], [short])
    assert (report.tips, report.tips_paid_to_waiters) == (1700, 500)
    assert (report.tips_paid_outside, report.tips_paid_unmatched) == (500, 0)
    assert _adds_up_with_both(report)


def _adds_up_with_both(report: p.ShiftReport) -> bool:
    off = report.tips_paid_outside + report.tips_paid_unmatched
    paid, owed, kept = (
        report.tips_paid_to_waiters,
        report.tips_owed_to_waiters,
        report.tips_kept_by_waiters,
    )
    return report.tips == kept + paid + owed - off


def test_a_payout_that_pays_no_tip_is_unmatched_not_outside() -> None:
    """Skeptic review round 2: a payout to the wrong waiter, a second payout of a paid tip, one
    held as not a cashier's and what a payout paid past its tips pay no tip at all: "Pagadas sin
    propina", never "Fuera de este corte"."""
    orders = _r160()
    card = orders[0].payments[0].id
    honest = _payout(1, WAITER, 2550, [card])
    wrong = _payout(2, ANA, 1000, [card], t=61)  # Ana never held Mesa A
    twice = _payout(3, WAITER, 2550, [card], t=62)  # the tip was already paid
    held = _payout(4, WAITER, 700, [card], t=63).model_copy(
        update={"flags": [p.SyncFlag.permission_missing]}
    )
    report = _corte(orders, [honest, wrong, twice, held])
    assert report.tips_paid_to_waiters == 2550 + 1000 + 2550 + 700
    assert (report.tips_paid_outside, report.tips_paid_unmatched) == (0, 1000 + 2550 + 700)
    assert _adds_up_with_both(report)
    long = _payout(1, WAITER, 3001, [card])  # 4.51 past the tip it pays
    over = _corte(orders, [long])
    assert (over.tips_paid_outside, over.tips_paid_unmatched) == (0, 451)
    assert _adds_up_with_both(over)


def test_a_payout_naming_a_payment_not_held_is_outside() -> None:
    """A Recibir in the next shift pays the first shift's tip; the corte of the second shift is
    worked out without the first shift's order: what it paid is outside, unpriced."""
    orders = _r160()
    payout = _payout(1, WAITER, 2550, [orders[0].payments[0].id], into=OTHER.id)
    later = shift_report(
        OTHER, [], [payout], location_name="Centro", names={}, shifts=[OPEN, OTHER],
        waiters_collect=True,
    )  # fmt: skip
    assert (later.tips_paid_outside, later.tips_paid_unmatched) == (2550, 0)
    assert _adds_up_with_both(later)


def test_a_counter_sale_tip_stays_in_the_drawer_outside_the_three_lines() -> None:
    counter = _closed(3, _pay(3, 9000, 901, by=CASHIER, t=28), table=None)
    report = _corte([*_r160(), counter], [])
    assert report.tips == 4250 + 901
    # the paper prints the rest ("Otras"): kept + paid + owed is 901 short
    paid, owed = report.tips_paid_to_waiters, report.tips_owed_to_waiters
    assert report.tips - (report.tips_kept_by_waiters + paid + owed) == 901
