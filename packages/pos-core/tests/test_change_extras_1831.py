"""#1831 (proposed, recommended default "cambiar-extras", waiter loop r53): "Cambiar extras" on a
sent dish.

The tablet voids the sent line and, at the same instant and by the same person, adds a line of
the same dish and quantity with the new extras, sent at the same instant and in the same round
(contract 5.3 rule 2: no `replaces_line_id`). Both are facts added by id. The bill counts the new
line; the void needs `pos.void` (a manager's PIN for a waiter) only when the price goes down; the
corte counts a void only for what the price went down by. The cases are the contract's vectors
(`packages/api-contracts/vectors/change_extras.json`), which the tablet tests itself against too.
"""

import json
from dataclasses import replace
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, MANAGER, STAFF, WAITER, at, edit, line, order, uid

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.corte_detail import void_items
from tamal_pos_core.shifts import kitchen_voids
from tamal_pos_core.voided_qty import change_drop, change_of, free_changes

VECTORS = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/change_extras.json").read_text()
)
CASES: list[dict[str, Any]] = VECTORS["cases"]
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
GROUP = uid(3, 1)
OPTION_IDS = {key: uid(4, n) for n, key in enumerate(VECTORS["options"], 1)}
SENT, CHANGED = 1, 9
OLD, NEW = uid(2, 1), uid(2, 50)


def _modifiers(keys: list[str]) -> list[p.LineModifier]:
    counted: dict[str, int] = {}
    for key in keys:
        counted[key] = counted.get(key, 0) + 1
    return [
        p.LineModifier(
            group_id=GROUP,
            option_id=OPTION_IDS[key],
            name=VECTORS["options"][key]["name"],
            price_delta=VECTORS["options"][key]["price_delta"],
            qty=times,
        )
        for key, times in counted.items()
    ]


def _sent(case: dict[str, Any]) -> p.Order:
    dish = line(1, VECTORS["dish"]["price"], case["qty"]).model_copy(
        update={
            "name": VECTORS["dish"]["name"],
            "modifiers": _modifiers(case["before"]),
            "sent_at": at(SENT),
            "round_id": uid(7, 1),
        }
    )
    return order([dish])


def _changed(
    case: dict[str, Any], *, authorized_by: UUID | None = None, t: float = CHANGED, n: int = 50
) -> p.Order:
    """What the tablet's "Cambiar extras" does: the old line voided, the new one beside it."""
    doc = _sent(case)
    old = doc.lines[0]
    gone = old.model_copy(
        update={
            "void": p.LineVoid(
                at=at(t), by=WAITER, authorized_by=authorized_by, reason_code="cambio_extras",
                was_prepared=False,
            )
        }
    )  # fmt: skip
    new = old.model_copy(
        update={
            "id": uid(2, n),
            "modifiers": _modifiers(case["after"]),
            "created_at": at(t),
            "created_by": WAITER,
        }
    )
    return edit(doc, t, lines=[gone, new])


def _ids(cases: list[dict[str, Any]]) -> list[str]:
    return [case["name"] for case in cases]


@pytest.mark.parametrize("case", CASES, ids=_ids(CASES))
def test_the_bill_takes_the_new_extras(case: dict[str, Any]) -> None:
    assert _sent(case).totals.total == case["total_before"]
    doc = _changed(case)
    assert doc.totals.total == case["total_after"]
    old = next(x for x in doc.lines if x.id == OLD)
    assert change_of(doc.lines, old) is not None


@pytest.mark.parametrize("case", CASES, ids=_ids(CASES))
def test_only_a_price_that_goes_down_needs_a_manager(case: dict[str, Any]) -> None:
    doc = _changed(case)
    assert (OLD not in free_changes(doc.lines)) is case["needs_pin"]


