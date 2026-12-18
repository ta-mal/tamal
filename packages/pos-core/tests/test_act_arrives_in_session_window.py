"""#1098 (proposed): a person's session stands behind work only while the server's own clock is
still inside it.

A modified tablet can stamp an act at any instant, so a stamp inside an order's life proves
nothing against an old PIN session of the person. The server's clock cannot be moved: an act
new to the server is covered only by a session whose window (`started_at` to
`started_at + pin_session_max`) the push's arrival is still in, less/plus the clock skew
tolerance. An honest act that arrives later than that (a tablet offline for over twelve hours)
is a rare false flag. Flagged `identity_unverified`, never refused.
"""

import datetime as dt
from dataclasses import replace

from pos_documents import (
    CASHIER,
    CTX,
    ITEMS,
    PROOF_KEYS,
    STAFF,
    WAITER,
    at,
    cash,
    edit,
    line,
    order,
    pin_session,
    shift,
    shift_close,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_cash_movement, merge_order, merge_shift
from tamal_pos_core.identity import Act, all_proven

MAX = CTX.pin_session_max
TOL = CTX.clock_skew_tolerance
CHECKED = replace(
    CTX,
    staff=STAFF,
    menu_item_ids=ITEMS,
    proof_keys=PROOF_KEYS,
    pin_sessions=[pin_session(1, WAITER, t=-100)],
)


def with_new_line(stored: p.Order, t: float) -> p.Order:
    """The order with a second line the waiter rang at second `t` (new to the server)."""
    return edit(stored, t, lines=[*stored.lines, line(2, t=t)])


def arriving(seconds: float) -> dt.datetime:
    """The server's clock at the push, `seconds` after the order's time zero."""
    return at(seconds)


def unverified(stored: p.Order | None, pushed: p.Order, ctx_at: dt.datetime | None) -> bool:
    ctx = replace(CHECKED, received_at=ctx_at)
    merged = merge_order(stored, pushed, ctx)
    assert merged.document is not None  # stored, never refused
    return SyncFlag.identity_unverified in merged.result.flags


def stored_order() -> p.Order:
    first = merge_order(None, order([line(1)]), replace(CHECKED, received_at=at(5))).document
    assert first is not None and SyncFlag.identity_unverified not in first.flags
    return first


def test_a_new_order_arriving_after_its_session_ended_is_flagged() -> None:
    """The order's own `opened_at` is the tablet's word: backdated into the old session it must
    not pass when the server sees the order for the first time a day later."""
    day_later = (MAX + dt.timedelta(hours=12)).total_seconds()
    assert unverified(None, order([line(1)]), arriving(day_later))


def test_a_new_act_on_a_held_order_stamped_inside_its_life_but_arriving_late_is_flagged() -> None:
    stored = stored_order()
    base = stored
    pushed = with_new_line(base, 50)
    late = (MAX - dt.timedelta(seconds=100) + TOL).total_seconds() + 1
    assert unverified(stored, pushed, arriving(late))


def test_the_window_ends_a_tolerance_after_the_session_ends() -> None:
    stored = stored_order()
    pushed = with_new_line(stored, 50)
    edge = (MAX - dt.timedelta(seconds=100) + TOL).total_seconds()
    assert not unverified(stored, pushed, arriving(edge))
    assert unverified(stored, pushed, arriving(edge + 1))


def test_an_act_arriving_while_the_session_lives_is_not_flagged() -> None:
    stored = stored_order()
    pushed = with_new_line(stored, 50)
    assert not unverified(stored, pushed, arriving(60))
    assert not unverified(stored, pushed, arriving(3 * 3600))


def test_a_later_session_of_the_person_covers_a_later_act() -> None:
    """The waiter typed the PIN again after eleven hours; an act stamped then and arriving then
    is covered by the new session, however old the first one is."""
    stored = stored_order()
    when = 12 * 3600
    pushed = with_new_line(stored, when)
    ctx = replace(
        CHECKED,
        received_at=at(when + 30),
        pin_sessions=[*CHECKED.pin_sessions, pin_session(2, WAITER, t=when - 60)],
    )
    merged = merge_order(stored, pushed, ctx)
    assert SyncFlag.identity_unverified not in merged.result.flags


def test_a_server_that_gives_no_clock_does_not_ask() -> None:
    stored = stored_order()
    pushed = with_new_line(stored, 50)
    assert not unverified(stored, pushed, None)


def test_work_the_server_already_holds_is_not_asked_again_when_it_comes_again() -> None:
    stored = stored_order()
    day_later = (MAX + dt.timedelta(hours=12)).total_seconds()
    merged = merge_order(stored, stored, replace(CHECKED, received_at=arriving(day_later)))
    assert SyncFlag.identity_unverified not in merged.result.flags


def test_a_shift_opening_and_a_cash_movement_arriving_late_are_flagged() -> None:
    """The same rule for the other documents that name a person: a shift's opening, its close
    and a cash movement (no manager's proof: a plain cash out)."""
    day_later = (MAX + dt.timedelta(hours=12)).total_seconds()
    ctx = replace(
        CHECKED,
        pin_sessions=[pin_session(1, CASHIER, t=-100)],
    )
    soon, late = at(60), at(day_later)
    opened = shift(1, t=0)
    assert (
        SyncFlag.identity_unverified
        not in merge_shift(None, opened, replace(ctx, received_at=soon)).result.flags
    )
    assert (
        SyncFlag.identity_unverified
        in merge_shift(None, opened, replace(ctx, received_at=late)).result.flags
    )
    stored = merge_shift(None, opened, replace(ctx, received_at=soon)).document
    assert stored is not None
    closed = shift(1, t=0, close=shift_close(30))
    assert (
        SyncFlag.identity_unverified
        in merge_shift(stored, closed, replace(ctx, received_at=late)).result.flags
    )
    move = cash(1, t=10)
    assert (
        SyncFlag.identity_unverified
        not in merge_cash_movement(None, move, replace(ctx, received_at=soon), opened).result.flags
    )
    assert (
        SyncFlag.identity_unverified
        in merge_cash_movement(None, move, replace(ctx, received_at=late), opened).result.flags
    )


def test_all_proven_takes_the_arrival_into_account() -> None:
    session = pin_session(7, WAITER, t=0)
    act = Act(WAITER, at(10))

    def proven(arrival: dt.datetime | None) -> bool:
        return all_proven(
            [act],
            device_id=CHECKED.device_id,
            sessions=[session],
            proof_keys=PROOF_KEYS,
            session_max=MAX,
            received_at=arrival,
            arrival_slack=TOL,
        )

    assert proven(None)
    assert proven(at(MAX.total_seconds() + TOL.total_seconds()))
    assert not proven(at(MAX.total_seconds() + TOL.total_seconds() + 1))
