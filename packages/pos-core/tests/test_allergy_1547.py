"""#1547 (proposed): a dish marked "Alergia" and the kitchen's "Revisado" on it.

The allergy is part of what the line is (`OrderLine.allergy`): set once with the line and fixed
like its note, so a later push of the same line never changes it. The kitchen's "Revisado" adds an
`allergy_checked` event naming the lines; events are added by id and never rewritten, a line is
checked from the earliest such event that names it, and nothing un-checks it. So two devices, in
either order of arrival, end with the same lines, events and answer. Its person needs
`pos.kitchen`, like "Listo": stored and flagged `permission_missing` without it, never refused.
"""

from dataclasses import replace
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, at, event, line, order, uid
from pydantic import ValidationError

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import allergy_checked_at, merge_order

COOK, SUPPORT = UUID(int=15), UUID(int=16)
ROSTER = STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen], SUPPORT: ROLE_PERMISSIONS[Role.support]}
KNOWS = replace(CTX, staff=ROSTER, menu_item_ids=ITEMS)
PEANUT = p.LineAllergy(allergens=[Allergen.peanut])


def _allergic(n: int, allergy: p.LineAllergy = PEANUT) -> p.OrderLine:
    return line(n).model_copy(update={"allergy": allergy})


def _checked(
    n: int, lines: list[int], *, t: float, device: int = 0, by: UUID = COOK
) -> p.OrderEvent:
    base = event(n, "allergy_checked", t=t, device=device, by=by)
    data = {"station_id": str(UUID(int=40)), "line_ids": [str(uid(2, x)) for x in lines]}
    return base.model_copy(update={"data": data})


def _with(document: p.Order, *events: p.OrderEvent) -> p.Order:
    return document.model_copy(update={"events": [*document.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome in {PushOutcome.applied, PushOutcome.merged}, merged.result
    assert merged.result.flags == []
    assert merged.document is not None
    return merged.document


BASE = order([_allergic(1), line(2)], events=[event(1, "sent", t=10)])


def test_the_allergy_of_a_line_is_kept_by_the_merge() -> None:
    document = _merged(None, BASE)
    (first, second) = document.lines
    assert first.allergy == PEANUT
    assert second.allergy is None


def test_a_later_push_of_the_same_line_never_changes_its_allergy() -> None:
    stored = _merged(None, BASE)
    other = p.LineAllergy(allergens=[Allergen.milk], other=True)
    pushed = stored.model_copy(update={"lines": [_allergic(1, other), line(2)]})
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.document is not None
    assert merged.document.lines[0].allergy == PEANUT
    # And the line that had none still has none: the allergy is set with the line, never later.
    late = stored.model_copy(update={"lines": [_allergic(1), _allergic(2)]})
    again = merge_order(stored, late, KNOWS)
    assert again.document is not None
    assert again.document.lines[1].allergy is None


def test_the_allergens_are_kept_once_each_in_the_lists_order() -> None:
    mixed = p.LineAllergy(allergens=[Allergen.sesame, Allergen.peanut, Allergen.sesame])
    assert mixed.allergens == [Allergen.peanut, Allergen.sesame]
    with pytest.raises(ValidationError):
        p.LineAllergy.model_validate({"allergens": ["strawberry"]})


def test_a_cooks_revisado_raises_nothing() -> None:
    merged = merge_order(None, _with(BASE, _checked(2, [1], t=60)), KNOWS)
    assert merged.result.flags == []


def test_a_revisado_by_someone_without_pos_kitchen_is_stored_and_flagged() -> None:
    merged = merge_order(None, _with(BASE, _checked(2, [1], t=60, by=SUPPORT)), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.permission_missing]
    assert merged.document is not None
    assert merged.document.events[-1].kind is p.OrderEventKind.allergy_checked


def test_two_cocina_screens_that_tap_revisado_end_the_same_in_either_order() -> None:
    stored = _merged(None, BASE)
    # Screen A taps at 30 s; screen B, not yet synced, taps at 60 s for both dishes.
    a = _with(stored, _checked(2, [1], t=30, device=1))
    b = _with(stored, _checked(3, [1, 2], t=60, device=2))

    a_then_b = _merged(_merged(stored, a), b)
    b_then_a = _merged(_merged(stored, b), a)

    assert [e.id for e in a_then_b.events] == [e.id for e in b_then_a.events]
    assert [x.allergy for x in a_then_b.lines] == [x.allergy for x in b_then_a.lines]
    both = {uid(2, 1): at(30), uid(2, 2): at(60)}
    staff = ROSTER
    assert (
        allergy_checked_at(a_then_b, staff=staff)
        == allergy_checked_at(b_then_a, staff=staff)
        == both
    )


def test_the_earliest_revisado_stands_and_ids_that_are_not_lines_are_skipped() -> None:
    odd = event(4, "allergy_checked", t=20, by=COOK).model_copy(
        update={"data": {"line_ids": ["not-an-id", 7, str(uid(2, 1))]}}
    )
    document = _with(BASE, _checked(2, [1], t=90), _checked(3, [1], t=45), odd)
    assert allergy_checked_at(document, staff=ROSTER) == {uid(2, 1): at(20)}
    assert allergy_checked_at(BASE, staff=ROSTER) == {}
    no_lines = _with(BASE, event(5, "allergy_checked", t=60, by=COOK))
    assert allergy_checked_at(no_lines, staff=ROSTER) == {}


def test_only_a_revisado_by_someone_with_pos_kitchen_checks_a_dish() -> None:
    # #1571: the server stores a "Revisado" by someone without `pos.kitchen` (or a person it
    # does not know) and flags it, and never counts it, whatever order the events arrived in.
    stranger = UUID(int=99)
    events = [
        _checked(2, [1], t=20, by=SUPPORT),
        _checked(3, [1], t=30, by=stranger),
        _checked(4, [1], t=50),
    ]
    forward = _with(BASE, *events)
    backward = _with(BASE, *reversed(events))
    staff = ROSTER
    assert allergy_checked_at(forward, staff=staff) == {uid(2, 1): at(50)}
    assert allergy_checked_at(backward, staff=staff) == {uid(2, 1): at(50)}
    assert allergy_checked_at(_with(BASE, *events[:2]), staff=staff) == {}
