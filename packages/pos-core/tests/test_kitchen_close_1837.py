"""#1837 (proposed, recommended default "ultima-llamada"): the kitchen's last call and its close.

The kitchen mark is one changeable fact of the location with its own clock: the latest stands in
any order of arrival (the shared vectors `packages/api-contracts/vectors/kitchen_state.json`, which
the database, the mock and the tablet run too). What holds now is worked out from the standing
mark and the server's clock: a last call closes the kitchen by itself at its time.

After the close, a dish for a kitchen station that the server first learns was sent flags the
order `kitchen_closed_sent`, never refused, whatever the tablet's clock says (an offline dish sent
before the close included), unless a counted `kitchen_closed_allowed` event names it (a manager's
PIN, proven, whose person holds `pos.sold_out`). A bar's dish still goes.
"""

import datetime as dt
import itertools
import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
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
    event,
    line,
    order,
    pin_session,
    uid,
)

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.catalog import StationKind
from tamal_contracts.kitchen import KitchenState
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import Merged, PushContext, merge_order
from tamal_pos_core.flags import SELLING_EVENTS, STICKY
from tamal_pos_core.kitchen import (
    KitchenMark,
    allowed_lines,
    kitchen_mark_stands,
    kitchen_status,
    needs_manager_pin,
    settle_kitchen,
)

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/kitchen_state.json").read_text()
)


def _mark(raw: dict[str, Any] | None) -> KitchenMark | None:
    if raw is None:
        return None
    by = raw["by"]
    return KitchenMark(
        KitchenState(raw["state"]),
        dt.datetime.fromisoformat(raw["at"]),
        raw["minutes"],
        None if by is None else UUID(by),
    )


def _at(raw: str | None) -> dt.datetime | None:
    return None if raw is None else dt.datetime.fromisoformat(raw)


@pytest.mark.parametrize("case", VECTORS["orders"], ids=lambda c: c["name"])
def test_kitchen_marks_from_several_devices_end_the_same_in_every_order(
    case: dict[str, Any],
) -> None:
    marks = [m for m in (_mark(raw) for raw in case["marks"]) if m is not None]
    for arrival in itertools.permutations(marks):
        assert settle_kitchen(None, arrival) == _mark(case["ends"]), arrival


@pytest.mark.parametrize("case", VECTORS["status"], ids=lambda c: c["name"])
def test_what_holds_now_by_the_servers_clock(case: dict[str, Any]) -> None:
    now = dt.datetime.fromisoformat(case["now"])
    status, closes_at = kitchen_status(_mark(case["mark"]), _at(case["ends_at"]), now)
    assert (status.value, closes_at) == (case["status"], _at(case["closes_at"]))


@pytest.mark.parametrize("case", VECTORS["needs_pin"], ids=lambda c: c["name"])
def test_which_dishes_need_a_managers_pin(case: dict[str, Any]) -> None:
    kinds = [None if k == "unknown" else StationKind(k) for k in case["stations"]]
    assert needs_manager_pin(KitchenState(case["status"]), kinds) is case["needs_pin"]


def test_the_same_mark_twice_stands_again() -> None:
    mark = KitchenMark(KitchenState.closed, at(0), None, None)
    assert kitchen_mark_stands(mark, mark)


def test_a_fixed_server_clock_closes_the_kitchen_at_the_time_with_nobody_tapping() -> None:
    """With the server's clock pinned, the last call reads "last call" one second before its time
    and "closed" at it; nothing is written at the closing time."""
    last_call = KitchenMark(KitchenState.last_call, at(0), 15, None)
    ends = at(6 * 3600)
    assert kitchen_status(last_call, ends, at(15 * 60 - 1))[0] is KitchenState.last_call
    assert kitchen_status(last_call, ends, at(15 * 60)) == (KitchenState.closed, at(15 * 60))


# The push: the flag `kitchen_closed_sent`.

BAR, GRILL = UUID(int=41), UUID(int=42)
STATIONS = {BAR: StationKind.bar, GRILL: StationKind.kitchen}
CLOSED = replace(CTX, kitchen_closed=True, station_kinds=STATIONS)
OPEN = replace(CTX, kitchen_closed=False, station_kinds=STATIONS)


def _sent(n: int, t: float, *, station: UUID | None = GRILL) -> p.OrderLine:
    return line(n, 12000, t=t).model_copy(update={"sent_at": at(t), "station_id": station})


def _pushed(
    document: p.Order, ctx: PushContext = CLOSED, stored: p.Order | None = None
) -> Merged[p.Order]:
    merged = merge_order(stored, document, ctx)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged


def _allowed(
    n: int, lines: list[UUID], *, t: float, authorized_by: UUID | None = MANAGER
) -> p.OrderEvent:
    data: dict[str, Any] = {"line_ids": [str(x) for x in lines], "cycle": 0}
    return event(n, "kitchen_closed_allowed", t=t, authorized_by=authorized_by).model_copy(
        update={"data": data}
    )


