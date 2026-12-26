"""#1575 (proposed): a kitchen event counts only when the server proved its person.

Every tablet has every cook's id, so a modified tablet can push a "Revisado" (`allergy_checked`)
or a "Listo" (`kitchen_ready`) with `by` set to a real cook who never typed a PIN on it. The
server stores it like everything else (never refused) and flags the order `identity_unverified`,
as before, and now also marks that very event `unproven` when it first receives it. The mark is
the server's: what a device sends is ignored, and it never changes once the event is stored, so
two devices in either order of arrival end with the same events and the same answer.
`allergy_checked_at` skips an unproven event, as the tablets do.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import (
    CASHIER,
    CTX,
    DEVICE0,
    ITEMS,
    PROOF_KEYS,
    STAFF,
    WAITER,
    event,
    line,
    order,
    pin_session,
    uid,
)

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import PushContext, allergy_checked_at, merge_order

COOK = CASHIER
"""A real cook of the staff list (a cashier holds `pos.kitchen`), with a PIN."""
DEVICE1 = UUID(int=21)
CHECKED = replace(CTX, proof_keys=PROOF_KEYS, staff=STAFF, menu_item_ids=ITEMS)
KITCHEN = replace(
    CHECKED,
    device_id=DEVICE0,
    pin_sessions=[pin_session(1, WAITER, t=0), pin_session(2, COOK, t=0)],
)
"""The Cocina tablet: the waiter opened the order on it and the cook typed her PIN on it."""
MODIFIED = replace(
    CHECKED, device_id=DEVICE1, pin_sessions=[pin_session(3, WAITER, t=0, device_id=DEVICE1)]
)
"""Another tablet, where only the waiter typed a PIN: it pushes events in the cook's name."""
KINDS = ["allergy_checked", "kitchen_ready"]
PEANUT = p.LineAllergy(allergens=[Allergen.peanut])
DISH = uid(2, 1)
BASE = order([line(1).model_copy(update={"allergy": PEANUT})], events=[event(1, "sent", t=10)])


def _kitchen(n: int, kind: str, *, t: float, device: int = 0) -> p.OrderEvent:
    data = {"station_id": str(UUID(int=40)), "line_ids": [str(DISH)]}
    return event(n, kind, t=t, device=device, by=COOK).model_copy(update={"data": data})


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


@pytest.mark.parametrize("kind", KINDS)
def test_a_forged_cooks_event_is_stored_flagged_and_marked(kind: str) -> None:
    forged = _kitchen(5, kind, t=20, device=1)
    document = _merged(None, _with(forged), MODIFIED)
    assert forged.id in {e.id for e in document.events}, "stored, never refused"
    assert SyncFlag.identity_unverified in document.flags
    assert _mark(document, forged.id) is True
    # Everything the waiter did on that tablet stands: only the forged event is marked.
    assert [e.id for e in document.events if e.unproven] == [forged.id]


def test_a_forged_revisado_does_not_check_the_dish() -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    document = _merged(None, _with(forged), MODIFIED)
    assert allergy_checked_at(document, staff=STAFF) == {}


@pytest.mark.parametrize("kind", KINDS)
def test_an_honest_cooks_event_still_counts(kind: str) -> None:
    honest = _kitchen(5, kind, t=20)
    document = _merged(None, _with(honest), KITCHEN)
    assert _mark(document, honest.id) is False
    assert SyncFlag.identity_unverified not in document.flags
    if kind == "allergy_checked":
        assert allergy_checked_at(document, staff=STAFF) == {DISH: honest.at}


def test_a_device_cannot_set_or_clear_the_mark() -> None:
    honest = _kitchen(5, "allergy_checked", t=20).model_copy(update={"unproven": True})
    forged = _kitchen(6, "allergy_checked", t=21, device=1).model_copy(update={"unproven": False})
    assert _mark(_merged(None, _with(honest), KITCHEN), honest.id) is False
    assert _mark(_merged(None, _with(forged), MODIFIED), forged.id) is True


def test_the_mark_is_set_once_when_the_event_first_arrives() -> None:
    forged = _kitchen(5, "allergy_checked", t=20, device=1)
    stored = _merged(None, _with(forged), MODIFIED)
    # The Cocina tablet pulls it and pushes it back, now with the cook in session there: the
    # server answers for what it received first, so the event stays marked and still does not
    # check the dish.
    again = _merged(stored, stored.model_copy(update={"flags": []}), KITCHEN)
    assert _mark(again, forged.id) is True
    assert allergy_checked_at(again, staff=STAFF) == {}
    # And an honest event a modified tablet pushes back later stays unmarked.
    honest = _kitchen(6, "allergy_checked", t=22)
    kept = _merged(None, _with(honest), KITCHEN)
    later = _merged(kept, kept, MODIFIED)
    assert _mark(later, honest.id) is False


@pytest.mark.parametrize("first", ["kitchen", "modified"])
def test_two_devices_in_either_order_end_the_same(first: str) -> None:
    honest_ready = _kitchen(5, "kitchen_ready", t=20)
    forged_check = _kitchen(6, "allergy_checked", t=21, device=1)
    arrivals = [(_with(honest_ready), KITCHEN), (_with(forged_check), MODIFIED)]
    if first == "modified":
        arrivals.reverse()
    stored: p.Order | None = None
    for pushed, ctx in arrivals:
        stored = _merged(stored, pushed, ctx)
    assert stored is not None
    marks = {e.id: e.unproven for e in stored.events if e.kind.value in KINDS}
    assert marks == {honest_ready.id: False, forged_check.id: True}
    assert allergy_checked_at(stored, staff=STAFF) == {}
