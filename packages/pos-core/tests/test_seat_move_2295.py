"""#2295 (proposed, recommended default, waiter loop r159): a dish moves to another seat.

A line's seat is a fact that can change, with its own clock (`changed_at.seat`): the later move
wins, so any number of tablets in any order of arrival end the same. It charges nothing by itself;
in a split by dish or by seat the move may carry the dish's check with it.

The server never refuses a sale that happened. A tablet refuses a move across a standing cobro; a
move a tablet made without seeing one is applied like any fact, so every order of arrival ends
the same (skeptic round 4: undoing it by comparing two versions made the end depend on the
order), and the order is flagged `totals_mismatch` for a person.
"""

import datetime as dt
from dataclasses import replace
from itertools import permutations
from typing import Any

from pos_documents import CTX, at, check, line, order, payment, priced, uid

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

BEER = uid(2, 3)


def _merge(stored: p.Order | None, pushed: p.Order) -> tuple[p.Order, list[p.SyncFlag]]:
    merged = merge_order(stored, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document, list(merged.result.flags)


def _end(docs: tuple[p.Order, ...]) -> tuple[p.Order, list[p.SyncFlag]]:
    stored: p.Order | None = None
    flags: list[p.SyncFlag] = []
    for doc in docs:
        stored, flags = _merge(stored, doc)
    assert stored is not None
    return stored, flags


def _dump(document: p.Order) -> dict[str, Any]:
    return document.model_dump(mode="json", exclude={"updated_at"})


def _seated(n: int, seat: int | None, *, check_n: int = 1) -> p.OrderLine:
    return line(n, t=n, check_n=check_n).model_copy(update={"seat": seat, "sent_at": at(10)})


def _moved(
    document: p.Order, seat: int, t: float, *, check_n: int | None = None, line_id: Any = BEER
) -> p.Order:
    """A tablet moves the dish to `seat` at second `t` (and to check `check_n`, when given): the
    seat's clock, and the check's with it, are the tablet's own at `t`."""

    def move(one: p.OrderLine) -> p.OrderLine:
        if one.id != line_id:
            return one
        update: dict[str, Any] = {"seat": seat}
        clocks: dict[str, Any] = {"seat": at(t)}
        if check_n is not None:
            update |= {"check_id": uid(1, check_n), "share_check_ids": []}
            clocks["check"] = at(t)
        return one.model_copy(
            update={**update, "changed_at": one.changed_at.model_copy(update=clocks)}
        )

    lines = [move(x) for x in document.lines]
    return priced(document.model_copy(update={"lines": lines, "updated_at": at(t)}))


def _paid(document: p.Order, n: int, amount: int, *, check_n: int, t: float) -> p.Order:
    pay = payment(n, amount, check_n=check_n, t=t)
    return priced(document.model_copy(update={"payments": [*document.payments, pay]}))


def _table() -> p.Order:
    """Two gringas on seats 1 and 2 and a beer rung on seat 1 that is seat 2's; all sent."""
    return order([_seated(1, 1), _seated(2, 2), _seated(3, 1)], guests=2)


def _split_by_seat() -> p.Order:
    """The same table split "Por asiento": check 1 holds seat 1's dishes, check 2 seat 2's."""
    lines = [_seated(1, 1, check_n=1), _seated(2, 2, check_n=2), _seated(3, 1, check_n=1)]
    checks = [check(1), check(2)]
    return order(lines, checks=checks, guests=2, split_mode=p.SplitMode.by_seat)


def _beer(document: p.Order) -> p.OrderLine:
    return next(x for x in document.lines if x.id == BEER)


def test_two_tablets_moving_the_same_dish_end_the_same_in_both_orders() -> None:
    base = _table()
    to_two = _moved(base, 2, 20)
    to_three = _moved(base, 3, 30)
    for docs in permutations([base, to_two, to_three]):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).changed_at.seat) == (3, at(30))
        assert flags == []
    # Only the two tablets' copies, in each order of arrival.
    one, _ = _end((to_two, to_three))
    two, _ = _end((to_three, to_two))
    assert _dump(one) == _dump(two)


def test_equal_clocks_end_the_same_in_both_orders() -> None:
    base = _table()
    a, b = _moved(base, 2, 20), _moved(base, 3, 20)
    one, _ = _end((a, b))
    two, _ = _end((b, a))
    assert _dump(one) == _dump(two)