def test_a_kitchen_dish_sent_after_the_close_is_stored_and_flagged() -> None:
    merged = _pushed(order([_sent(1, 120)]))
    assert merged.result.outcome is PushOutcome.applied
    assert merged.document is not None and [x.id for x in merged.document.lines] == [uid(2, 1)]
    assert merged.result.flags == [SyncFlag.kitchen_closed_sent]


def test_an_offline_dish_sent_before_the_close_that_arrives_after_it_is_flagged_not_refused() -> (
    None
):
    """The tablet's clock says the dish went at second 10, before the close: the server reads
    only its own clock (closed as the push arrives), keeps the sale and flags it."""
    merged = _pushed(order([_sent(1, 10)]))
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.kitchen_closed_sent]


def test_a_bar_dish_still_goes_after_the_close() -> None:
    assert _pushed(order([_sent(1, 120, station=BAR)])).result.flags == []


def test_a_dish_with_no_station_counts_as_kitchen() -> None:
    flags = _pushed(order([_sent(1, 120, station=None)])).result.flags
    assert flags == [SyncFlag.kitchen_closed_sent]


def test_a_bar_dish_with_a_part_for_the_kitchen_needs_the_pin() -> None:
    part = p.LineModifier(
        group_id=UUID(int=60), option_id=UUID(int=61), name="Alitas", station_id=GRILL
    )
    combo = _sent(1, 120, station=BAR).model_copy(update={"modifiers": [part]})
    assert _pushed(order([combo])).result.flags == [SyncFlag.kitchen_closed_sent]


def test_nothing_is_flagged_while_the_kitchen_is_open_or_in_last_call() -> None:
    assert _pushed(order([_sent(1, 120)]), OPEN).result.flags == []


def test_an_unsent_draft_raises_nothing_until_it_is_sent() -> None:
    draft = line(1, 12000, t=90).model_copy(update={"station_id": GRILL})
    first = _pushed(order([draft]))
    assert first.result.flags == []
    then = _pushed(order([_sent(1, 120)], t=120), stored=first.document)
    assert then.result.flags == [SyncFlag.kitchen_closed_sent]


def test_a_dish_the_server_held_as_sent_before_the_close_is_not_flagged() -> None:
    before = _pushed(order([_sent(1, 10)]), OPEN).document
    again = _pushed(order([_sent(1, 10)], t=200), stored=before)
    assert again.result.flags == []


def test_the_flag_stays_after_the_kitchen_reopens() -> None:
    assert SyncFlag.kitchen_closed_sent in STICKY
    first = _pushed(order([_sent(1, 120)]))
    later = order([_sent(1, 120), _sent(2, 300)], t=300)
    assert _pushed(later, OPEN, first.document).result.flags == [SyncFlag.kitchen_closed_sent]


def test_a_managers_allowance_lets_the_named_dish_through() -> None:
    allowed = _allowed(1, [uid(2, 1)], t=120)
    flags = _pushed(order([_sent(1, 120)], events=[allowed])).result.flags
    assert flags == []


def test_an_allowance_lets_through_only_the_dishes_it_names() -> None:
    allowed = _allowed(1, [uid(2, 1)], t=120)
    document = order([_sent(1, 120), _sent(2, 120)], events=[allowed])
    assert _pushed(document).result.flags == [SyncFlag.kitchen_closed_sent]


def test_the_waiters_allowance_is_selling() -> None:
    assert p.OrderEventKind.kitchen_closed_allowed in SELLING_EVENTS


# Proven by the server: the allowance's proof and its manager's `pos.sold_out`.

CHECKED = replace(
    CLOSED,
    proof_keys=PROOF_KEYS,
    staff=STAFF,
    menu_item_ids=ITEMS,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, MANAGER, t=0)],
)
ORDER_ID = uid(9, 1)


def _proven_allowance(
    n: int,
    lines: list[UUID],
    *,
    t: float,
    who: UUID = MANAGER,
    signed: list[UUID] | None = None,
) -> p.OrderEvent:
    """A manager's allowance whose proof signs the lines it names (or `signed`, as a proof made
    for other dishes)."""
    allowed = _allowed(n, lines, t=t, authorized_by=who)
    message = pin.kitchen_allowed_authorization_message(
        who,
        DEVICE0,
        allowed.id,
        at(t),
        order_id=ORDER_ID,
        cycle=0,
        line_ids=lines if signed is None else signed,
    )
    return allowed.model_copy(update={"authorization_proof": pin.prove(PROOF_KEYS[who], message)})


def _order_with(allowed: p.OrderEvent) -> p.Order:
    document = order([_sent(1, 120)], events=[allowed])
    assert document.id == ORDER_ID
    return document


def test_a_proven_managers_allowance_lets_the_dish_through() -> None:
    merged = _pushed(_order_with(_proven_allowance(1, [uid(2, 1)], t=120)), CHECKED)
    assert merged.result.flags == []


def test_a_forged_allowance_lets_nothing_through() -> None:
    forged = _allowed(1, [uid(2, 1)], t=120).model_copy(update={"authorization_proof": "AAAA"})
    merged = _pushed(_order_with(forged), CHECKED)
    assert SyncFlag.kitchen_closed_sent in merged.result.flags
    assert merged.document is not None and merged.document.events[0].unproven


