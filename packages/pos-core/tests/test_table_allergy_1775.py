"""#1775 (proposed, recommended default, waiter loop r39): "Alergia en la mesa".

A guest's allergy marked once for the table is a `table_allergy` event: added by id like any
event, never rewritten, so two devices end with the same marks in any order of arrival, and no
mark is lost. Its person needs `pos.sell`: one without it is stored and flagged, never refused,
and still counts (a mark only adds caution). A "Revisado" checks a dish of a marked table only
when it saw every mark (`data.table_allergy_ids`). The tablets read the same vectors.
"""

import datetime as dt
import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, WAITER, event, line, order, uid

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import allergy_checked_at, merge_order, table_allergy

COOK = UUID(int=15)
ROSTER = STAFF | {COOK: ROLE_PERMISSIONS[Role.kitchen]}
KNOWS = replace(CTX, staff=ROSTER, menu_item_ids=ITEMS)

VECTORS = Path(__file__).parent / "vectors/table_allergy.json"
SPEC: dict[str, Any] = json.loads(VECTORS.read_text())


def _mark(
    n: int, *, t: float, device: int = 0, allergens: list[str], note: str | None = None, **kw: Any
) -> p.OrderEvent:
    base = event(n, "table_allergy", t=t, device=device, **kw)
    return base.model_copy(update={"data": {"allergens": allergens}, "note": note})


def _with(document: p.Order, *events: p.OrderEvent) -> p.Order:
    return document.model_copy(update={"events": [*document.events, *events]})


def _merged(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome in {PushOutcome.applied, PushOutcome.merged}, merged.result
    assert merged.result.flags == []
    assert merged.document is not None
    return merged.document


BASE = order([line(1), line(2)], events=[event(1, "sent", t=10)])


def test_two_devices_that_mark_the_table_keep_both_marks_in_either_order() -> None:
    stored = _merged(None, BASE)
    a = _with(stored, _mark(2, t=30, device=1, allergens=["peanut"]))
    b = _with(stored, _mark(3, t=40, device=2, allergens=["shellfish"], note="Fresa"))

    a_then_b = _merged(_merged(stored, a), b)
    b_then_a = _merged(_merged(stored, b), a)

    assert {e.id for e in a_then_b.events} == {e.id for e in b_then_a.events}
    for document in (a_then_b, b_then_a):
        found = table_allergy(document)
        assert found is not None
        assert found.allergens == [Allergen.peanut.value, Allergen.shellfish.value]
        assert found.others == ["Fresa"]
        assert found.ids == [uid(7, 2, 1), uid(7, 3, 2)]


def test_a_push_that_does_not_carry_a_mark_never_drops_it() -> None:
    stored = _merged(None, _with(BASE, _mark(2, t=30, allergens=["peanut"])))
    # A device that never saw the mark pushes the order with only its own events.
    late = _merged(stored, _with(BASE, event(3, "sent", t=50)))
    found = table_allergy(late)
    assert found is not None and found.allergens == ["peanut"]


def test_a_mark_without_pos_sell_is_stored_flagged_and_still_counts() -> None:
    assert Permission.pos_sell not in ROLE_PERMISSIONS[Role.kitchen]
    merged = merge_order(None, _with(BASE, _mark(2, t=30, allergens=["egg"], by=COOK)), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert merged.result.flags == [SyncFlag.permission_missing]
    assert merged.document is not None
    found = table_allergy(merged.document)
    assert found is not None and found.allergens == ["egg"]


def test_a_waiters_mark_raises_nothing() -> None:
    merged = merge_order(None, _with(BASE, _mark(2, t=30, allergens=["peanut"])), KNOWS)
    assert merged.result.flags == []


def test_a_card_number_typed_as_the_allergy_is_masked_like_any_note() -> None:
    typed = "tarjeta 4242424242424242"
    merged = merge_order(None, _with(BASE, _mark(2, t=30, allergens=[], note=typed)), KNOWS)
    assert merged.document is not None
    found = table_allergy(merged.document)
    assert found is not None and found.others == ["tarjeta ************4242"]


# The cases both suites read ------------------------------------------------------------------


def _event(raw: dict[str, Any], kind: str) -> p.OrderEvent:
    data: dict[str, Any] = {}
    if "allergens" in raw:
        data["allergens"] = raw["allergens"]
    if "line_ids" in raw:
        data["line_ids"] = raw["line_ids"]
        data["station_id"] = str(UUID(int=40))
    if "table_allergy_ids" in raw:
        data["table_allergy_ids"] = raw["table_allergy_ids"]
    return p.OrderEvent(
        id=UUID(raw["id"]),
        kind=p.OrderEventKind(kind),
        at=dt.datetime.fromisoformat(raw["at"]),
        by=COOK if kind == "allergy_checked" else WAITER,
        device_id=UUID(int=20),
        note=raw.get("note"),
        data=data,
    )


@pytest.mark.parametrize("case", SPEC["table"], ids=lambda c: c["name"])
def test_the_table_allergy_is_the_vectors(case: dict[str, Any]) -> None:
    document = order(events=[_event(raw, "table_allergy") for raw in case["events"]])
    found = table_allergy(document)
    if case["expect"] is None:
        assert found is None
        return
    assert found is not None
    assert [str(x) for x in found.ids] == case["expect"]["ids"]
    assert found.allergens == case["expect"]["allergens"]
    assert found.others == case["expect"]["others"]


@pytest.mark.parametrize("case", SPEC["checked"], ids=lambda c: c["name"])
def test_what_a_revisado_checks_is_the_vectors(case: dict[str, Any]) -> None:
    lines = [
        line(n + 1).model_copy(
            update={
                "id": UUID(raw["id"]),
                "allergy": p.LineAllergy(allergens=[Allergen.peanut]) if raw["allergy"] else None,
            }
        )
        for n, raw in enumerate(case["lines"])
    ]
    events = [_event(raw, raw["kind"]) for raw in case["events"]]
    document = order(lines, events=events)
    checked = allergy_checked_at(document, staff=ROSTER)
    assert sorted(str(x) for x in checked) == case["expect"]