def test_a_move_survives_a_push_from_a_tablet_that_never_saw_it() -> None:
    base = _table()
    stored, _ = _end((base, _moved(base, 2, 20)))
    # The other tablet still has the beer on seat 1 with no clock: older than any move.
    after, flags = _merge(stored, base)
    assert (_beer(after).seat, _beer(after).changed_at.seat) == (2, at(20))
    assert flags == []


def test_a_move_changes_no_money_and_no_kitchen_fact() -> None:
    base = _table()
    merged, _ = _end((base, _moved(base, 2, 20)))
    before, after = _beer(base), _beer(merged)
    assert after.amounts == before.amounts
    assert (after.sent_at, after.round_id, after.void) == (before.sent_at, before.round_id, None)
    assert merged.totals == base.totals


def test_in_a_split_by_seat_the_move_takes_the_dish_to_its_new_seats_check() -> None:
    base = _split_by_seat()
    moved = _moved(base, 2, 20, check_n=2)
    for docs in permutations([base, moved]):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        assert flags == []
    due = {c.seq: c.totals.total for c in _end((base, moved))[0].checks}
    assert due[1] < due[2]


def test_a_move_after_a_cobro_on_the_dishs_check_is_applied_and_flagged_in_every_order() -> None:
    base = _split_by_seat()
    # Tablet A charges check 1 (seat 1: a gringa and the beer) at second 50.
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    # Tablet B, offline, never saw it: it moves the beer to seat 2 (check 2) at second 60.
    moved = _moved(base, 2, 60, check_n=2)
    ends = []
    for docs in ((paid, moved), (moved, paid), (base, paid, moved), (base, moved, paid)):
        merged, _ = _end(docs)
        beer = _beer(merged)
        assert (beer.seat, beer.check_id) == (2, uid(1, 2))
        assert p.SyncFlag.totals_mismatch in merged.flags
        ends.append(_dump(merged))
    assert all(end == ends[0] for end in ends)


def test_a_move_onto_a_check_already_charged_is_applied_and_flagged_in_both_orders() -> None:
    base = _split_by_seat()
    # Tablet A charges check 2 (seat 2: one gringa); B moves the beer onto it after.
    paid = _paid(base, 1, base.checks[1].totals.total, check_n=2, t=50)
    moved = _moved(base, 2, 60, check_n=2)
    ends = []
    for docs in ((paid, moved), (moved, paid)):
        merged, _ = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        second = next(c for c in merged.checks if c.seq == 2)
        assert second.totals.due > 0  # it owes the beer: a person sees the flag
        assert p.SyncFlag.totals_mismatch in merged.flags
        ends.append(_dump(merged))
    assert ends[0] == ends[1]


def test_a_flagged_late_move_stays_flagged_when_it_is_pushed_again() -> None:
    base = _split_by_seat()
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    moved = _moved(base, 2, 60, check_n=2)
    stored, _ = _end((paid, moved))
    again = merge_order(stored, moved, CTX)
    assert again.result.outcome is PushOutcome.unchanged
    assert p.SyncFlag.totals_mismatch in again.result.flags


def test_a_cobro_taken_after_the_move_was_seen_keeps_the_move() -> None:
    base = _split_by_seat()
    moved = _moved(base, 2, 40, check_n=2)
    # Tablet A pulled the move, then charged check 2 with the beer on it.
    paid = _paid(moved, 1, moved.checks[1].totals.total, check_n=2, t=50)
    for docs in permutations([base, moved, paid]):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        assert p.SyncFlag.totals_mismatch not in flags


def _reversed(paid: p.Order, t: float) -> p.Order:
    """The paying tablet reverses its cobro at second `t` (the reversal travels on its own)."""
    reversal = p.PaymentReversal(
        at=at(t), by=paid.payments[0].created_by, reason_code="wrong_method"
    )
    first = paid.payments[0].model_copy(update={"reversal": reversal})
    return priced(paid.model_copy(update={"payments": [first, *paid.payments[1:]]}))


