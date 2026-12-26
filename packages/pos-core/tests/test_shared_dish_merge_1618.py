"""#1618 (proposed, recommended default): a dish shared by checks merges like the check of a line.

`share_check_ids` is part of the line's `check` fact: it moves with `check_id` under the clock
`changed_at.check`, so devices that share, unshare or move a dish end the same in any order of
arrival; a check a share points at stays in the order; and a payment already taken keeps its
check: a share changed after it that leaves the paid check owing less is stored and held."""

from itertools import permutations

from pos_documents import CTX, at, check, edit, line, order, payment, uid, void, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.paid_carries import on_paid_checks

L1, L2, L3 = uid(2, 1), uid(2, 2), uid(2, 3)
C1, C2, C3 = uid(1, 1), uid(1, 2), uid(1, 3)
BY_ITEM = p.SplitMode.by_item


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def any_order(base: p.Order, *devices: p.Order) -> p.Order:
    results = [server(base, *arrival) for arrival in permutations(devices)]
    assert all(result == results[0] for result in results)
    assert p.Order.model_validate(results[0].model_dump(mode="json")) == results[0]
    return results[0]


def _base(*, shared: bool = False, checks: int = 2) -> p.Order:
    botana = line(3, 9001)
    if shared:
        botana = botana.model_copy(update={"share_check_ids": [C1, C2]})
    return order(
        [line(1, 10000), line(2, 20000, check_n=2), botana],
        checks=[check(n) for n in range(1, checks + 1)],
        split_mode=BY_ITEM,
    )


def _totals(document: p.Order) -> list[int]:
    return [c.totals.total for c in sorted(document.checks, key=lambda c: c.seq)]


def test_sharing_and_moving_a_dish_on_two_devices_the_later_clock_wins_in_any_order() -> None:
    base = _base()
    shares = edit(base, 20, lines=with_line(base, L3, t=20, share_check_ids=[C1, C2]))
    moves = edit(base, 10, lines=with_line(base, L3, t=10, check_id=C2))
    result = any_order(base, shares, moves)
    botana = next(x for x in result.lines if x.id == L3)
    assert (botana.check_id, botana.share_check_ids) == (C1, [C1, C2])
    assert botana.changed_at.check == at(20)
    assert _totals(result) == [14501, 24500]
    assert result.flags == []


def test_moving_a_shared_dish_later_ends_its_share_in_any_order() -> None:
    base = _base(shared=True)
    moves = edit(base, 20, lines=with_line(base, L3, t=20, check_id=C2, share_check_ids=[]))
    three = _base(shared=True, checks=3)
    three_ways = edit(
        three, 10, lines=with_line(three, L3, t=10, share_check_ids=[C1, C2, C3])
    ).model_copy(update={"changed_at": three.changed_at.model_copy(update={"split": at(10)})})
    result = any_order(base, moves, three_ways)
    botana = next(x for x in result.lines if x.id == L3)
    assert (botana.check_id, botana.share_check_ids) == (C2, [])
    assert _totals(result)[:2] == [10000, 29001]


def test_a_check_a_share_points_at_stays_when_another_device_ends_the_split() -> None:
    base = _base()
    shares = edit(base, 20, lines=with_line(base, L3, t=20, share_check_ids=[C1, C2]))
    single = edit(
        base,
        10,
        split_mode=p.SplitMode.none,
        checks=[check(1)],
        lines=with_line(base, L2, t=10, check_id=C1),
    )
    result = any_order(base, shares, single)
    two = next(c for c in result.checks if c.id == C2)
    assert two.in_split is False and two.totals.total == 4500
    assert SyncFlag.sync_conflict in result.flags  # a person settles the dish on a dropped check


def test_a_share_changed_after_a_check_was_paid_is_stored_and_held_in_any_order() -> None:
    base = _base(shared=True)
    assert _totals(base) == [14501, 24500]
    pays = edit(base, 10, payments=[payment(1, 14501, check_n=1, t=10)])
    unshares = edit(base, 20, lines=with_line(base, L3, t=20, check_id=C2, share_check_ids=[]))
    result = any_order(base, pays, unshares)
    one = next(c for c in result.checks if c.id == C1)
    # The payment keeps its check; the check now owes less than it was paid: a person looks.
    assert (one.totals.paid, one.totals.total, one.totals.due) == (14501, 10000, -4501)
    assert SyncFlag.sync_conflict in result.flags
    assert [x.id for x in result.payments] == [uid(6, 1)]


def test_a_carried_take_off_on_a_shared_dish_reads_the_payments_of_every_check_sharing_it() -> None:
    def taken_off(shares: list[object], paid_on: int) -> set[object]:
        botana = line(3, 9001, check_n=2).model_copy(
            update={"share_check_ids": shares, "void": void(30)}
        )
        document = order(
            [line(1, 10000), line(2, 20000, check_n=2), line(4, 500, check_n=3), botana],
            checks=[check(1), check(2), check(3)],
            split_mode=BY_ITEM,
            payments=[payment(1, 100, check_n=paid_on, t=20)],
        )
        return set(on_paid_checks(document, None))

    assert taken_off([C2, C3], paid_on=3) == {L3}  # check 3 shares it and took a payment
    assert taken_off([C2, C3], paid_on=1) == set()  # check 1 has no part of it
    assert taken_off([], paid_on=3) == set()  # not shared: only its own check 2 counts
