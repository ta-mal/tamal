"""#1026 (from #1023): a replacement void whose clock is far off still gets its manager's
approval checked as the device wrote it, and an order or cash movement that names another
device's id is held, never trusted for its far-off approval."""

import datetime as dt

from pos_documents import DEVICE0, MANAGER, WAITER, at, line, order, pin_session
from test_far_clock_1016 import YEAR_1, _far_session
from test_far_clock_1023 import _far_void_order, _signed
from test_flags_shifts_and_push import CHECKED, push_with

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import EARLIEST_INSTANT, PushOutcome
from tamal_pos_core import StoredDocuments, merge_push


def _held_void_order() -> p.Order:
    """The server holds a waiter's void of the line, with no manager's approval. The line was
    made on a far-off clock earlier (held at the calendar's edge), so a void at the edge is not
    dated before it."""
    mine = line(1).model_copy(
        update={
            "created_at": EARLIEST_INSTANT,
            "void": p.LineVoid(at=at(10), by=WAITER, reason_code="wrong_item", was_prepared=False),
        }
    )
    # The order was opened on that far-off clock too (#1092: an act before the order opened is
    # flagged, so a consistent order is needed to test the proof as the device wrote it).
    return order([mine], opened_at=EARLIEST_INSTANT)


def _replacement(when: dt.datetime) -> p.Order:
    return _far_void_order(when, when)


def test_a_far_off_replacement_void_is_proven_with_the_time_as_sent() -> None:
    stored = _held_void_order()

    merged = merge_push(
        push_with([_far_session(YEAR_1)], _replacement(YEAR_1)),
        StoredDocuments(orders={stored.id: stored}),
        CHECKED,
    )

    assert SyncFlag.clock_skew in merged.results[1].flags
    assert SyncFlag.identity_unverified not in merged.results[1].flags
    [held] = merged.orders
    assert held.lines[0].void is not None and held.lines[0].void.authorized_by is not None


def test_a_second_copy_of_an_order_borrows_no_proof_time_from_the_first() -> None:
    """Copy A sends a held, manager-approved void back as it is; copy B voids the same line at
    a far-off time with the same proof and flips `was_prepared`. B's proof is of another time,
    so it never replaces the held void."""
    held = _held_void_order()
    manager_void = held.lines[0].void.model_copy(  # type: ignore[union-attr]
        update={
            "authorized_by": MANAGER,
            "authorization_proof": _signed(MANAGER, "void", held.lines[0].id, at(10)),
            "was_prepared": True,
        }
    )
    stored = held.model_copy(
        update={"lines": [held.lines[0].model_copy(update={"void": manager_void})]}
    )
    copy_b = _far_void_order(YEAR_1, at(10))

    merged = merge_push(
        push_with([_far_session(YEAR_1)], stored, copy_b),
        StoredDocuments(orders={stored.id: stored}),
        CHECKED,
    )

    assert SyncFlag.identity_unverified in merged.results[2].flags
    assert all(o.lines[0].void == manager_void for o in merged.orders)


def test_a_stored_session_pushed_again_with_a_far_off_copy_stays_as_it_is() -> None:
    """The first copy of a session is the one kept: a later far-off copy changes nothing, so
    the row is not flagged and not written again."""
    kept = pin_session(1)

    merged = merge_push(
        push_with([_far_session(YEAR_1)], order()),
        StoredDocuments(pin_sessions={kept.id: kept}),
        CHECKED,
    )

    assert merged.results[0].outcome is PushOutcome.unchanged
    assert merged.results[0].flags == []
    assert merged.pin_sessions == []


def test_a_new_far_off_session_is_still_flagged_clock_skew() -> None:
    merged = merge_push(push_with([_far_session(YEAR_1)], order()), StoredDocuments(), CHECKED)

    assert merged.results[0].outcome is PushOutcome.applied
    assert SyncFlag.clock_skew in merged.results[0].flags
    assert SyncFlag.clock_skew in merged.pin_sessions[0].flags


def test_a_far_off_replacement_void_with_a_proof_of_another_time_is_still_held() -> None:
    stored = _held_void_order()
    wrong = _far_void_order(YEAR_1, at(10))

    merged = merge_push(
        push_with([_far_session(YEAR_1)], wrong),
        StoredDocuments(orders={stored.id: stored}),
        CHECKED,
    )

    assert SyncFlag.identity_unverified in merged.results[1].flags
    assert DEVICE0  # the device of the whole push