def test_a_late_move_across_a_cobro_reversed_later_ends_the_same_in_every_order() -> None:
    """Skeptic round 1: the reversal reaching the server before or after the move changes
    nothing: the later move stands and the race is flagged."""
    base = _split_by_seat()
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    moved = _moved(base, 2, 60, check_n=2)
    undone = _reversed(paid, 70)
    ends = []
    for docs in permutations([paid, moved, undone]):
        merged, _ = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        assert p.SyncFlag.totals_mismatch in merged.flags
        ends.append(_dump(merged))
        # The moving tablet pushes its old copy again: nothing flips.
        again, _ = _merge(merged, moved)
        assert _dump(again) == _dump(merged)
    assert all(end == ends[0] for end in ends)


def test_a_move_made_after_the_reversal_was_seen_stands() -> None:
    base = _split_by_seat()
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    undone = _reversed(paid, 55)
    # The tablet pulled the reversed cobro, then moved the beer (the check owes again).
    moved = _moved(undone, 2, 60, check_n=2)
    for docs in permutations([paid, undone, moved]):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        assert p.SyncFlag.totals_mismatch not in flags


def test_a_late_move_sent_with_an_old_seat_clock_and_a_later_check_clock_is_flagged() -> None:
    """Security round 1: a version that never saw the cobro moves the dish off the paid check
    with an old seat clock but a later check clock. Each fact takes its later clock, the same in
    both orders, and the order is flagged."""
    base = _moved(_split_by_seat(), 1, 5)  # the beer was put on seat 1 at second 5
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    moved = _moved(base, 2, 60, check_n=2)
    beer = _beer(moved)
    old_seat_clock = beer.model_copy(
        update={"changed_at": beer.changed_at.model_copy(update={"seat": at(3)})}
    )
    moved = priced(
        moved.model_copy(
            update={"lines": [old_seat_clock if x.id == BEER else x for x in moved.lines]}
        )
    )
    ends = []
    for docs in ((paid, moved), (moved, paid)):
        merged, _ = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (1, uid(1, 2))
        assert p.SyncFlag.totals_mismatch in merged.flags
        ends.append(_dump(merged))
    assert ends[0] == ends[1]


def _clocked(document: p.Order, **clocks: Any) -> p.Order:
    """`document` with the beer's clocks set as given (a crafted push may send any mix)."""
    beer = _beer(document)
    update = {"changed_at": beer.changed_at.model_copy(update=clocks)}
    lines = [beer.model_copy(update=update) if x.id == BEER else x for x in document.lines]
    return priced(document.model_copy(update={"lines": lines}))


def test_a_late_move_with_a_mix_of_clocks_is_flagged_whichever_fact_it_wins() -> None:
    """Security round 2: the split stamped every check clock at :15 and check 1 took a part
    cobro at :40. A push that never saw it sends the beer with no seat (spread over both checks)
    with its seat clock at :12 and its check clock at :5: the seat fact alone takes it. The same
    end in both orders, flagged."""
    split = _split_by_seat()
    stamped = priced(
        split.model_copy(
            update={
                "lines": [
                    x.model_copy(update={"changed_at": p.LineChangedAt(check=at(15))})
                    for x in split.lines
                ]
            }
        )
    )
    paid = _paid(stamped, 1, 1000, check_n=1, t=40)
    crafted = _clocked(stamped.model_copy(), seat=at(12), check=at(5))
    crafted = priced(
        crafted.model_copy(
            update={
                "lines": [
                    x.model_copy(update={"seat": None}) if x.id == BEER else x
                    for x in crafted.lines
                ]
            }
        )
    )
    ends = []
    for docs in ((paid, crafted), (crafted, paid)):
        merged, _ = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (None, uid(1, 1))
        assert p.SyncFlag.totals_mismatch in merged.flags
        ends.append(_dump(merged))
    assert ends[0] == ends[1]


def test_a_dish_seated_onto_a_charged_check_by_the_tablet_that_charged_it_is_flagged() -> None:
    """Security round 1: a tablet holding the cobro breaks its own rule and moves the beer onto
    the charged check 2 of a split by seat. Both versions hold the payment, so the later move
    stands, and the check that owes again is flagged for a person (`sync_conflict`). A move
    within the clock skew of the cobro is not (skeptic round 2: a tablet whose clock runs fast
    may have moved it first)."""
    base = _split_by_seat()
    paid = _paid(base, 1, base.checks[1].totals.total, check_n=2, t=50)
    moved = _moved(paid, 2, 50 + 6 * 60, check_n=2)
    for docs in ((paid, moved), (moved, paid)):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2))
        assert p.SyncFlag.sync_conflict in flags
    close = _moved(paid, 2, 50 + 60, check_n=2)
    _, flags = _end((paid, close))
    assert p.SyncFlag.sync_conflict not in flags


