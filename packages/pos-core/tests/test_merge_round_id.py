"""#1261 (contract v0.64.0): `round_id` is the id of the round (one "Enviar") a line went out in.
It is set with `sent_at` and travels with it: the earliest `sent_at` stands, and the round id of
that version with it. A device that never saw the send does not erase it."""

from itertools import permutations
from uuid import UUID

from pos_documents import CTX, at, edit, line, order, uid, with_line

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

L1 = uid(2, 1)
ROUND_A, ROUND_B = UUID(int=9_001), UUID(int=9_002)


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def same_in_any_order(*pushes: p.Order) -> p.OrderLine:
    results = [server(*arrival) for arrival in permutations(pushes)]
    assert all(result == results[0] for result in results)
    return next(x for x in results[0].lines if x.id == L1)


def test_the_round_of_the_earliest_send_stands_whatever_the_order_of_arrival() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, sent_at=at(10), round_id=ROUND_A))
    b = edit(base, 20, lines=with_line(base, L1, sent_at=at(20), round_id=ROUND_B))
    stale = edit(base, 30)  # never saw the send: it does not take the round off
    merged = same_in_any_order(a, b, stale)
    assert (merged.sent_at, merged.round_id) == (at(10), ROUND_A)


def test_two_sends_at_one_instant_pick_one_round_the_same_way_everywhere() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, sent_at=at(10), round_id=ROUND_B))
    b = edit(base, 11, lines=with_line(base, L1, sent_at=at(10), round_id=ROUND_A))
    assert same_in_any_order(a, b).round_id == ROUND_A


def test_a_line_sent_by_a_device_without_rounds_keeps_no_round() -> None:
    """An older device sent it first: the line has no round (the app groups it by time)."""
    base = order([line(1)])
    old = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    new = edit(base, 20, lines=with_line(base, L1, sent_at=at(20), round_id=ROUND_B))
    merged = same_in_any_order(old, new)
    assert (merged.sent_at, merged.round_id) == (at(10), None)


def test_a_round_is_not_set_on_a_line_nobody_sent() -> None:
    base = order([line(1)])
    other = edit(base, 10, note="Sin prisa")
    assert same_in_any_order(base, other).round_id is None


def test_a_round_id_with_no_send_is_dropped_whatever_the_order_of_arrival() -> None:
    base = order([line(1)])
    odd = edit(base, 10, lines=with_line(base, L1, round_id=ROUND_A))
    plain = edit(base, 20, note="Sin prisa")
    assert same_in_any_order(odd, plain).round_id is None


def test_the_same_instant_with_a_round_on_one_side_keeps_the_round() -> None:
    base = order([line(1)])
    a = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    b = edit(base, 11, lines=with_line(base, L1, sent_at=at(10), round_id=ROUND_B))
    assert same_in_any_order(a, b).round_id == ROUND_B
