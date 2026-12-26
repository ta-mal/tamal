"""#1580 (proposed, recommended default): a manager vouches for a kitchen event the server marked.

#1575 marks an event whose person the server could not prove (`OrderEvent.unproven`, set once).
An honest event can be marked too (a Cocina tablet offline past the PIN session window, a failed
session push), and the mark never changes. A manager clears it with an `event_vouched` event:
`data.event_id` names the marked event, `authorized_by` is the manager and the proof is of the
manager's PIN for this event (contract 5.7). It is a new fact, added by id; the marked event
keeps its mark. The vouch counts only when the server proved it and its `authorized_by` holds
`pos.void`; otherwise the server marks the vouch itself `unproven` (and flags the order), so it
clears nothing. Whatever the order of arrival, every device ends the same.

Also: a marked `served` no longer counts (`served_at`), unless vouched; and a push naming one
event id twice, one copy forged and one proven, marks the event (issue item 5).
"""

from collections.abc import Callable
from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    MANAGER,
    PROOF_KEYS,
    STAFF,
    WAITER,
    authorization,
    event,
    line,
    order,
    pin_session,
    uid,
)
from pydantic import JsonValue

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, allergy_checked_at, merge_order, served_at

COOK = CASHIER
DEVICE1 = UUID(int=21)
CHECKED = replace(CTX, proof_keys=PROOF_KEYS, staff=STAFF, menu_item_ids=ITEMS)
KITCHEN = replace(
    CHECKED,
    device_id=DEVICE0,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, COOK, t=0)],
)
"""The Cocina tablet: the waiter and the cook typed their PINs on it."""
MODIFIED = replace(
    CHECKED, device_id=DEVICE1, pin_sessions=[pin_session(3, WAITER, t=0, device_id=DEVICE1)]
)
"""Another tablet, where only the waiter typed a PIN."""
PEANUT = p.LineAllergy(allergens=[Allergen.peanut])
DISH = uid(2, 1)
BASE = order([line(1).model_copy(update={"allergy": PEANUT})], events=[event(1, "sent", t=10)])


def _kitchen(n: int, kind: str, *, t: float, device: int = 0, by: UUID = COOK) -> p.OrderEvent:
    data: dict[str, JsonValue] = {"line_ids": [str(DISH)]}
    if kind != "served":
        data["station_id"] = str(UUID(int=40))
    return event(n, kind, t=t, device=device, by=by).model_copy(update={"data": data})


def _vouch(
    n: int,
    target: UUID,
    *,
    t: float,
    by: UUID = COOK,
    manager: UUID | None = MANAGER,
    device: int = 0,
    signed_on: UUID = DEVICE0,
) -> p.OrderEvent:
    """A manager's vouch typed on device `device`; the proof is made on `signed_on`."""
    vouch = event(n, "event_vouched", t=t, device=device, by=by, authorized_by=manager)
    proof = (
        None
        if manager is None
        else authorization(
            manager,
            "event",
            vouch.id,
            t=t,
            device_id=signed_on,
            event_kind="event_vouched",
            order_id=BASE.id,
            cycle=0,
        )
    )
    return vouch.model_copy(
        update={"data": {"event_id": str(target), "cycle": 0}, "authorization_proof": proof}
    )