def test_in_a_split_by_dish_a_late_seat_label_that_keeps_its_check_stands() -> None:
    """Skeptic round 3: in a split by dish a seat alone bills nothing, so a late move that leaves
    the dish on its charged check (the new seat has no check of its own) stands, unflagged."""
    lines = [_seated(1, 1, check_n=1), _seated(2, 2, check_n=2), _seated(3, 1, check_n=1)]
    base = order(lines, checks=[check(1), check(2)], guests=2, split_mode=p.SplitMode.by_item)
    paid = _paid(base, 1, base.checks[0].totals.total, check_n=1, t=50)
    moved = _moved(base, 3, 60)
    for docs in ((paid, moved), (moved, paid)):
        merged, flags = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (3, uid(1, 1))
        assert p.SyncFlag.totals_mismatch not in flags


def test_a_move_between_unpaid_checks_while_another_was_charged_is_not_flagged() -> None:
    """Skeptic round 5: a cobro on a check the dish is on in neither version is one the tablet
    would have let the move cross, so the move stands unflagged, the same in both orders."""
    base = _three_seats(p.SplitMode.by_seat)
    paid = _paid(base, 1, 2500, check_n=2, t=40)  # seat 2's check, not the beer's
    blind = _moved(base, 3, 60, check_n=3)
    ends = []
    for docs in ((paid, blind), (blind, paid)):
        merged, _ = _end(docs)
        assert (_beer(merged).seat, _beer(merged).check_id) == (3, uid(1, 3))
        assert p.SyncFlag.totals_mismatch not in merged.flags
        ends.append(_dump(merged))
    assert ends[0] == ends[1]


def test_a_future_move_that_cannot_be_placed_keeps_the_seat_with_its_check() -> None:
    """Skeptic round 5 (TM-2153): the split stamped the beer's check clock, not its seat's. A
    tablet whose clock ran days ahead, put right since, moves it to seat 2 (check 2). The check's
    stored value stands, so its seat does too: never seat 2 billed to check 1."""
    split = _split_by_seat()
    stored = priced(
        split.model_copy(
            update={
                "lines": [
                    x.model_copy(update={"changed_at": p.LineChangedAt(check=at(15))})
                    for x in split.lines
                ]
            }
        )
    )
    far = _clocked(_moved(stored, 2, 20, check_n=2), seat=at(20) + dt.timedelta(days=3))
    far = _clocked(far, check=at(20) + dt.timedelta(days=3))
    held, _ = _merge(None, stored)
    merged = merge_order(held, far, replace(CTX, received_at=at(30)))
    assert merged.document is not None
    beer = _beer(merged.document)
    assert (beer.seat, beer.check_id) == (1, uid(1, 1))
    assert beer.changed_at.seat is None and beer.changed_at.check == at(15)


def test_versions_each_holding_a_payment_the_others_lack_end_the_same_in_every_order() -> None:
    base = _three_seats(p.SplitMode.by_seat)
    one = _paid(base, 1, 2500, check_n=2, t=40)
    two = _moved(_paid(base, 2, 1000, check_n=3, t=45), 3, 60, check_n=3)
    blind = _moved(base, 2, 70, check_n=2)
    ends = [_dump(_end(docs)[0]) for docs in permutations([one, two, blind])]
    assert all(end == ends[0] for end in ends)


