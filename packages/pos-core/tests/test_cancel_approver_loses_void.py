"""#1094 (proposed): a cancel a manager approved, whose proof was checked when it was stored,
is held again if that manager later loses `pos.void`, but only by `permission_missing`.

The sticky `identity_unverified` stays for what it means (a proof that did not check). When the
permission comes back the hold ends with its own cause. Flagged, never refused.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    authorization,
    edit,
    event,
    line,
    order,
    payment,
    pin_session,
    uid,
    with_line,
)
from qr_documents import qr_payment

from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order, merge_server_facts

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
CHECKED = replace(
    KNOWS,
    proof_keys=PROOF_KEYS,
    pin_sessions=[pin_session(1, MANAGER, t=0), pin_session(2, WAITER, t=0)],
)
L1 = uid(2, 1)
DEMOTED = {**STAFF, MANAGER: STAFF[MANAGER] - {Permission.pos_void}}


def sent() -> p.Order:
    base = order([line(1)])
    return edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))


def signed(n: int, kind: str, t: float, cycle: int, who: UUID) -> p.OrderEvent:
    done = event(n, kind, t=t, by=WAITER, authorized_by=who, cycle=cycle)
    proof = authorization(
        who, "event", done.id, t=t, event_kind=kind, order_id=sent().id, cycle=cycle
    )
    return done.model_copy(update={"authorization_proof": proof})


def stored_cancel(*, who: UUID = MANAGER) -> p.Order:
    """A sent check cancelled, reopened, and cancelled again (cycle 1) on `who`'s PIN. Only a
    manager's approval covers a cancel after a reopening, so the last one is the one at stake."""
    first = edit(
        sent(),
        20,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(20),
        events=[signed(5, "cancelled", 20, 0, MANAGER)],
    )
    stored = merge_order(sent(), first, CHECKED).document
    assert stored is not None
    reopened = edit(
        stored,
        1000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*stored.events, signed(6, "reopened", 1000, 1, MANAGER)],
    )
    stored = merge_order(stored, reopened, CHECKED).document
    assert stored is not None
    again = edit(
        stored,
        1100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(1100),
        events=[*stored.events, signed(7, "cancelled", 1100, 1, who)],
    )
    merged = merge_order(stored, again, CHECKED).document
    assert merged is not None
    return merged


def pushed_again(stored: p.Order) -> p.Order:
    return edit(stored, 30, note="a later push of the same cancelled check")


def test_the_cancel_is_stored_clean_while_the_manager_holds_void() -> None:
    assert stored_cancel().flags == []


def test_a_manager_who_lost_void_holds_the_cancel_by_permission_only() -> None:
    stored = stored_cancel()
    again = merge_order(stored, pushed_again(stored), replace(CHECKED, staff=DEMOTED))
    assert again.document is not None  # stored, never refused
    assert again.result.flags == [SyncFlag.permission_missing]


def test_the_hold_ends_when_the_permission_comes_back() -> None:
    stored = stored_cancel()
    demoted = merge_order(stored, pushed_again(stored), replace(CHECKED, staff=DEMOTED))
    assert demoted.document is not None
    later = edit(demoted.document, 40, note="and a third push")
    back = merge_order(demoted.document, later, CHECKED)
    assert back.result.flags == []


def test_an_approver_who_never_held_void_stays_held_for_good() -> None:
    """The waiter's own valid proof is named as the approver: nobody with `pos.void` signed it."""
    stored = stored_cancel(who=WAITER)
    assert SyncFlag.identity_unverified in stored.flags
    again = merge_order(stored, pushed_again(stored), CHECKED)
    assert SyncFlag.identity_unverified in again.result.flags


def test_a_reopening_arriving_later_ends_the_same_as_all_in_one_push() -> None:
    """Any order of arrival ends the same: a cancel the waiter signed for cycle 1 is covered by
    nobody, whether the manager's reopening of cycle 1 comes in the same push or a later one."""
    first_cancel = signed(5, "cancelled", 20, 0, MANAGER)
    ahead = signed(8, "cancelled", 21, 1, WAITER)
    reopening = signed(6, "reopened", 1000, 1, MANAGER)
    cancelled = edit(
        sent(),
        21,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(20),
        events=[first_cancel, ahead],
    )
    stored = merge_order(sent(), cancelled, CHECKED).document
    assert stored is not None
    final = edit(cancelled, 1000, reopen_count=1, events=[first_cancel, ahead, reopening])
    two_pushes = merge_order(stored, final, CHECKED).result.flags
    one_push = merge_order(sent(), final, CHECKED).result.flags
    assert two_pushes == one_push
    assert SyncFlag.identity_unverified in one_push


