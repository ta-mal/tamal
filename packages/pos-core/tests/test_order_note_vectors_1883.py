"""#1883 "Nota de mesa": two tablets editing a table's note end the same in any order.

The cases are the contract's (`packages/api-contracts/vectors/order_note.json`): the tablet
(`apps/app/src/local/tableNote.vectors.test.ts`) checks that it writes each `writes`, and here the
server merges those copies in every order of arrival and must store `server` each time (contract
section 5.1: the note has its own clock, `changed_at.note`).
"""

import datetime as dt
import json
from itertools import permutations
from pathlib import Path
from typing import Any

import pytest
from pos_documents import CTX, TABLE, line, order

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/order_note.json").read_text()
)


def _instant(text: str | None) -> dt.datetime | None:
    return None if text is None else dt.datetime.fromisoformat(text)


def _copy(base: p.Order, facts: dict[str, Any], updated: str | None) -> p.Order:
    clocks = base.changed_at.model_copy(
        update={"note": _instant(facts["note_clock"]), "guests": _instant(facts["guests_clock"])}
    )
    update: dict[str, Any] = {
        "note": facts["note"],
        "guests": facts["guests"],
        "changed_at": clocks,
    }
    if updated is not None:
        update["updated_at"] = _instant(updated)
    return base.model_copy(update=update)


def _facts(document: p.Order) -> dict[str, Any]:
    return {
        "note": document.note,
        "note_clock": document.changed_at.note,
        "guests": document.guests,
        "guests_clock": document.changed_at.guests,
    }


def _expected(facts: dict[str, Any]) -> dict[str, Any]:
    return {
        **facts,
        "note_clock": _instant(facts["note_clock"]),
        "guests_clock": _instant(facts["guests_clock"]),
    }


def _server(base: p.Order, pushes: tuple[p.Order, ...]) -> p.Order:
    stored = merge_order(None, base, CTX)
    assert stored.result.outcome is not PushOutcome.rejected
    document = stored.document
    for pushed in pushes:
        merged = merge_order(document, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected  # stored, never refused
        document = merged.document
    assert document is not None
    return document


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_two_tablets_editing_the_note_end_the_same(case: dict[str, Any]) -> None:
    base = _copy(order([line(1, 10000)], table_id=TABLE, table_label="3"), case["base"], None)
    copies = tuple(_copy(base, tablet["writes"], tablet["now"]) for tablet in case["tablets"])
    for arrival in permutations(copies):
        stored = _server(base, arrival)
        assert _facts(stored) == _expected(case["server"])
        assert p.Order.model_validate(stored.model_dump(mode="json")) == stored


def test_the_vectors_cover_the_edges() -> None:
    names = " ".join(c["name"] for c in VECTORS["cases"])
    for edge in ("either order", "clear", "behind", "equal clocks", "guests", "same note"):
        assert edge in names
