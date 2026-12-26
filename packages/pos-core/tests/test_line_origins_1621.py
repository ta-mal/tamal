"""#1621 (proposed, recommended default, waiter loop r14): after a join, which table each dish came
from, and the split "Por mesa de origen" (one check per table, the dishes added after the join
shared). The cases are the contract's vectors (`vectors/line_origins.json`), the same the tablet's
`lineOrigins.vectors.test.ts` reads, so a bill reads alike on the server and every tablet."""

import datetime as dt
import json
import time
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import line, order
from pydantic import JsonValue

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
    # #1625: every check shares each dish added after the join, in equal parts.
    assert {str(k): v for k, v in split.shares.items()} == expect["shares"]


def test_a_dish_taken_off_leaves_its_table_without_a_check() -> None:
    """Mesa 2's only dish was taken off: one table is left, so there is nothing to split by."""
    case = next(c for c in CASES if c["name"].startswith("a join from before copy_of"))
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


def test_a_join_of_thousands_of_dishes_reads_each_bill_once() -> None:
    """Review (security round 1, skeptic round 2): event data has no size limit. A chained join
    of 3,000 dishes reads each bill's joins and table moves once, not once per dish (seconds per
    call before)."""
    count = 3000
    target, middle, first = (UUID(int=n) for n in (1, 2, 3))
    copies = [UUID(int=10_000 + i) for i in range(count)]
    middles = [UUID(int=20_000 + i) for i in range(count)]
    dishes = [UUID(int=30_000 + i) for i in range(count)]
    at = _instant("2026-12-26T16:00:00Z")

    def bill(bill_id: UUID, table: int, ids: list[UUID], events: list[p.OrderEvent]) -> p.Order:
        base = line(1)
        return order(
            [base.model_copy(update={"id": x}) for x in ids],
            events=events,
            id=bill_id,
            table_id=UUID(int=table),
            table_label=str(table),
        )

    def join(n: int, source: UUID, pairs: list[tuple[UUID, UUID]]) -> p.OrderEvent:
        copy_of: list[JsonValue] = [{"copy": str(c), "dish": str(d)} for c, d in pairs]
        data: dict[str, JsonValue] = {"from_order_id": str(source), "copy_of": copy_of}
        return p.OrderEvent(
            id=UUID(int=40_000 + n),
            kind=p.OrderEventKind.merged_in,
            at=at,
            by=UUID(int=1),
            device_id=UUID(int=20),
            data=data,
        )

    # Review round 2: the source bill's table moves are not sorted again for each dish either.
    moves = [
        p.OrderEvent(
            id=UUID(int=60_000 + i),
            kind=p.OrderEventKind.table_changed,
            at=at - dt.timedelta(seconds=count - i),
            by=UUID(int=1),
            device_id=UUID(int=20),
            data={"from_table_id": str(UUID(int=600 + i)), "to_table_id": str(UUID(int=601 + i))},
        )
        for i in range(2000)
    ]
    bills = {
        first: bill(first, 503, dishes, moves),
        middle: bill(
            middle, 502, middles, [join(1, first, list(zip(middles, dishes, strict=True)))]
        ),
    }
    joined = bill(target, 501, copies, [join(2, middle, list(zip(copies, dishes, strict=True)))])
    started = time.perf_counter()
    found = line_origins(joined, bills)
    spent = time.perf_counter() - started
    origin = found.by_line[copies[0]]
    assert origin != SHARED and origin.key == str(UUID(int=503))
    assert spent < 2.0
