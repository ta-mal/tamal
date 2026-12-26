"""#1621 (proposed, recommended default, waiter loop r14): after a join, which table each dish came
from, and the split "Por mesa de origen" (one check per table, the dishes added after the join
shared). The cases are the contract's vectors (`vectors/line_origins.json`), the same the tablet's
`lineOrigins.vectors.test.ts` reads, so a bill reads alike on the server and every tablet."""

import datetime as dt
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import line, order

from tamal_contracts import pos as p
from tamal_pos_core.line_origins import SHARED, line_origins, origin_split

VECTORS = Path(__file__).parent / "vectors/line_origins.json"
CASES: list[dict[str, Any]] = json.loads(VECTORS.read_text())["cases"]
_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)


def _instant(text: str) -> dt.datetime:
    return dt.datetime.fromisoformat(text)


def _bill(bill_id: str, spec: dict[str, Any]) -> p.Order:
    lines = []
    for n, row in enumerate(spec["lines"]):
        base = line(n + 1)
        lines.append(
            base.model_copy(
                update={
                    "id": UUID(row[0]),
                    "created_at": _instant(row[1]),
                    "replaces_line_id": None if row[2] is None else UUID(row[2]),
                    "superseded_by": UUID(row[3]) if len(row) > 3 else None,
                }
            )
        )
    events = [
        p.OrderEvent(
            id=UUID(e["id"]),
            kind=p.OrderEventKind(e["kind"]),
            at=_instant(e["at"]),
            by=UUID(int=1),
            device_id=UUID(int=20),
            data=e["data"],
        )
        for e in spec["events"]
    ]
    return order(
        lines,
        events=events,
        id=UUID(bill_id),
        table_id=UUID(spec["table"]),
        table_label=spec["label"],
    )


def _us(text: str | None) -> int | None:
    return None if text is None else (_instant(text) - _EPOCH) // dt.timedelta(microseconds=1)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_origins_are_the_vectors(case: dict[str, Any]) -> None:
    bills = {UUID(k): _bill(k, v) for k, v in case["bills"].items()}
    target = bills[UUID(case["order"])]
    found = line_origins(target, bills)
    expect = case["expect"]
    assert found.joined_at == _us(expect["joined_at"])
    assert {str(k): (v if v == SHARED else v.key) for k, v in found.by_line.items()} == expect[
        "lines"
    ]
    assert [[t.key, t.label] for t in found.tables] == expect["tables"]


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_split_by_origin_is_the_vectors(case: dict[str, Any]) -> None:
    bills = {UUID(k): _bill(k, v) for k, v in case["bills"].items()}
    split = origin_split(bills[UUID(case["order"])], bills)
    expect = case["expect"]["split"]
    if expect is None:
        assert split is None
        return
    assert split is not None
    assert split.count == expect["count"]
    assert [str(x) for x in split.shared] == expect["shared"]
    assert {str(k): v for k, v in split.placement.items()} == expect["placement"]


def test_a_dish_taken_off_leaves_its_table_without_a_check() -> None:
    """Mesa 2's only dish was taken off: one table is left, so there is nothing to split by."""
    case = CASES[-1]
    bills = {UUID(k): _bill(k, v) for k, v in case["bills"].items()}
    target = bills[UUID(case["order"])]
    copy = UUID("00000000-0000-0000-000c-000000000021")
    voided = p.LineVoid(
        at=_instant("2026-12-26T10:00:00.000Z"),
        by=UUID(int=1),
        reason_code="wrong_item",
        was_prepared=False,
    )
    lines = [x.model_copy(update={"void": voided}) if x.id == copy else x for x in target.lines]
    assert origin_split(target.model_copy(update={"lines": lines}), bills) is None
