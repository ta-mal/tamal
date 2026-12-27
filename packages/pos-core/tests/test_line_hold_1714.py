"""#1714 (proposed, recommended default "en-espera"): a dish held back stays "En espera".

The hold is a fact of the line with its own clock (`changed_at.hold`): it survives a push from a
device that never saw it, two devices end the same in any order of arrival, and a send wins over
a hold (a held dish that was sent holds nothing). Nothing is refused or flagged. The tablet reads
the same cases (`vectors/line_hold.json`).
"""

import datetime as dt
import json
from itertools import permutations
from pathlib import Path
from typing import Any

import pytest
from pos_documents import CTX, at, line, order, priced, uid, with_line

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.line_hold import on_hold, ready_lines, waiting_lines

VECTORS = json.loads((Path(__file__).parent / "vectors/line_hold.json").read_text())
T0 = dt.datetime.fromisoformat("2026-12-01T14:00:00-06:00")


def _merged(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected, merged.result
    assert merged.result.flags == []
    assert merged.document is not None
    return merged.document


def _line_of(n: int, spec: dict[str, Any]) -> p.OrderLine:
    one = line(n, t=n)
    update: dict[str, Any] = {"held": spec["held"]}
    if spec.get("sent"):
        update["sent_at"] = at(100)
    if spec.get("voided"):
        update["void"] = p.LineVoid(
            at=at(100), by=one.created_by, reason_code="not_sent", was_prepared=False
        )
    if spec.get("superseded"):
        update["superseded_by"] = uid(2, 999)
    return one.model_copy(update=update)


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_shared_cases_read_alike(case: dict[str, Any]) -> None:
    lines = [_line_of(n, spec) for n, spec in enumerate(case["lines"], 1)]
    document = order([]).model_copy(update={"lines": lines})
    assert [on_hold(x) for x in lines] == case["expect"]["on_hold"]
    assert len(waiting_lines(document)) == case["expect"]["waiting"]
    assert len(ready_lines(document)) == case["expect"]["ready"]


def _held(document: p.Order, spec: dict[str, Any]) -> p.Order:
    clock = None if spec["clock"] is None else T0 + dt.timedelta(seconds=spec["clock"])
    one = document.lines[0]
    changed = one.model_copy(
        update={
            "held": spec["held"],
            "changed_at": one.changed_at.model_copy(update={"hold": clock}),
        }
    )
    return document.model_copy(update={"lines": [changed]})


@pytest.mark.parametrize("case", VECTORS["merges"], ids=lambda c: c["name"])
def test_the_shared_merges_end_the_same_in_either_order(case: dict[str, Any]) -> None:
    base = order([line(1)])
    a, b = _held(base, case["a"]), _held(base, case["b"])
    want = case["expect"]
    clock = None if want["clock"] is None else T0 + dt.timedelta(seconds=want["clock"])
    for first, then in ((a, b), (b, a)):
        merged = _merged(_merged(None, first), then).lines[0]
        assert (merged.held, merged.changed_at.hold) == (want["held"], clock)


def test_a_hold_survives_a_push_from_a_device_that_never_saw_it() -> None:
    base = order([line(1), line(2)])
    stored = _merged(None, base)
    held = stored.model_copy(update={"lines": with_line(stored, uid(2, 2), t=30, held=True)})
    stored = _merged(stored, held)
    # The other tablet adds a dish to its old copy, with no hold on line 2.
    other = priced(base.model_copy(update={"lines": [*base.lines, line(3, t=40)]}))
    after = _merged(stored, other)
    assert [on_hold(x) for x in after.lines] == [False, True, False]
    assert [x.id for x in waiting_lines(after)] == [uid(2, 2)]


def test_a_send_wins_over_a_hold_in_any_order() -> None:
    base = order([line(1), line(2)])
    held = base.model_copy(update={"lines": with_line(base, uid(2, 2), t=30, held=True)})
    sent = base.model_copy(update={"lines": with_line(base, uid(2, 2), sent_at=at(20))})
    ends = []
    for docs in permutations([base, held, sent]):
        merged: p.Order | None = None
        for doc in docs:
            merged = _merged(merged, doc)
        assert merged is not None
        ends.append(merged.model_dump(mode="json", exclude={"updated_at"}))
        assert waiting_lines(merged) == []
        assert merged.lines[1].sent_at == at(20)
    assert all(end == ends[0] for end in ends)


def test_three_devices_hold_and_release_and_end_the_same_in_every_order() -> None:
    base = order([line(1), line(2)])
    on = base.model_copy(update={"lines": with_line(base, uid(2, 1), t=10, held=True)})
    off = on.model_copy(update={"lines": with_line(on, uid(2, 1), t=20, held=False)})
    late = base.model_copy(update={"lines": with_line(base, uid(2, 2), t=15, held=True)})
    ends = []
    for docs in permutations([on, off, late]):
        merged: p.Order | None = None
        for doc in docs:
            merged = _merged(merged, doc)
        assert merged is not None
        ends.append(merged.model_dump(mode="json", exclude={"updated_at"}))
        assert [x.id for x in waiting_lines(merged)] == [uid(2, 2)]
    assert all(end == ends[0] for end in ends)