@pytest.mark.parametrize("case", CASES, ids=_ids(CASES))
def test_the_server_flags_a_waiters_change_only_when_the_price_goes_down(
    case: dict[str, Any],
) -> None:
    merged = merge_order(None, _changed(case), KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    expected = [p.SyncFlag.permission_missing] if case["needs_pin"] else []
    assert merged.result.flags == expected
    # Stored either way: the server never refuses a sale that happened.
    assert merged.document is not None
    assert merged.document.totals.total == case["total_after"]


DROPS = [c for c in CASES if c["needs_pin"]]


@pytest.mark.parametrize("case", DROPS, ids=_ids(DROPS))
def test_a_managers_pin_covers_a_price_that_goes_down(case: dict[str, Any]) -> None:
    merged = merge_order(None, _changed(case, authorized_by=MANAGER), KNOWS)
    assert merged.result.flags == []


@pytest.mark.parametrize("case", CASES, ids=_ids(CASES))
def test_the_corte_counts_only_what_the_price_went_down_by(case: dict[str, Any]) -> None:
    doc = _changed(case, authorized_by=MANAGER if case["needs_pin"] else None)
    old = next(x for x in doc.lines if x.id == OLD)
    drop = case["corte_void"]
    assert change_drop(doc.lines, old) == (drop or 0)
    assert kitchen_voids([doc]) == ((0, 0) if drop is None else (1, drop))
    rows = void_items([doc])
    if drop is None:
        assert rows == []
    else:
        assert [(r.line_id, r.qty, r.amount) for r in rows] == [(OLD, Decimal(case["qty"]), drop)]


def test_a_plain_void_still_needs_a_manager_and_counts_whole() -> None:
    doc = _sent(CASES[0])
    old = doc.lines[0]
    voided = edit(
        doc,
        CHANGED,
        lines=[
            old.model_copy(
                update={
                    "void": p.LineVoid(
                        at=at(CHANGED), by=WAITER, reason_code="cliente", was_prepared=False
                    )
                }
            )
        ],
    )
    assert free_changes(voided.lines) == frozenset()
    assert merge_order(None, voided, KNOWS).result.flags == [p.SyncFlag.permission_missing]
    assert kitchen_voids([voided]) == (1, CASES[0]["total_before"])


def test_a_partial_void_is_no_change() -> None:
    case = CASES[4]  # two of the dish
    doc = _changed(case)
    one = next(x for x in doc.lines if x.id == NEW).model_copy(update={"qty": Decimal(1)})
    partial = edit(doc, CHANGED + 1, lines=[doc.lines[0], one])
    old = next(x for x in partial.lines if x.id == OLD)
    assert change_of(partial.lines, old) is None
    assert OLD not in free_changes(partial.lines)


def _taco(n: int, *, created: float = 0, qty: str = "1") -> p.OrderLine:
    return line(n, 10000, qty, t=created).model_copy(
        update={"sent_at": at(SENT), "round_id": uid(7, 1)}
    )


def _voided(x: p.OrderLine, t: float = CHANGED) -> p.OrderLine:
    voided = p.LineVoid(at=at(t), by=WAITER, reason_code="cambio_extras", was_prepared=False)
    return x.model_copy(update={"void": voided})


def test_one_new_line_never_covers_two_voided_dishes() -> None:
    """Skeptic and security review, round 1: two dishes of one round voided at one instant by a
    waiter, and one dish of the same price beside them. Each void could read the one new line as
    its change; neither may: both need a manager, and the corte counts both."""
    l1, l2 = _taco(1), _taco(2)
    new = _taco(50, created=CHANGED)
    doc = edit(order([l1, l2]), CHANGED, lines=[_voided(l1), _voided(l2), new])
    assert doc.totals.total == 10000
    assert free_changes(doc.lines) == frozenset()
    merged = merge_order(None, doc, KNOWS)
    assert merged.result.flags == [p.SyncFlag.permission_missing]
    assert kitchen_voids([doc]) == (2, 20000)


def test_an_honest_partial_void_leaves_no_change_for_another_void() -> None:
    """Two of the dish, one taken off (a partial void that leaves one), and a forged void of
    another dish of the round at that instant: the line left is the partial void's, never the
    other dish's change."""
    two, other = _taco(1, qty="2"), _taco(2)
    left = _taco(50, created=CHANGED)
    doc = edit(order([two, other]), CHANGED, lines=[_voided(two), _voided(other), left])
    assert change_of(doc.lines, doc.lines[1]) is None
    assert free_changes(doc.lines) == frozenset()
    assert merge_order(None, doc, KNOWS).result.flags == [p.SyncFlag.permission_missing]


def test_two_lines_are_never_each_others_change() -> None:
    """Security review, round 1: a pushed dish and its "change" each name the other (made and
    voided at one instant by one person): neither is a change, both voids need a manager."""
    first = _voided(_taco(1, created=CHANGED))
    second = _voided(_taco(50, created=CHANGED))
    doc = order([first, second], t=CHANGED)
    assert change_of(doc.lines, first) is None
    assert change_of(doc.lines, second) is None
    assert free_changes(doc.lines) == frozenset()
    assert merge_order(None, doc, KNOWS).result.flags == [p.SyncFlag.permission_missing]
    # Neither is a partial void of the other: the corte counts both whole.
    assert kitchen_voids([doc]) == (2, 20000)


def _push(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, KNOWS)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    return merged.document


def test_two_devices_end_the_same_in_any_order() -> None:
    """One tablet changes the extras, another adds a dish to the same bill from the copy it had
    before the change: whichever push arrives first, the server ends with the same bill."""
    case = CASES[0]
    stored = _push(None, _sent(case))
    changed = _changed(case, authorized_by=MANAGER)
    other_dish = line(7, 3000, t=20, device=1).model_copy(update={"created_by": WAITER})
    added = edit(_sent(case), 20, lines=[*_sent(case).lines, other_dish])
    a_first = _push(_push(stored, changed), added)
    b_first = _push(_push(stored, added), changed)
    assert a_first.model_dump(exclude={"updated_at"}) == b_first.model_dump(exclude={"updated_at"})
    assert a_first.totals.total == case["total_after"] + 3000


def test_two_changes_of_one_dish_keep_the_earliest_void() -> None:
    """Two tablets change the same sent dish offline: the earliest void stands in any order of
    arrival, so its change is the one that takes the dish's place."""
    case = CASES[0]
    stored = _push(None, _sent(case))
    first = _changed(case, authorized_by=MANAGER, t=CHANGED, n=50)
    later = _changed(CASES[1] | {"before": case["before"]}, t=CHANGED + 5, n=51)
    one = _push(_push(stored, first), later)
    two = _push(_push(stored, later), first)
    assert one.model_dump(exclude={"updated_at"}) == two.model_dump(exclude={"updated_at"})
    old = next(x for x in one.lines if x.id == OLD)
    assert old.void is not None and old.void.at == at(CHANGED)
    kept = change_of(one.lines, old)
    assert kept is not None and kept.id == NEW
