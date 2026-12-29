"""A discount removal on one tablet crossing a TM-2117 carry made on another.

Ana's dish has 20 % off with Marisol's PIN; the server holds it. Tablet A takes the discount off
at second 5 (with its `discount_removed` trail). Tablet B had not heard of that: at second 1 it
changed the dish's note, so its new version carries the discount (clock 0). The removal's clock
is the later one, so whatever arrives first the dish ends with no discount, and both orders of
arrival end the same.
"""

from pos_documents import MANAGER, WAITER, at, discount, event, line, order
from test_discount_carry_2117 import CHECKED, FIRST, GIVEN, OLD, changed, held_first, proven

from tamal_contracts import pos as p
from tamal_pos_core import merge_order
from tamal_pos_core.carry_follow import with_discounts_followed

REMOVED = GIVEN.model_copy(
    update={"discount": None, "changed_at": GIVEN.changed_at.model_copy(update={"discount": at(5)})}
)
TRAIL = event(1, "discount_removed", t=5).model_copy(
    update={"data": {"line_id": str(OLD.id), "kind": "percent", "percent": "20"}}
)
CARRIED = changed().model_copy(update={"discount": FIRST})


def _after(*pushes: p.Order) -> tuple[list[p.SyncFlag], p.Order]:
    stored = held_first()
    flags: list[p.SyncFlag] = []
    for pushed in pushes:
        merged = merge_order(stored, pushed, CHECKED)
        assert merged.document is not None
        stored = merged.document
        flags += merged.result.flags
    return sorted(set(flags)), stored


def _standing(document: p.Order) -> list[tuple[str, p.Discount | None, int]]:
    return [
        (str(x.id), x.discount, x.amounts.discount)
        for x in document.lines
        if x.superseded_by is None and x.void is None
    ]


A = order([REMOVED], events=[TRAIL])
B = order([GIVEN, CARRIED])


def test_a_removal_later_than_the_carry_wins_whoever_arrives_first() -> None:
    _, a_first = _after(A, B)
    _, b_first = _after(B, A)
    assert _standing(a_first) == [(str(CARRIED.id), None, 0)]
    assert _standing(b_first) == [(str(CARRIED.id), None, 0)]


def test_both_orders_of_arrival_end_with_the_same_flags() -> None:
    flags_a, _ = _after(A, B)
    flags_b, _ = _after(B, A)
    assert flags_a == flags_b == []


def test_a_stale_copy_pushed_again_changes_nothing_and_raises_nothing() -> None:
    # B pushes its old copy once more before it hears back: the server's later clock stands.
    flags, document = _after(B, A, B)
    assert flags == []
    assert _standing(document) == [(str(CARRIED.id), None, 0)]


def test_a_new_percent_with_the_managers_pin_on_the_old_version_reaches_the_new_one() -> None:
    thirty = proven(discount("30", t=5, by=WAITER, authorized_by=MANAGER), OLD.id, 5)
    raised = GIVEN.model_copy(
        update={
            "discount": thirty,
            "changed_at": GIVEN.changed_at.model_copy(update={"discount": at(5)}),
        }
    )
    a = order([raised])
    for pushes in ((a, B), (B, a)):
        flags, document = _after(*pushes)
        assert flags == []
        assert _standing(document) == [(str(CARRIED.id), thirty, 1950)]


def test_a_removal_then_a_new_percent_end_the_same_in_every_order_of_pushes() -> None:
    # Review round 1: once the new version followed the removal, it still follows the later 30 %.
    thirty = proven(discount("30", t=7, by=WAITER, authorized_by=MANAGER), OLD.id, 7)
    raised = REMOVED.model_copy(
        update={
            "discount": thirty,
            "changed_at": REMOVED.changed_at.model_copy(update={"discount": at(7)}),
        }
    )
    a1, a2 = A, order([raised], events=[TRAIL])
    for pushes in ((a1, a2, B), (a1, B, a2), (B, a1, a2), (B, a2, a1), (a2, B, a1)):
        flags, document = _after(*pushes)
        assert flags == [], pushes
        assert _standing(document) == [(str(CARRIED.id), thirty, 1950)], pushes


def test_a_crafted_chain_cannot_ride_on_a_version_whose_discount_lost() -> None:
    # Review round 1: the server holds the dish with its discount taken off at second 5. A
    # modified tablet pushes a version with an unproven courtesy and no clock (it follows the
    # removal and ends with none) and another on top of it with the same courtesy, clocked later.
    stored = merge_order(held_first(), A, CHECKED).document
    assert stored is not None
    free = discount("100", t=6, by=WAITER, authorized_by=MANAGER).model_copy(
        update={"authorization_proof": "A" * 43 + "="}
    )
    first = changed().model_copy(update={"discount": free})
    second = line(3, 6500, t=6).model_copy(
        update={
            "replaces_line_id": first.id,
            "note": "sin cebolla",
            "discount": free,
            "changed_at": first.changed_at.model_copy(update={"discount": at(6)}),
        }
    )
    merged = merge_order(stored, order([REMOVED, first, second], events=[TRAIL]), CHECKED)
    assert merged.document is not None
    assert p.SyncFlag.identity_unverified in merged.result.flags


def test_a_removal_reaches_the_end_of_a_chain_of_changes() -> None:
    seat = line(3, 6500, t=2).model_copy(
        update={"replaces_line_id": CARRIED.id, "note": "sin cebolla", "seat": 2, "discount": FIRST}
    )
    for pushes in ((A, order([GIVEN, CARRIED, seat])), (order([GIVEN, CARRIED, seat]), A)):
        flags, document = _after(*pushes)
        assert flags == []
        assert _standing(document) == [(str(seat.id), None, 0)]


def test_a_discount_given_after_the_removal_stands() -> None:
    # B took it off and gave it again on its version at second 9, later than A's removal.
    again = proven(discount("20", t=9, by=WAITER, authorized_by=MANAGER), CARRIED.id, 9)
    regiven = CARRIED.model_copy(
        update={
            "discount": again,
            "changed_at": CARRIED.changed_at.model_copy(update={"discount": at(9)}),
        }
    )
    b = order([GIVEN, regiven])
    for pushes in ((A, b), (b, A)):
        flags, document = _after(*pushes)
        assert flags == []
        assert _standing(document) == [(str(CARRIED.id), again, 1300)]


def test_a_loop_of_versions_follows_nothing_and_settles() -> None:
    x, y = line(2, 6500, t=1), line(3, 6500, t=1)
    x = x.model_copy(update={"replaces_line_id": y.id})
    y = y.model_copy(update={"replaces_line_id": x.id})
    assert with_discounts_followed([x, y]) == [x, y]


def test_joining_the_result_with_itself_changes_nothing() -> None:
    _, document = _after(B, A)
    again = merge_order(document, document, CHECKED)
    assert again.document is not None
    assert again.document.lines == document.lines
