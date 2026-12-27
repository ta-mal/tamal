"""#1649 (proposed, recommended default "para-cuando"): a take-out for later is held from the
kitchen and fires `KITCHEN_LEAD_MINUTES` before its pickup, on the server's clock.

Every clock here is fixed (`at(seconds)` from `T0`). A push carries the device's clock
(`PushContext.sent_at`) and the server's (`received_at`); the server puts `pickup_at` on its own
clock with the difference, so a fast, slow or offline tablet gets the same fire time.
"""

import datetime as dt
import itertools
import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, STAFF, at, edit, event, line, order

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import KITCHEN_LEAD_MINUTES, SyncFlag
from tamal_contracts.sync import EARLIEST_INSTANT, LAST_INSTANT
from tamal_pos_core import merge_order
from tamal_pos_core.pickup import KITCHEN_LEAD, fire_at, held_from_kitchen

COOK = UUID(int=15)
MIN = 60.0


def _push(t_server: float, *, tablet_ahead: float = 0) -> Any:
    """A push the server received at second `t_server`, from a tablet whose clock is
    `tablet_ahead` seconds ahead of the server's (negative: behind)."""
    return replace(CTX, received_at=at(t_server), sent_at=at(t_server + tablet_ahead))


def _takeout(pickup_in_min: float | None, *, set_at: float = 0, tablet_ahead: float = 0) -> p.Order:
    """A sent take-out whose cashier tapped a pickup chip at server second `set_at`, on a tablet
    `tablet_ahead` seconds off: what the tablet writes is on its own clock."""
    base = order(
        [line(1, t=0).model_copy(update={"sent_at": at(1)})],
        events=[event(1, "sent", t=1)],
        channel=p.OrderChannel.takeout,
    )
    if pickup_in_min is None:
        return base
    tablet_now = set_at + tablet_ahead
    return edit(base, tablet_now, pickup_at=at(tablet_now + pickup_in_min * MIN))


def test_the_lead_is_one_constant_of_15_minutes() -> None:
    assert KITCHEN_LEAD_MINUTES == 15
    assert dt.timedelta(minutes=15) == KITCHEN_LEAD


def test_a_later_order_is_held_then_fires_at_server_time_less_the_lead() -> None:
    merged = merge_order(None, _takeout(30), _push(10)).document
    assert merged is not None
    assert merged.pickup_due_at == at(30 * MIN)
    assert fire_at(merged) == at(15 * MIN)
    assert held_from_kitchen(merged, at(15 * MIN - 1))
    assert not held_from_kitchen(merged, at(15 * MIN))


@pytest.mark.parametrize("ahead", [-600.0, 0.0, 600.0, 3 * 3600.0])
def test_a_fast_or_slow_tablet_clock_does_not_move_the_fire_time(ahead: float) -> None:
    pushed = _takeout(30, tablet_ahead=ahead)
    merged = merge_order(None, pushed, _push(10, tablet_ahead=ahead)).document
    assert merged is not None
    assert merged.pickup_at == at(30 * MIN + ahead)  # stored as the tablet wrote it
    assert merged.pickup_due_at == at(30 * MIN)
    assert fire_at(merged) == at(15 * MIN)


@pytest.mark.parametrize(
    "sent_at",
    [
        dt.datetime(9999, 12, 31, 23, 59, tzinfo=dt.UTC),
        dt.datetime(1, 1, 1, tzinfo=dt.UTC),
        dt.datetime(4100, 1, 1, tzinfo=dt.UTC),
    ],
)
def test_a_hostile_push_clock_never_breaks_the_push(sent_at: dt.datetime) -> None:
    """Security review r1: `PushRequest.sent_at` has no bounds; the server's reading of the
    pickup stays inside the calendar and the order is stored, never refused."""
    ctx = replace(CTX, received_at=at(10), sent_at=sent_at)
    result = merge_order(None, _takeout(30), ctx)
    assert result.document is not None
    due = result.document.pickup_due_at
    assert due is not None and EARLIEST_INSTANT <= due <= LAST_INSTANT


def test_a_dine_in_order_is_never_held() -> None:
    """Security review r1: only a take-out is held, so a pickup time on a table's order (a
    broken or hostile tablet) never hides its tickets from the kitchen."""
    table = edit(_takeout(30), 5, channel=p.OrderChannel.dine_in)
    merged = merge_order(None, table, _push(10)).document
    assert merged is not None and merged.pickup_due_at is not None
    assert not held_from_kitchen(merged, at(0))


def test_what_a_device_writes_in_pickup_due_at_is_ignored() -> None:
    forged = _takeout(30).model_copy(update={"pickup_due_at": at(0)})
    merged = merge_order(None, forged, _push(10)).document
    assert merged is not None and merged.pickup_due_at == at(30 * MIN)


def test_mandar_ya_fires_it_early() -> None:
    held = merge_order(None, _takeout(30), _push(10)).document
    assert held is not None and held_from_kitchen(held, at(5 * MIN))
    fired = held.model_copy(update={"events": [*held.events, event(2, "kitchen_fired", t=5 * MIN)]})
    merged = merge_order(held, fired, _push(5 * MIN)).document
    assert merged is not None
    assert not held_from_kitchen(merged, at(5 * MIN))
    assert merged.pickup_at == held.pickup_at  # "Recoge" still says when the guest comes


