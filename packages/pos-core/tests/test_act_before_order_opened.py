"""#1092 (proposed): a person's own act, with no manager's PIN, cannot be stamped back into an
old PIN session of theirs from before the order existed.

An act new to the server counts only when it is stamped no earlier than the order's `opened_at`
(minus twice the clock skew tolerance). Flagged `identity_unverified`, never refused.
"""

from dataclasses import replace

from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    pin_session,
    uid,
    void,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import EARLIEST_INSTANT, LAST_INSTANT
from tamal_pos_core import merge_order
from tamal_pos_core.identity import Act, all_proven

CHECKED = replace(
    CTX,
    staff=STAFF,
    menu_item_ids=ITEMS,
    proof_keys=PROOF_KEYS,
    pin_sessions=[
        pin_session(1, MANAGER, t=-36_000),  # the manager typed a PIN here hours ago
        pin_session(2, MANAGER, t=-100),
        pin_session(3, WAITER, t=-100),
    ],
)
L1 = uid(2, 1)


def stored_sent() -> p.Order:
    base = order([line(1)])
    sent = edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))
    merged = merge_order(None, sent, CHECKED).document
    assert merged is not None
    return merged


def cancelled_by_manager(stored: p.Order, t: float) -> p.Order:
    """The manager cancels on his own session (no `authorized_by`), the event stamped at `t`."""
    done = event(5, "cancelled", t=t, by=MANAGER, cycle=0)
    return edit(
        stored,
        100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(100),
        events=[*stored.events, done],
    )


def flags(stored: p.Order, pushed: p.Order) -> list[SyncFlag]:
    merged = merge_order(stored, pushed, CHECKED)
    assert merged.document is not None  # stored, never refused
    return merged.result.flags


def test_an_act_stamped_before_the_order_was_opened_is_flagged() -> None:
    stored = stored_sent()
    held = flags(stored, cancelled_by_manager(stored, -30_000))
    assert SyncFlag.identity_unverified in held


def test_an_act_stamped_when_the_order_was_open_is_not() -> None:
    stored = stored_sent()
    assert SyncFlag.identity_unverified not in flags(stored, cancelled_by_manager(stored, 50))


def test_a_void_replacing_a_held_one_is_held_to_the_same_floor() -> None:
    """A line dated ahead by a fast clock has a void held on it; a manager's replacement void
    stamped in his old session, before the order opened, must not replace it unflagged."""
    ctx = replace(CHECKED, received_at=at(200))
    base = order([line(1, t=10_000)])
    held = edit(base, 10_050, lines=with_line(base, L1, void=void(10_050, by=WAITER)))
    stored = merge_order(None, held, replace(ctx, received_at=at(10_050))).document
    assert stored is not None and SyncFlag.identity_unverified not in stored.flags
    back = void(-30_000, by=MANAGER).model_copy(update={"reason_code": "other"})
    pushed = edit(stored, 201, lines=with_line(stored, L1, void=back))
    merged = merge_order(stored, pushed, ctx)
    assert SyncFlag.identity_unverified in merged.result.flags
    assert merged.document is not None and merged.document.lines[0].void == held.lines[0].void


def test_a_clock_a_little_behind_is_not_flagged() -> None:
    stored = stored_sent()
    assert SyncFlag.identity_unverified not in flags(stored, cancelled_by_manager(stored, -60))
    # two tablets each within the 5 minute tolerance can be up to 10 minutes apart
    assert SyncFlag.identity_unverified not in flags(stored, cancelled_by_manager(stored, -540))
    assert SyncFlag.identity_unverified in flags(stored, cancelled_by_manager(stored, -700))


def test_an_act_held_at_the_calendars_edge_gets_no_exemption() -> None:
    """A session at the edge is as easy to forge as any: the floor still applies to it."""
    far = pin_session(7, MANAGER, t=0).model_copy(update={"started_at": EARLIEST_INSTANT})
    act = Act(MANAGER, EARLIEST_INSTANT, not_before=at(-600))

    def proven(one: Act) -> bool:
        return all_proven(
            [one],
            device_id=CHECKED.device_id,
            sessions=[far],
            proof_keys=PROOF_KEYS,
            session_max=CHECKED.pin_session_max,
        )

    assert not proven(act)
    assert proven(replace(act, not_before=None))  # the session itself covers it


def test_an_order_opened_at_the_far_edge_has_no_floor() -> None:
    """Its `opened_at` was held at the calendar's far edge: a floor from it would flag every
    honest act on the order."""
    stored = order([line(1)], opened_at=LAST_INSTANT)
    assert SyncFlag.identity_unverified not in flags(stored, cancelled_by_manager(stored, 50))