def _with(*events: p.OrderEvent) -> p.Order:
    return BASE.model_copy(update={"events": [*BASE.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order, ctx: PushContext) -> p.Order:
    merged = merge_order(stored, pushed, ctx)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.document is not None
    return merged.document


def _mark(document: p.Order, event_id: UUID) -> bool:
    (found,) = [e for e in document.events if e.id == event_id]
    return found.unproven


def _forged_then(vouch: p.OrderEvent, ctx: PushContext = KITCHEN) -> p.Order:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    stored = _merged(None, _with(forged), MODIFIED)
    return _merged(stored, stored.model_copy(update={"events": [*stored.events, vouch]}), ctx)


def test_a_managers_vouch_makes_a_marked_revisado_count_and_keeps_its_mark() -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    vouch = _vouch(6, forged.id, t=30)
    document = _forged_then(vouch)
    assert _mark(document, forged.id) is True, "the mark is set once; the vouch is a new fact"
    assert _mark(document, vouch.id) is False
    assert allergy_checked_at(document, staff=STAFF) == {DISH: forged.at}


@pytest.mark.parametrize(
    "spelling",
    [str.upper, lambda s: "{" + s + "}", lambda s: s.replace("-", "")],
    ids=["upper", "braces", "no-hyphens"],
)
def test_a_vouch_naming_its_event_in_another_spelling_counts_nowhere(
    spelling: Callable[[str], str],
) -> None:
    """A tablet compares `data.event_id` as written; the server reads only that form too."""
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    vouch = _vouch(6, forged.id, t=30)
    odd = vouch.model_copy(update={"data": {"event_id": spelling(str(forged.id)), "cycle": 0}})
    document = _forged_then(odd)
    assert allergy_checked_at(document, staff=STAFF) == {}


@pytest.mark.parametrize(
    "manager",
    [None, WAITER, CASHIER],
    ids=["no-authorizer", "waiter-authorizer", "cashier-authorizer"],
)
def test_a_vouch_without_a_pos_void_authorizer_is_marked_and_flagged(manager: UUID | None) -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    vouch = _vouch(6, forged.id, t=30, manager=manager)
    document = _forged_then(vouch)
    assert vouch.id in {e.id for e in document.events}, "stored, never refused"
    assert _mark(document, vouch.id) is True
    assert SyncFlag.permission_missing in document.flags
    assert allergy_checked_at(document, staff=STAFF) == {}


def test_a_vouch_a_modified_tablet_forges_is_marked() -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    # In the waiter's name, the manager's proof made for another device: no proof checks.
    vouch = _vouch(6, forged.id, t=30, by=WAITER, device=1, signed_on=DEVICE0)
    document = _forged_then(vouch, MODIFIED)
    assert _mark(document, vouch.id) is True
    assert allergy_checked_at(document, staff=STAFF) == {}


def test_a_device_cannot_clear_a_vouchs_mark() -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    vouch = _vouch(6, forged.id, t=30, manager=WAITER)
    stored = _forged_then(vouch)
    cleared = [e.model_copy(update={"unproven": False}) for e in stored.events]
    again = _merged(stored, stored.model_copy(update={"events": cleared, "flags": []}), KITCHEN)
    assert _mark(again, vouch.id) is True
    assert _mark(again, forged.id) is True
    assert allergy_checked_at(again, staff=STAFF) == {}


@pytest.mark.parametrize("first", ["forged", "vouch"])
def test_either_order_of_arrival_ends_the_same(first: str) -> None:
    forged = _kitchen(5, "kitchen_ready", t=20, device=1)
    check = _kitchen(7, "allergy_checked", t=21, device=1)
    vouch = _vouch(6, check.id, t=30)
    arrivals = [(_with(forged, check), MODIFIED), (_with(vouch), KITCHEN)]
    if first == "vouch":
        arrivals.reverse()
    stored: p.Order | None = None
    for pushed, ctx in arrivals:
        stored = _merged(stored, pushed, ctx)
    assert stored is not None
    marks = {e.id: e.unproven for e in stored.events if e.kind.value != "sent"}
    assert marks == {forged.id: True, check.id: True, vouch.id: False}
    assert allergy_checked_at(stored, staff=STAFF) == {DISH: check.at}


def test_a_marked_served_does_not_count_until_vouched() -> None:
    # In the cashier's name on a tablet where only the waiter typed a PIN: marked.
    forged = _kitchen(5, "served", t=20, device=1, by=COOK)
    stored = _merged(None, _with(forged), MODIFIED)
    assert _mark(stored, forged.id) is True
    assert served_at(stored) == {}
    vouch = _vouch(6, forged.id, t=30)
    vouched = _merged(
        stored, stored.model_copy(update={"events": [*stored.events, vouch]}), KITCHEN
    )
    assert served_at(vouched) == {DISH: forged.at}
    # A served the server proved counts as before.
    honest = _kitchen(8, "served", t=40, device=1, by=WAITER)
    proven = _merged(None, _with(honest), MODIFIED)
    assert served_at(proven) == {DISH: honest.at}


def test_one_event_id_named_twice_forged_once_is_marked() -> None:
    honest = _kitchen(5, "kitchen_ready", t=20, device=1, by=WAITER)
    forged = honest.model_copy(update={"by": COOK})
    for pushed in (_with(honest, forged), _with(forged, honest)):
        document = _merged(None, pushed, MODIFIED)
        assert _mark(document, honest.id) is True