def test_an_allowance_with_no_manager_lets_nothing_through() -> None:
    merged = _pushed(_order_with(_allowed(1, [uid(2, 1)], t=120, authorized_by=None)), CHECKED)
    assert SyncFlag.kitchen_closed_sent in merged.result.flags


def test_an_allowance_by_someone_without_pos_sold_out_lets_nothing_through() -> None:
    """A waiter's own real PIN, proven, still lets nothing through: a waiter may not close or
    reopen the kitchen, so she may not let a dish past it either."""
    assert Permission.pos_sold_out not in ROLE_PERMISSIONS[Role.waiter]
    merged = _pushed(_order_with(_proven_allowance(1, [uid(2, 1)], t=120, who=WAITER)), CHECKED)
    assert SyncFlag.kitchen_closed_sent in merged.result.flags
    assert merged.document is not None and merged.document.events[0].unproven


def test_a_managers_pin_for_one_dish_lets_no_other_dish_through() -> None:
    """The proof signs the dishes it lets through: a tablet that lists more lines than the
    manager's PIN was typed for gets the event marked unproven, and the dish flagged."""
    widened = _proven_allowance(1, [uid(2, 1)], t=120, signed=[uid(2, 2)])
    merged = _pushed(_order_with(widened), CHECKED)
    assert SyncFlag.kitchen_closed_sent in merged.result.flags
    assert merged.document is not None and merged.document.events[0].unproven


def test_a_proof_moved_to_another_cycle_or_device_lets_nothing_through() -> None:
    """The proof signs the order's cycle and the device that pushes it: the same allowance in
    another cycle, or pushed by another device, does not check."""
    proven = _proven_allowance(1, [uid(2, 1)], t=120)
    other_cycle = proven.model_copy(update={"data": {**proven.data, "cycle": 1}})
    other_device = replace(CHECKED, device_id=uid(7, 9))
    for moved, ctx in ((other_cycle, CHECKED), (proven, other_device)):
        merged = _pushed(_order_with(moved), ctx)
        assert SyncFlag.kitchen_closed_sent in merged.result.flags
        assert merged.document is not None and merged.document.events[0].unproven


def test_the_plain_event_proof_no_longer_lets_a_dish_past_a_closed_kitchen() -> None:
    """A v3 event proof signs no dishes, so it does not check for this kind: the event is kept,
    marked unproven, and the dish flagged, never refused."""
    allowed = _allowed(1, [uid(2, 1)], t=120)
    proof = authorization(
        MANAGER,
        "event",
        allowed.id,
        t=120,
        device_id=DEVICE0,
        event_kind="kitchen_closed_allowed",
        order_id=ORDER_ID,
        cycle=0,
    )
    merged = _pushed(
        _order_with(allowed.model_copy(update={"authorization_proof": proof})), CHECKED
    )
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.kitchen_closed_sent in merged.result.flags
    assert merged.document is not None and merged.document.events[0].unproven


@pytest.mark.parametrize(
    "spelling",
    [
        "{" + str(uid(2, 1)) + "}",
        uid(2, 1).urn,
        uid(2, 1).hex,
        str(uid(2, 1)).upper(),
    ],
    ids=["braces", "urn", "no_hyphens", "upper_case"],
)
def test_a_line_id_not_in_its_canonical_form_lets_nothing_through(spelling: str) -> None:
    """Only the canonical text of an id counts, as the tablet reads it (`kitchenAllowed.ts`):
    the server and the tablet never disagree on which dish an allowance names."""
    allowed = _allowed(1, [uid(2, 1)], t=120).model_copy(
        update={"data": {"line_ids": [spelling], "cycle": 0}}
    )
    assert allowed_lines(order([_sent(1, 120)], events=[allowed])) == frozenset()
    # (a spelling the server's data rules redact also flags `reference_redacted`)
    assert (
        SyncFlag.kitchen_closed_sent
        in _pushed(order([_sent(1, 120)], events=[allowed])).result.flags
    )


def test_the_allowance_message_signs_the_lines_in_the_events_order() -> None:
    one, two = uid(2, 1), uid(2, 2)
    message = pin.kitchen_allowed_authorization_message(
        MANAGER, DEVICE0, uid(5, 1), at(120), order_id=ORDER_ID, cycle=3, line_ids=[one, two]
    )
    assert message.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v4",
        str(MANAGER),
        str(DEVICE0),
        "kitchen_allowed",
        str(uid(5, 1)),
        str(pin.instant_ms(at(120))),
        str(ORDER_ID),
        "3",
        f"{one},{two}",
    ]
    with pytest.raises(ValueError):
        pin.kitchen_allowed_authorization_message(
            MANAGER, DEVICE0, uid(5, 1), at(120), order_id=ORDER_ID, cycle=0, line_ids=[]
        )
    with pytest.raises(ValueError):
        pin.authorization_message(MANAGER, DEVICE0, "kitchen_allowed", uid(5, 1), at(120))
