"""#1090 (proposed): a manager's `cancelled` event counts only for the cycle it ends.

Each `cancelled` and `reopened` event carries its cycle in `data.cycle` (the `reopen_count` the
cancel ends, the one the reopening starts) and the manager's PIN proof signs it. A check stored
cancelled after something came of it needs a manager's `cancelled` event of the order's current
cycle; device clocks no longer decide which cycle an event belongs to. Flagged, never refused.
"""

from dataclasses import replace
from uuid import UUID

from pos_documents import (
    CTX,
    DEVICE0,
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
    pin_session,
    uid,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, merge_order
from tamal_pos_core.server_facts import merge_server_facts

KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
L1 = uid(2, 1)
HELD = [SyncFlag.permission_missing]


def sent() -> p.Order:
    base = order([line(1)])
    return edit(base, 10, lines=with_line(base, L1, sent_at=at(10)))


def approved(n: int, kind: str, t: float, cycle: int | None, device: int = 0) -> p.OrderEvent:
    return event(n, kind, t=t, device=device, by=WAITER, authorized_by=MANAGER, cycle=cycle)


def cancel(document: p.Order, n: int, t: float, cycle: int | None) -> p.Order:
    events = [*document.events, approved(n, "cancelled", t, cycle)]
    return edit(document, t, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=events)


def reopen(document: p.Order, n: int, t: float, count: int) -> p.Order:
    return edit(
        document,
        t,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=count,
        events=[*document.events, approved(n, "reopened", t, count)],
    )


def bare(document: p.Order, t: float, cancelled_at: float) -> p.Order:
    return edit(document, t, status=p.OrderStatus.cancelled, cancelled_at=at(cancelled_at))


def flags_of(
    pushed: p.Order, stored: p.Order | None = None, ctx: PushContext = KNOWS
) -> list[SyncFlag]:
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
    assert merged.document.status is p.OrderStatus.cancelled  # stored, never refused
    return merged.result.flags


def test_a_cancel_stamped_ahead_then_a_reopen_inside_the_window_covers_no_bare_cancel() -> None:
    """PoC (#1089 round 4): the approved cancel is stamped 280 s ahead (no `clock_skew`), a
    manager reopens 80 s later by the real clock, then a bare cancel backdates `cancelled_at`."""
    first = cancel(sent(), 5, t=300, cycle=0)
    reopened = reopen(first, 6, t=100, count=1)
    now = replace(KNOWS, received_at=at(200))
    assert flags_of(bare(reopened, 200, cancelled_at=300), reopened, now) == HELD


def test_a_reopen_stamped_before_an_earlier_approved_cancel_lets_it_cover_nothing() -> None:
    """PoC: a tablet backdates a manager-approved reopening (allowed for offline pushes) to
    before the approved cancel it reopens."""
    first = cancel(sent(), 5, t=1000, cycle=0)
    reopened = reopen(first, 6, t=500, count=1)
    assert flags_of(bare(reopened, 2000, cancelled_at=1000), reopened) == HELD


def test_a_lowered_reopen_count_does_not_hide_a_signed_reopening() -> None:
    """One push from a tablet that was offline: the cancel of cycle 0, a reopening that starts
    cycle 1 (backdated before it), and the order stored cancelled at `reopen_count` 0."""
    events = [approved(5, "cancelled", 20, 0), approved(6, "reopened", 10, 1)]
    lying = edit(sent(), 30, status=p.OrderStatus.cancelled, cancelled_at=at(20), events=events)
    assert flags_of(lying, sent()) == HELD


def test_a_real_cancel_of_a_cycle_two_tablets_reopened_is_not_held() -> None:
    """Two tablets reopen one cycle; one cancels it with a manager, the other's reopening is
    stamped later. The cancel ends cycle 1 either way: no flag, in any order of arrival (it was
    an accepted false flag of #1088)."""
    base = sent()
    reopened_b = edit(
        base, 1000, reopen_count=1, events=[approved(6, "reopened", 1000, 1, device=1)]
    )
    cancelled_b = edit(
        reopened_b,
        1100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(1100),
        events=[*reopened_b.events, approved(7, "cancelled", 1100, 1, device=1)],
    )
    late_reopen = edit(
        base, 3000, reopen_count=1, events=[approved(8, "reopened", 3000, 1, device=2)]
    )
    assert flags_of(cancelled_b, base) == []
    assert flags_of(late_reopen, merge_order(base, cancelled_b, KNOWS).document) == []
    assert flags_of(cancelled_b, merge_order(base, late_reopen, KNOWS).document) == []


def test_a_tablet_clock_far_ahead_has_its_real_cancel_counted() -> None:
    """The clock is 15 minutes ahead: `clock_skew` says so, but the manager's cancel of the
    cycle is not held for a missing permission."""
    pushed = cancel(sent(), 5, t=20 + 900, cycle=0)
    flags = flags_of(pushed, sent(), replace(KNOWS, received_at=at(20)))
    assert SyncFlag.clock_skew in flags
    assert SyncFlag.permission_missing not in flags


def test_the_servers_own_facts_keep_the_hold_of_a_bare_cancel() -> None:
    """`merge_server_facts` merges with no arrival time: the hold must not drop there."""
    first = cancel(sent(), 5, t=30 * 86400, cycle=0)
    reopened = reopen(first, 6, t=1000, count=1)
    stored = merge_order(reopened, bare(reopened, 1100, 1100), replace(KNOWS, received_at=at(1100)))
    assert stored.document is not None
    assert SyncFlag.permission_missing in stored.document.flags
    again = merge_server_facts(stored.document, KNOWS)
    assert again.document is not None
    assert SyncFlag.permission_missing in again.document.flags


def test_a_sent_event_counts_as_something_sent() -> None:
    """A `sent` event whose lines carry no `sent_at` (a modified tablet) still came to
    something: a bare cancel of it is held."""
    unsent = order([line(1)])
    told = edit(unsent, 10, events=[event(4, "sent", t=10)])
    assert flags_of(bare(told, 20, 20), told) == HELD


def test_an_old_tablets_cancel_with_no_cycle_is_held_never_refused() -> None:
    """A tablet before #1090 writes no cycle: its cancel of a sent check is stored and held."""
    assert flags_of(cancel(sent(), 5, t=20, cycle=None), sent()) == HELD


def test_a_cancel_of_its_cycle_by_a_person_without_pos_void_is_still_held() -> None:
    """The cycle says which cancel it is; who may cancel stays the permission check's."""
    lone = event(5, "cancelled", t=20, by=WAITER, cycle=0)
    pushed = edit(sent(), 20, status=p.OrderStatus.cancelled, cancelled_at=at(20), events=[lone])
    assert flags_of(pushed, sent()) == HELD
    by_manager = event(5, "cancelled", t=20, by=MANAGER, cycle=0)
    assert flags_of(edit(pushed, 21, events=[by_manager]), sent()) == []


def test_a_managers_own_cancel_backdated_into_an_old_session_covers_no_reopened_cycle() -> None:
    """PoC (security review of #1091): a `cancelled` event the manager writes as `by`, with no
    `authorized_by`, carries no proof, so nobody signed its cycle. A modified tablet stamps it
    inside the manager's old PIN session on the device, before a later reopening, and names
    the current cycle. It counts only when stamped later than every reopening (strict)."""
    checked = replace(
        KNOWS,
        device_id=DEVICE0,
        proof_keys=PROOF_KEYS,
        pin_sessions=[
            pin_session(1, MANAGER, t=0),  # the manager typed a PIN here once, long ago
            pin_session(2, WAITER, t=0),
            pin_session(3, WAITER, t=50_000),
        ],
    )
    oid = sent().id

    def signed(
        n: int, kind: str, t: float, cycle: int, by: UUID = WAITER, who: UUID = MANAGER
    ) -> p.OrderEvent:
        done = event(n, kind, t=t, by=by, authorized_by=who, cycle=cycle)
        proof = authorization(
            who, "event", done.id, t=t, event_kind=kind, order_id=oid, cycle=cycle
        )
        return done.model_copy(update={"authorization_proof": proof})

    def stored_after(stored: p.Order, pushed: p.Order, t: float) -> p.Order:
        merged = merge_order(stored, pushed, replace(checked, received_at=at(t))).document
        assert merged is not None and merged.flags == []
        return merged

    first = edit(
        sent(),
        20,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(20),
        events=[signed(5, "cancelled", 20, 0)],
    )
    stored = stored_after(sent(), first, 20)
    reopened = edit(
        stored,
        50_000,
        status=p.OrderStatus.open,
        cancelled_at=None,
        reopen_count=1,
        events=[*stored.events, signed(6, "reopened", 50_000, 1)],
    )
    stored = stored_after(stored, reopened, 50_000)
    forged = event(9, "cancelled", t=30, by=MANAGER, cycle=1)
    attack = edit(
        stored,
        50_100,
        status=p.OrderStatus.cancelled,
        cancelled_at=at(30),
        events=[*stored.events, forged],
    )
    late = replace(checked, received_at=at(50_100))
    held = flags_of(attack, stored, late)
    assert SyncFlag.permission_missing in held and SyncFlag.identity_unverified in held
    # PoC (round 2): the same, with the waiter's own valid proof as `authorized_by`. The waiter
    # holds no `pos.void`, so his proof signs nothing that counts.
    self_signed = signed(9, "cancelled", 30, 1, by=MANAGER, who=WAITER)
    held = flags_of(edit(attack, 50_100, events=[*stored.events, self_signed]), stored, late)
    assert SyncFlag.permission_missing in held
    # The cost (proposed): a manager's own cancel with nobody's approval after a reopening is
    # held, even stamped after it in his own session. The tablet always asks a manager's PIN.
    now = replace(late, pin_sessions=[*checked.pin_sessions, pin_session(4, MANAGER, t=50_000)])
    own = event(9, "cancelled", t=50_050, by=MANAGER, cycle=1)
    held = flags_of(edit(attack, 50_100, events=[*stored.events, own]), stored, now)
    assert SyncFlag.permission_missing in held
    # The tablet's cancel, approved with the manager's PIN for cycle 1, counts.
    approved_now = signed(9, "cancelled", 50_050, 1)
    assert flags_of(edit(attack, 50_100, events=[*stored.events, approved_now]), stored, now) == []


def test_a_table_merged_away_with_its_cycle_is_not_held() -> None:
    """A manager merges a table with sent dishes into another (skeptic review of #1091): the
    tablet ends the left-behind order with a `cancelled` event of its cycle by him and no
    `authorized_by`. Not held while the order was never reopened; the same event with no cycle
    (a tablet before v0.57.0) is held. A waiter's merge on a manager's PIN is signed since #1093
    (see the test below)."""

    def merged_away(cycle: int | None) -> p.Order:
        base = sent()
        gone = p.LineVoid(at=at(30), by=MANAGER, reason_code="merged", was_prepared=False)
        ended = [event(5, "merged_out", t=30, by=MANAGER)]
        ended.append(event(6, "cancelled", t=31, by=MANAGER, cycle=cycle))
        return edit(
            base,
            31,
            lines=with_line(base, L1, void=gone),
            merged_into_order_id=uid(9, 1),
            status=p.OrderStatus.cancelled,
            cancelled_at=at(31),
            events=ended,
        )

    assert SyncFlag.permission_missing not in flags_of(merged_away(0), sent())
    assert SyncFlag.permission_missing in flags_of(merged_away(None), sent())


def test_a_waiters_merge_on_a_managers_pin_is_not_held_in_any_cycle() -> None:
    """#1093: the tablet signs the merge's `cancelled` event with the manager's approval, so it
    counts after a reopening too (cycle 1). A merge with no such approval, or a forged one
    (`merged_into_order_id` and `merged_out` claimed to hide an unapproved cancel), stays held."""
    base = sent()
    reopened = edit(
        base,
        100,
        reopen_count=1,
        events=[approved(4, "reopened", 100, 1)],
        lines=with_line(base, L1, sent_at=at(10)),
    )

    def merged_away(cancel: p.OrderEvent) -> p.Order:
        gone = p.LineVoid(
            at=at(130), by=WAITER, authorized_by=MANAGER, reason_code="merged", was_prepared=False
        )
        return edit(
            reopened,
            131,
            lines=with_line(reopened, L1, void=gone),
            merged_into_order_id=uid(9, 1),
            status=p.OrderStatus.cancelled,
            cancelled_at=at(131),
            events=[*reopened.events, event(5, "merged_out", t=130, by=WAITER), cancel],
        )

    signed = approved(6, "cancelled", 131, 1)
    assert flags_of(merged_away(signed), reopened) == []
    # a manager's own merge, or a waiter's with no manager's approval: held after a reopening
    own = event(6, "cancelled", t=131, by=MANAGER, cycle=1)
    assert flags_of(merged_away(own), reopened) == HELD
    bare_waiter = event(6, "cancelled", t=131, by=WAITER, cycle=1)
    assert flags_of(merged_away(bare_waiter), reopened) == HELD
    # approved for another cycle: counts for no other
    assert flags_of(merged_away(approved(6, "cancelled", 131, 0)), reopened) == HELD


def test_an_old_tablets_reopening_still_sets_a_strict_time_floor() -> None:
    """A `reopened` event with no cycle (an old tablet) cannot be placed in a cycle: a cancel
    counts only when stamped later than it, strictly (the #1089 floor, kept for old tablets)."""
    legacy = event(6, "reopened", t=200, by=WAITER, authorized_by=MANAGER)

    def cancelled_at_(t: float) -> p.Order:
        events = [legacy, approved(5, "cancelled", t, 0)]
        return edit(sent(), 300, status=p.OrderStatus.cancelled, cancelled_at=at(t), events=events)

    assert flags_of(cancelled_at_(250), sent()) == []
    assert flags_of(cancelled_at_(200), sent()) == HELD
    assert flags_of(cancelled_at_(150), sent()) == HELD
