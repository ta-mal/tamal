"""TM-2138 (proposed, recommended default, waiter loop r126): a dish of a take-out still held from
the kitchen ("Programado") is taken back like an unsent one: no manager's PIN for its void, nor for
cancelling an order whose every sent dish was taken back so. The server decides by its own
receipts (when it stored the void, and any "Mandar ya"), never a tablet's clock; a void it stored
after the release is kept, never refused, and held `permission_missing` for a manager.

Every clock is fixed (`at(seconds)`). The take-out is set at second 0 for 30 minutes: it fires
at 15 minutes on the server's clock.
"""

import itertools
from dataclasses import replace
from typing import Any

from pos_documents import (
    CTX,
    MANAGER,
    STAFF,
    at,
    event,
    line,
    order,
    payment,
    priced,
    reversal,
    void,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.corte_detail import void_items
from tamal_pos_core.pickup import fire_at

MIN = 60.0
FIRE = 15 * MIN
BEER = line(2, t=2)


def _push(t: float, *, ahead: float = 0, voids: Any = None, events: Any = None) -> Any:
    """A push the server received at second `t` from a tablet `ahead` seconds fast, with the
    server's receipts of what it already holds."""
    return replace(
        CTX,
        staff=STAFF,
        received_at=at(t),
        sent_at=at(t + ahead),
        voids_received=voids or {},
        events_received=events or {},
    )


def _held(channel: p.OrderChannel = p.OrderChannel.takeout) -> p.Order:
    """A take-out for later, sent (two dishes) and stored by the server at second 10."""
    pushed = order(
        [
            line(1, t=0).model_copy(update={"sent_at": at(1)}),
            BEER.model_copy(update={"sent_at": at(2)}),
        ],
        events=[event(1, "sent", t=1)],
        channel=channel,
        pickup_at=at(30 * MIN),
        changed_at=p.OrderChangedAt(pickup=at(0)),
    )
    stored = merge_order(None, pushed, _push(10)).document
    assert stored is not None and fire_at(stored) == at(FIRE)
    return stored


def _voided(doc: p.Order, t: float, *, authorized_by: Any = None, n: int = 2) -> p.Order:
    lines = [
        x.model_copy(update={"void": void(t, authorized_by=authorized_by)})
        if x.id == line(n).id
        else x
        for x in doc.lines
    ]
    return priced(doc.model_copy(update={"lines": lines}))


def _fired(doc: p.Order, t: float) -> p.Order:
    return doc.model_copy(update={"events": [*doc.events, event(5, "kitchen_fired", t=t)]})


def _flags(stored: p.Order, pushed: p.Order, ctx: Any) -> list[SyncFlag]:
    merged = merge_order(stored, pushed, ctx).document
    assert merged is not None  # stored, never refused
    return merged.flags


def test_a_held_dish_voided_with_no_pin_is_not_held_for_a_manager() -> None:
    stored = _held()
    assert SyncFlag.permission_missing not in _flags(
        stored, _voided(stored, 5 * MIN), _push(5 * MIN)
    )


def test_a_void_the_server_stores_after_the_fire_time_needs_the_pin() -> None:
    stored = _held()
    late = _flags(stored, _voided(stored, 5 * MIN), _push(FIRE + 1))
    assert SyncFlag.permission_missing in late


def test_the_tablet_clock_never_moves_the_release() -> None:
    """Stamped (and sent) on a tablet 20 minutes slow, it still reached the server after the fire
    time: the stamp says 'held', the server's receipt does not."""
    stored = _held()
    pushed = _voided(stored, FIRE + 60 - 20 * MIN)
    assert SyncFlag.permission_missing in _flags(stored, pushed, _push(FIRE + 60, ahead=-20 * MIN))


def test_after_mandar_ya_the_void_needs_the_pin() -> None:
    stored = _held()
    fired = merge_order(stored, _fired(stored, 3 * MIN), _push(3 * MIN)).document
    assert fired is not None
    receipts = {event(5, "kitchen_fired").id: at(3 * MIN)}
    pushed = _voided(fired, 4 * MIN)
    assert SyncFlag.permission_missing in _flags(fired, pushed, _push(4 * MIN, events=receipts))


def test_a_void_with_mandar_ya_in_the_same_push_needs_the_pin() -> None:
    stored = _held()
    pushed = _fired(_voided(stored, 4 * MIN), 4 * MIN)
    assert SyncFlag.permission_missing in _flags(stored, pushed, _push(4 * MIN))


def test_a_manager_pin_after_the_release_clears_it() -> None:
    stored = _held()
    pushed = _voided(stored, FIRE + 5, authorized_by=MANAGER)
    assert SyncFlag.permission_missing not in _flags(stored, pushed, _push(FIRE + 5))


def test_a_held_void_stays_clean_on_later_pushes_after_the_fire_time() -> None:
    """Judged by its own receipt, not by the clock of whichever push comes next."""
    stored = _held()
    voided = merge_order(stored, _voided(stored, 5 * MIN), _push(5 * MIN)).document
    assert voided is not None
    later = voided.model_copy(update={"note": "pasa a las 3"})
    receipts = {BEER.id: at(5 * MIN)}
    assert SyncFlag.permission_missing not in _flags(voided, later, _push(40 * MIN, voids=receipts))


def test_a_stored_void_with_no_receipt_needs_the_pin() -> None:
    stored = _held()
    voided = merge_order(stored, _voided(stored, 5 * MIN), _push(5 * MIN)).document
    assert voided is not None
    assert SyncFlag.permission_missing in _flags(voided, voided, _push(6 * MIN))


def test_void_and_mandar_ya_in_any_order_of_arrival() -> None:
    """The void arrives first: it was held, and a later "Mandar ya" does not undo that. "Mandar
    ya" arrives first: the void came after the release and needs the PIN. Whichever device
    pushes again later, each verdict stands. ("Mandar ya" is tapped at 4:30, after the void's
    receipt, so its own stamp does not move the release before the void.)"""
    stored = _held()
    voids, fires = _voided(stored, 4 * MIN), _fired(stored, 4.5 * MIN)
    fired_id = event(5, "kitchen_fired").id
    outcomes = []
    for first, second in itertools.permutations([voids, fires]):
        doc = merge_order(stored, first, _push(4 * MIN)).document
        assert doc is not None
        doc = merge_order(
            doc,
            second,
            _push(
                5 * MIN,
                voids={BEER.id: at(4 * MIN)} if first is voids else {},
                events={fired_id: at(4 * MIN)} if first is fires else {},
            ),
        ).document
        assert doc is not None
        later = _push(
            20 * MIN,
            voids={BEER.id: at(4 * MIN if first is voids else 5 * MIN)},
            events={fired_id: at(4 * MIN if first is fires else 5 * MIN)},
        )
        again = merge_order(doc, doc, later).document
        assert again is not None
        outcomes.append((first is voids, SyncFlag.permission_missing in again.flags))
    assert sorted(outcomes) == [(False, True), (True, False)]


def test_a_table_order_with_a_pickup_time_is_never_held() -> None:
    stored = _held(p.OrderChannel.dine_in)
    assert SyncFlag.permission_missing in _flags(stored, _voided(stored, 5 * MIN), _push(5 * MIN))


def _cancelled(doc: p.Order, t: float) -> p.Order:
    both = _voided(_voided(doc, t, n=1), t, n=2)
    gone = event(6, "cancelled", t=t, cycle=0)
    return priced(
        both.model_copy(
            update={
                "status": p.OrderStatus.cancelled,
                "cancelled_at": at(t),
                "events": [*doc.events, gone],
            }
        )
    )


def test_cancelling_a_held_take_out_needs_no_pin() -> None:
    stored = _held()
    assert SyncFlag.permission_missing not in _flags(
        stored, _cancelled(stored, 5 * MIN), _push(5 * MIN)
    )


def test_cancelling_after_the_release_needs_the_pin() -> None:
    stored = _held()
    assert SyncFlag.permission_missing in _flags(
        stored, _cancelled(stored, FIRE + 1), _push(FIRE + 1)
    )


def test_cancelling_a_held_take_out_that_had_a_payment_needs_the_pin() -> None:
    stored = _held()
    paid = stored.model_copy(
        update={"payments": [payment(1, 100, t=60).model_copy(update={"reversal": reversal(70)})]}
    )
    once_paid = merge_order(stored, paid, _push(70)).document
    assert once_paid is not None
    assert SyncFlag.permission_missing in _flags(
        once_paid, _cancelled(once_paid, 5 * MIN), _push(5 * MIN)
    )


def test_the_corte_lists_a_held_void_marked_as_never_in_the_kitchen() -> None:
    stored = _held()
    held = merge_order(stored, _voided(stored, 5 * MIN), _push(5 * MIN)).document
    late = merge_order(stored, _voided(stored, FIRE + 1), _push(FIRE + 1)).document
    assert held is not None and late is not None
    [kept] = void_items([held])
    [cooked] = void_items([late])
    assert kept.kitchen_held is True and not kept.was_prepared
    assert cooked.kitchen_held is False


def test_a_mandar_ya_tapped_offline_before_the_void_reaches_the_server_late_and_flags_it() -> None:
    """Review round 1: the tablet with the printer taps "Mandar ya" at 3:00 while offline and
    prints the kitchen's ticket; another tablet voids the dish at 5:00 with no PIN. The void
    reached the server first, but once the "Mandar ya" arrives (at 8:00) the void is held for a
    manager, on that push and every later one."""
    stored = _held()
    voided = merge_order(stored, _voided(stored, 5 * MIN), _push(5 * MIN)).document
    assert voided is not None and SyncFlag.permission_missing not in voided.flags
    receipts = {BEER.id: at(5 * MIN)}
    fired = _fired(voided, 3 * MIN)
    assert SyncFlag.permission_missing in _flags(voided, fired, _push(8 * MIN, voids=receipts))
    after = merge_order(voided, fired, _push(8 * MIN, voids=receipts)).document
    assert after is not None
    later = _push(30 * MIN, voids=receipts, events={event(5, "kitchen_fired").id: at(8 * MIN)})
    assert SyncFlag.permission_missing in _flags(after, after, later)


def test_one_slow_tablet_that_voids_then_taps_mandar_ya_needs_no_pin() -> None:
    """Review round 2: a tablet 2 minutes slow voids at 5:00 (its stamp 3:00), the server stores
    it at 5:00, and a minute later the same tablet taps "Mandar ya" (its stamp 4:00, before the
    void's receipt by the server's clock, but after the void by the tablet's own)."""
    stored = _held()
    voided = merge_order(stored, _voided(stored, 3 * MIN), _push(5 * MIN, ahead=-2 * MIN)).document
    assert voided is not None and SyncFlag.permission_missing not in voided.flags
    receipts = {BEER.id: at(5 * MIN)}
    fired = _fired(voided, 4 * MIN)
    after = merge_order(voided, fired, _push(6 * MIN, ahead=-2 * MIN, voids=receipts)).document
    assert after is not None and SyncFlag.permission_missing not in after.flags
    later = _push(30 * MIN, voids=receipts, events={event(5, "kitchen_fired").id: at(6 * MIN)})
    assert SyncFlag.permission_missing not in _flags(after, after, later)


def test_a_void_is_judged_on_the_database_clock_that_later_pushes_read() -> None:
    """Review round 1: the API's clock says 14:59.9, the database stamps the void at 15:00.1.
    The push judges it on the stamp later pushes read (`receipts_at`), so the verdict does not
    change from one push to the next."""
    stored = _held()
    own = replace(_push(FIRE - 0.1), receipts_at=at(FIRE + 0.1))
    first = merge_order(stored, _voided(stored, FIRE - 1), own).document
    assert first is not None and SyncFlag.permission_missing in first.flags
    later = _push(FIRE + 60, voids={BEER.id: at(FIRE + 0.1)})
    assert SyncFlag.permission_missing in _flags(first, first, later)


def test_the_corte_never_labels_a_managers_void_held_whatever_the_tablet_clock() -> None:
    """Review round 1: a tablet 10 minutes slow stamps a void made after the release before the
    fire time; a manager's PIN allowed it, so the corte does not call it "never in the kitchen"."""
    stored = _held()
    slow = _voided(stored, FIRE + 60 - 10 * MIN, authorized_by=MANAGER)
    doc = merge_order(stored, slow, _push(FIRE + 60, ahead=-10 * MIN)).document
    assert doc is not None
    [item] = void_items([doc])
    assert item.kitchen_held is False
