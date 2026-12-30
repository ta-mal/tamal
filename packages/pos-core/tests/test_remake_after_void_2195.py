"""TM-2195 (proposed, recommended default, waiter loop r140): a "Rehacer" made on a tablet that had
not seen another tablet's void of that dish.

The remake is stored, never dropped, and the order is flagged `remake_after_void` (it holds
nothing): the void stands, the bill stays as it left it, and the corte counts the void only. The
cases are the contract's vectors (`vectors/remake_after_void.json`), the same the tablet's
`remakeAfterVoid.test.ts` reads, in every order of the events. Two tablets pushing the void and
the remake to the server in either order end with the same document and the same flag.
"""

import itertools
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, MANAGER, WAITER, at, line, order, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.remake_after_void import remade_after_void, remakes_after_void
from tamal_pos_core.remakes import remake_totals

VECTORS = json.loads((Path(__file__).parent / "vectors/remake_after_void.json").read_text())
CASES: list[dict[str, Any]] = VECTORS["cases"]
LINES: dict[str, str] = VECTORS["lines"]
IDS: dict[str, str] = VECTORS["ids"]
WAITER_TABLET, MANAGER_TABLET = UUID(int=21), UUID(int=22)


def _named(symbol: str) -> str:
    name, _, spelling = symbol.partition("!")
    found = LINES[name]
    if spelling == "upper":
        return found.upper()
    return found.replace("-", "") if spelling == "bare" else found


def _vector_line(n: int, spec: dict[str, Any], case: dict[str, Any]) -> p.OrderLine:
    update: dict[str, Any] = {
        "id": UUID(LINES[spec["line"]]),
        "sent_at": at(10) if spec["sent"] else None,
        "void": void(spec["void_at"], by=MANAGER) if "void_at" in spec else None,
    }
    if "rest_of" in spec:
        # What a partial void leaves (#1302): made by the void's person at the void's instant.
        rested = next(x for x in case["lines"] if x["line"] == spec["rest_of"])
        update |= {"created_by": MANAGER, "created_at": at(rested["void_at"])}
    return line(n).model_copy(update=update)


def _vector_order(case: dict[str, Any], remakes: list[dict[str, Any]]) -> p.Order:
    lines = [_vector_line(n, spec, case) for n, spec in enumerate(case["lines"], start=1)]
    events = [
        p.OrderEvent(
            id=UUID(IDS[spec["id"]]),
            kind=p.OrderEventKind.line_remade,
            at=at(spec["at"]),
            by=WAITER,
            device_id=WAITER_TABLET,
            data={"line_id": _named(spec["line"])},
        )
        for spec in remakes
    ]
    return order(lines, events=events)


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_the_events(case: dict[str, Any]) -> None:
    want = {UUID(IDS[x]) for x in case["expect"]}
    for arrival in itertools.permutations(case["remakes"]):
        document = _vector_order(case, list(arrival))
        assert {e.id for e in remakes_after_void(document)} == want, case["name"]
        assert remade_after_void(document) is bool(want), case["name"]


def _base() -> p.Order:
    """Mesa T3: the Gringa and the Volcán, both sent at 14:00:30."""
    dishes = [
        line(n, price=8500 - 4000 * (n - 1)).model_copy(update={"sent_at": at(30)}) for n in (1, 2)
    ]
    return order(dishes, t=30)


def _manager_push(base: p.Order, t: float) -> p.Order:
    """Tablet B: the manager voids the Gringa ("Se capturó mal", not prepared)."""
    voided = base.lines[0].model_copy(update={"void": void(t, by=MANAGER)})
    return order([voided, base.lines[1]], t=t, device_id=MANAGER_TABLET)


def _waiter_push(base: p.Order, t: float) -> tuple[p.Order, p.OrderEvent]:
    """Tablet A, offline, still showing the Gringa: Rehacer, "Salió mal"."""
    remake = p.OrderEvent(
        id=UUID(int=2195),
        kind=p.OrderEventKind.line_remade,
        at=at(t),
        by=WAITER,
        device_id=WAITER_TABLET,
        reason_code="came_out_wrong",
        data={"line_id": str(base.lines[0].id), "station_id": str(UUID(int=30))},
    )
    return base.model_copy(update={"events": [remake], "updated_at": at(t)}), remake


def _both_orders(first: p.Order, second: p.Order) -> list[p.Order]:
    ends = []
    for a, b in ((first, second), (second, first)):
        one = merge_order(None, a, CTX)
        assert one.document is not None
        two = merge_order(one.document, b, CTX)
        assert two.result.outcome in {PushOutcome.applied, PushOutcome.merged}
        assert two.document is not None
        ends.append(two.document)
    return ends


def test_a_remake_after_the_void_is_kept_and_flagged_in_either_order() -> None:
    base = _base()
    manager = _manager_push(base, 100)
    waiter, remake = _waiter_push(base, 200)
    ends = _both_orders(manager, waiter)
    for end in ends:
        # Stored, never dropped, as the waiter's tablet made it.
        kept = next(e for e in end.events if e.id == remake.id)
        assert kept.data == remake.data
        assert SyncFlag.remake_after_void in end.flags
        # The void stands and the bill is as it left it: no charge comes back.
        assert end.lines[0].void is not None
        assert end.lines[0].amounts.net == 0
        assert end.totals.total == end.lines[1].amounts.net
        # The corte counts the void only, not a remake of a dish nobody made.
        assert remake_totals([end])[0] == 0
    assert ends[0].flags == ends[1].flags
    assert ends[0].totals == ends[1].totals
    assert {e.id for e in ends[0].events} == {e.id for e in ends[1].events}


def test_a_void_of_a_remade_dish_raises_nothing_in_either_order() -> None:
    base = _base()
    waiter, _ = _waiter_push(base, 100)
    manager = _manager_push(base, 200)
    for end in _both_orders(manager, waiter):
        assert SyncFlag.remake_after_void not in end.flags
        assert end.lines[0].void is not None


def test_the_flag_holds_nothing() -> None:
    """Worked out from the document on every push and never a hold: the sale is not waiting on a
    person (the void decided), so it is no `sync_conflict`."""
    base = _base()
    manager = _manager_push(base, 100)
    waiter, _ = _waiter_push(base, 200)
    for end in _both_orders(manager, waiter):
        assert SyncFlag.sync_conflict not in end.flags
        assert SyncFlag.permission_missing not in end.flags