def test_mandar_ya_is_a_sale_act_a_cook_without_pos_sell_is_flagged() -> None:
    known = replace(_push(10), staff={**STAFF, COOK: ROLE_PERMISSIONS[Role.kitchen]})
    base = _takeout(30)
    by_waiter = base.model_copy(update={"events": [*base.events, event(2, "kitchen_fired")]})
    cook_fired = event(3, "kitchen_fired", by=COOK)
    by_cook = base.model_copy(update={"events": [*base.events, cook_fired]})
    waiter_doc = merge_order(None, by_waiter, known).document
    cook_doc = merge_order(None, by_cook, known).document
    assert waiter_doc is not None and cook_doc is not None
    assert SyncFlag.permission_missing not in waiter_doc.flags
    assert SyncFlag.permission_missing in cook_doc.flags
    assert not held_from_kitchen(cook_doc, at(0))  # stored and counted, never refused


def test_changing_the_pickup_time_moves_the_fire_time_by_that_push() -> None:
    first = merge_order(None, _takeout(30), _push(10)).document
    assert first is not None
    # Five minutes later, on a tablet 2 minutes behind, the guest calls back: 45 minutes from now.
    later = edit(first, 5 * MIN - 120, pickup_at=at(5 * MIN - 120 + 45 * MIN))
    merged = merge_order(first, later, _push(5 * MIN, tablet_ahead=-120)).document
    assert merged is not None
    assert merged.pickup_due_at == at(50 * MIN)
    assert fire_at(merged) == at(35 * MIN)
    # Back to "Ahora": nothing holds it.
    now = edit(merged, 6 * MIN, pickup_at=None)
    cleared = merge_order(merged, now, _push(6 * MIN)).document
    assert cleared is not None and cleared.pickup_due_at is None
    assert cleared.changed_at.pickup == at(6 * MIN)
    assert not held_from_kitchen(cleared, at(6 * MIN))


def test_the_same_change_pushed_again_by_another_device_keeps_its_due_time() -> None:
    first = merge_order(None, _takeout(30), _push(10)).document
    assert first is not None
    # Another tablet, 20 minutes fast, pulled it and pushes it back with a note of its own.
    other = edit(first, 20 * MIN + 2 * MIN, note="sin cebolla")
    merged = merge_order(first, other, _push(2 * MIN, tablet_ahead=20 * MIN)).document
    assert merged is not None and merged.pickup_due_at == at(30 * MIN)


def test_an_offline_order_past_its_fire_time_fires_on_sync() -> None:
    # Set at second 0 for 30 minutes; the tablet comes back online an hour later.
    pushed = _takeout(30, set_at=0)
    offline = merge_order(None, pushed, _push(60 * MIN)).document
    assert offline is not None
    assert offline.pickup_due_at == at(30 * MIN)
    assert not held_from_kitchen(offline, at(60 * MIN))


def test_before_the_server_answers_the_tablet_keeps_it_held() -> None:
    local = _takeout(30)  # the tablet's own copy: no `pickup_due_at` yet
    assert local.pickup_due_at is None
    assert held_from_kitchen(local, at(10 * 3600))


def test_ahora_is_never_held() -> None:
    merged = merge_order(None, _takeout(None), _push(10)).document
    assert merged is not None and merged.pickup_due_at is None
    assert not held_from_kitchen(merged, at(0))


def test_two_devices_in_any_order_end_the_same() -> None:
    base = merge_order(None, _takeout(None), _push(10)).document
    assert base is not None
    # Device A (3 minutes fast) sets 30 minutes at second 60; device B (5 minutes slow) sets 45
    # minutes at second 90 and taps "Mandar ya" at 100; A then changes the note at 120.
    a = edit(base, 60 + 180, pickup_at=at(60 + 180 + 30 * MIN))
    a = edit(a, 120 + 180, note="paga con tarjeta")
    b = edit(base, 90 - 300, pickup_at=at(90 - 300 + 45 * MIN))
    b = b.model_copy(update={"events": [*b.events, event(9, "kitchen_fired", t=100, device=1)]})
    pushes = [(a, _push(130, tablet_ahead=180)), (b, _push(140, tablet_ahead=-300))]
    results = []
    for arrival in itertools.permutations(pushes):
        stored: p.Order | None = base
        for doc, ctx in arrival:
            stored = merge_order(stored, doc, ctx).document
        assert stored is not None
        results.append(stored)
    first, second = results
    assert first == second
    # A's clock is later (60 + 180 > 90 - 300): its 30 minutes stand, worked out by its own push.
    assert first.pickup_due_at == at(60 + 30 * MIN)
    assert first.note == "paga con tarjeta"
    assert not held_from_kitchen(first, at(150))  # B's "Mandar ya" stands


VECTORS = Path(__file__).parent / "vectors/pickup.json"
SPEC: dict[str, Any] = json.loads(VECTORS.read_text())


def test_the_vectors_use_the_contract_lead() -> None:
    assert SPEC["lead_minutes"] == KITCHEN_LEAD_MINUTES


@pytest.mark.parametrize("case", SPEC["cases"], ids=lambda c: c["name"])
def test_held_and_fire_time_are_the_vectors(case: dict[str, Any]) -> None:
    doc = _takeout(None).model_copy(
        update={
            "channel": p.OrderChannel(case["order"].get("channel", "takeout")),
            "pickup_at": _instant(case["order"]["pickup_at"]),
            "pickup_due_at": _instant(case["order"]["pickup_due_at"]),
            "events": [
                *_takeout(None).events,
                *(
                    event(10 + n, kind, t=0)
                    for n, kind in enumerate(case["order"].get("events", []))
                ),
            ],
        }
    )
    now = _instant(case["now"])
    assert now is not None
    assert held_from_kitchen(doc, now) is case["expect"]["held"]
    assert fire_at(doc) == _instant(case["expect"]["fire_at"])


def _instant(text: str | None) -> dt.datetime | None:
    return None if text is None else dt.datetime.fromisoformat(text)