def test_four_versions_across_two_cobros_end_the_same_in_every_order() -> None:
    """Skeptic round 4: P1 charges check 2; M2 saw it and moves the beer to seat 3 (the tablet
    allows it: neither check 1 nor 3 was charged); P2, offline, charges the beer's check 1; and a
    copy that saw nothing. The server's copy holds several devices' payments, so no rule that
    compares two versions may undo a move: every order of arrival ends the same document. Only
    the sticky flags may differ (what the server saw, as for `sold_out_sent`); the money never."""
    for split_mode in (p.SplitMode.by_seat, p.SplitMode.by_item):
        base = _three_seats(split_mode)
        p1 = _paid(base, 1, 2500, check_n=2, t=40)
        m2 = _moved(p1, 3, 50, check_n=3)
        p2 = _paid(base, 2, 1000, check_n=1, t=55)
        ends = []
        for docs in permutations([p1, m2, p2, base]):
            merged, _ = _end(docs)
            assert (_beer(merged).seat, _beer(merged).check_id) == (3, uid(1, 3)), split_mode
            ends.append({k: v for k, v in _dump(merged).items() if k != "flags"})
        assert all(end == ends[0] for end in ends), split_mode


def _three_seats(split_mode: p.SplitMode) -> p.Order:
    """Gringas on seats 1, 2 and 3, each on its own check, and the beer on seat 1 (check 1)."""
    lines = [
        _seated(1, 1, check_n=1),
        _seated(2, 2, check_n=2),
        _seated(3, 1, check_n=1),
        _seated(4, 3, check_n=3),
    ]
    checks = [check(1), check(2), check(3)]
    return order(lines, checks=checks, guests=3, split_mode=split_mode)


def test_three_versions_across_a_reversed_cobro_end_the_same_in_every_order() -> None:
    """Skeptic round 3: A charges check 1 (:40); D is A's copy once the cobro was reversed (:60)
    with the beer moved to seat 3 (:70); B, offline, never saw the cobro and moves it to seat 2
    (:80). Only the versions decide, never what the server held in between: B's later move
    stands in every order of arrival (only the sticky flags may differ)."""
    for split_mode in (p.SplitMode.by_seat, p.SplitMode.by_item):
        base = _three_seats(split_mode)
        paid = _paid(base, 1, 2500, check_n=1, t=40)
        moved_after = _moved(_reversed(paid, 60), 3, 70, check_n=3)
        blind = _moved(base, 2, 80, check_n=2)
        ends = []
        for docs in permutations([paid, moved_after, blind]):
            merged, _ = _end(docs)
            assert (_beer(merged).seat, _beer(merged).check_id) == (2, uid(1, 2)), split_mode
            ends.append({k: v for k, v in _dump(merged).items() if k != "flags"})
        assert all(end == ends[0] for end in ends), split_mode


def test_at_equal_clocks_a_dishs_seat_and_check_come_from_one_version() -> None:
    """Security round 4: two versions move the beer at the same instant, one to seat 2 (check 2)
    and one (crafted) to seat 3 on check 1. Seat and check are settled by one key, so the dish
    never sits on one seat billed to the other version's check, in either order."""
    base = _three_seats(p.SplitMode.by_seat)
    two = _moved(base, 2, 60, check_n=2)
    three = _moved(base, 3, 60, check_n=1)
    ends = []
    for docs in ((two, three), (three, two)):
        merged, _ = _end(docs)
        beer = _beer(merged)
        assert (beer.seat, beer.check_id) in {(2, uid(1, 2)), (3, uid(1, 1))}
        ends.append(_dump(merged))
    assert ends[0] == ends[1]


def test_with_no_split_the_seat_is_a_label_and_a_late_move_stands() -> None:
    base = _table()
    paid = _paid(base, 1, 1000, check_n=1, t=50)  # a part of the one check ("Cobrar parte")
    moved = _moved(base, 2, 60)
    for docs in ((paid, moved), (moved, paid)):
        merged, flags = _end(docs)
        assert _beer(merged).seat == 2
        assert flags == []


def test_a_clock_past_the_servers_never_beats_the_one_it_holds() -> None:
    base = _table()
    stored, _ = _end((base, _moved(base, 2, 20)))
    far = _moved(base, 3, 20).model_copy()
    beer = _beer(far)
    late = beer.model_copy(
        update={
            "changed_at": beer.changed_at.model_copy(update={"seat": at(20) + dt.timedelta(days=3)})
        }
    )
    far = far.model_copy(update={"lines": [late if x.id == BEER else x for x in far.lines]})
    ctx = replace(CTX, received_at=at(30))
    merged = merge_order(stored, far, ctx)
    assert merged.document is not None
    assert _beer(merged.document).seat == 2