def test_a_reopening_with_no_cycle_arriving_later_ends_like_one_push() -> None:
    """An old tablet's `reopened` event (no cycle) moves the floor a stored cancel is read
    against without raising the count: same staff throughout, two pushes end like one."""
    first = edit(
        sent(),
        20,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(20),
        events=[signed(5, "cancelled", 20, 0, MANAGER)],
    )
    stored = merge_order(sent(), first, CHECKED).document
    assert stored is not None and stored.flags == []
    old_reopen = event(6, "reopened", t=1000, by=MANAGER)  # no `data.cycle`
    final = edit(first, 1000, events=[*first.events, old_reopen])
    two_pushes = merge_order(stored, final, CHECKED).result.flags
    one_push = merge_order(None, final, CHECKED).result.flags
    assert two_pushes == one_push
    assert SyncFlag.identity_unverified in one_push


def _cancelled_unsent_on_the_waiters_pin() -> p.Order:
    base = merge_order(None, order([line(1)]), CHECKED).document
    assert base is not None
    done = edit(
        base,
        1100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(1100),
        reopen_count=1,
        events=[signed(6, "reopened", 1000, 1, MANAGER), signed(7, "cancelled", 1100, 1, WAITER)],
    )
    stored = merge_order(base, done, CHECKED).document
    assert stored is not None and stored.flags == []
    return stored


def test_a_qr_payment_the_server_adds_leaves_the_hold_as_one_push_would() -> None:
    """The server's own facts raise no `identity_unverified` (no proof check), so a later device
    push must not read the waiter's approval of the earlier cancel as a manager's."""
    stored = _cancelled_unsent_on_the_waiters_pin()
    paid = merge_server_facts(
        stored, CHECKED, payments=[qr_payment(50, stored.totals.total)]
    ).document
    assert paid is not None
    again = merge_order(paid, edit(paid, 1300, note="re-push"), CHECKED).result.flags
    one_push = merge_order(None, paid.model_copy(update={"flags": []}), CHECKED).result.flags
    assert SyncFlag.identity_unverified in one_push
    assert SyncFlag.identity_unverified in again


def test_a_payment_arriving_after_the_cancel_leaves_the_hold_as_one_push_would() -> None:
    stored = _cancelled_unsent_on_the_waiters_pin()
    late = edit(stored, 1300, payments=[payment(9, stored.totals.total, t=1050)])
    two_pushes = merge_order(stored, late, CHECKED).result.flags
    one_push = merge_order(None, late, CHECKED).result.flags
    assert SyncFlag.identity_unverified in one_push
    assert SyncFlag.identity_unverified in two_pushes


def test_a_cancel_stored_when_nothing_was_sent_gets_no_approval_from_a_late_dish() -> None:
    """Reopened, then cancelled in cycle 1 on the waiter's own PIN while nothing had been sent
    (needs nobody): stored clean. A dish sent before the cancel arrives later: held for good,
    exactly as when it comes in one push."""
    unsent = order([line(1)])
    base = merge_order(None, unsent, CHECKED).document
    assert base is not None
    reopening = signed(6, "reopened", 1000, 1, MANAGER)
    cancel = signed(7, "cancelled", 1100, 1, WAITER)
    done = edit(
        base,
        1100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(1100),
        reopen_count=1,
        events=[reopening, cancel],
    )
    stored = merge_order(base, done, CHECKED).document
    assert stored is not None and stored.flags == []
    late = edit(done, 1200, lines=with_line(done, L1, sent_at=at(1050)))
    two_pushes = merge_order(stored, late, CHECKED).result.flags
    one_push = merge_order(None, late, CHECKED).result.flags
    assert two_pushes == one_push
    assert SyncFlag.identity_unverified in one_push


def test_a_bare_cancel_stays_held_with_both_flags() -> None:
    bare = edit(sent(), 20, status=p.OrderStatus.cancelled, cancelled_at=at(20))
    held = merge_order(sent(), bare, CHECKED).result.flags
    assert SyncFlag.permission_missing in held and SyncFlag.identity_unverified in held
