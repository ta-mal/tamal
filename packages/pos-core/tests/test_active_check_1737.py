"""#1737 (proposed, recommended default, waiter loop r34): "cuenta-activa". A table of 8 split by
dish into the left side (Cuenta 1) and the right side (Cuenta 2): the waiter taps Cuenta 2 and the
next dishes go there, a seat chip picks its seat's check, "Pasar a Cuenta 2" moves a dish already
added, and a dish on a check with a payment standing never moves. The server merges the moves as
the line's `check` fact, so devices end the same in any order of arrival."""

import json
from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, at, check, edit, line, order, payment, priced, uid, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.active_check import move_line, new_dish_check, pickable, seat_home

VECTORS = json.loads(
    (Path(__file__).parent / "vectors" / "active_check.json").read_text(encoding="utf-8")
)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _vid(kind: int, n: int) -> UUID:
    return UUID(f"00000000-0000-0000-{kind:04x}-{n:012x}")


def _doc(spec: dict[str, Any]) -> p.Order:
    closed = spec["status"] == "closed"
    checks = [
        {
            "id": str(_vid(1, n)),
            "seq": n,
            "status": "open",
            "totals": ZERO.model_dump(),
            "in_split": n not in spec["out"],
            "equal_part": {"part": n, "parts": spec["checks"]}
            if spec["split"] == "equal"
            else None,
        }
        for n in range(1, spec["checks"] + 1)
    ]
    lines = []
    for n, check_n, seat, shares, voided in spec["lines"]:
        base = line(n, 4500, check_n=check_n).model_dump(mode="json")
        base |= {
            "id": str(_vid(2, n)),
            "check_id": str(_vid(1, check_n)),
            "seat": seat,
            "share_check_ids": [str(_vid(1, c)) for c in shares],
        }
        if voided:
            base["void"] = {
                "at": base["created_at"],
                "by": base["created_by"],
                "reason_code": "wrong_item",
                "was_prepared": False,
            }
        lines.append(base)
    payments = []
    for i, (check_n, reversed_) in enumerate(spec["payments"], 1):
        base = payment(i, 100).model_dump(mode="json")
        base["check_id"] = str(_vid(1, check_n))
        if reversed_:
            base["reversal"] = {
                "at": base["created_at"],
                "by": base["created_by"],
                "reason_code": "x",
            }
        payments.append(base)
    document = order().model_dump(mode="json") | {
        "split_mode": spec["split"],
        "status": spec["status"],
        "closed_at": order().opened_at.isoformat() if closed else None,
        "checks": checks,
        "lines": lines,
        "payments": payments,
    }
    done = priced(p.Order.model_validate(document))
    # `priced` sets each status from its totals; `paid_status` names the checks read as paid.
    paid = set(spec.get("paid_status", []))
    return done.model_copy(
        update={
            "checks": [
                c.model_copy(update={"status": p.CheckStatus.paid}) if c.seq in paid else c
                for c in done.checks
            ]
        }
    )


def _check_n(value: UUID | None) -> int | None:
    return None if value is None else int(str(value).split("-")[-1], 16)


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_shared_vectors(case: dict[str, Any]) -> None:
    document = _doc(case["order"])
    ask, expect = case["ask"], case["expect"]
    if ask["kind"] == "pickable":
        assert pickable(document) is expect["value"]
    elif ask["kind"] == "new_dish":
        picked = None if ask["picked"] is None else _vid(1, ask["picked"])
        assert _check_n(new_dish_check(document, picked)) == expect["check"]
    elif ask["kind"] == "seat_home":
        assert _check_n(seat_home(document, ask["seat"])) == expect["check"]
    else:
        found = move_line(document, _vid(2, ask["line"]), _vid(1, ask["to"]))
        assert found.refused == expect["refused"]
        assert _check_n(found.paid_check) == expect["paid"]


# The merge ------------------------------------------------------------------------------------

C = [uid(1, n) for n in range(4)]
BEER, GRINGA = 4500, 8500


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def any_order(base: p.Order, *devices: p.Order) -> p.Order:
    results = [server(base, *arrival) for arrival in permutations(devices)]
    assert all(result == results[0] for result in results)
    return results[0]


def _table(checks: int = 2) -> p.Order:
    """Seats 1 to 4 on the left (Cuenta 1), 5 to 8 on the right (Cuenta 2): a beer each, and a
    Gringa for seats 1 and 5."""
    lines = [
        line(n, BEER, check_n=1 if n <= 4 else 2).model_copy(update={"seat": n})
        for n in range(1, 9)
    ]
    lines += [
        line(9, GRINGA, check_n=1).model_copy(update={"seat": 1}),
        line(10, GRINGA, check_n=2).model_copy(update={"seat": 5}),
    ]
    return order(
        lines, checks=[check(n) for n in range(1, checks + 1)], split_mode=p.SplitMode.by_item
    )


def _added(base: p.Order, n: int, t: float, picked: UUID | None, seat: int | None) -> p.Order:
    """A device adds a beer the way the tablet places it: on the current check."""
    home = seat_home(base, seat)
    where = new_dish_check(base, home or picked)
    new = line(n, BEER, t=t).model_copy(update={"check_id": where, "seat": seat})
    return edit(base, t, lines=[*base.lines, new])


def _moved(base: p.Order, n: int, to: UUID, t: float) -> p.Order:
    assert move_line(base, uid(2, n), to).refused is None
    return edit(base, t, lines=with_line(base, uid(2, n), t=t, check_id=to, share_check_ids=[]))


def _totals(document: p.Order) -> list[int]:
    return [c.totals.total for c in sorted(document.checks, key=lambda c: c.seq)]


def test_a_dish_added_with_cuenta_2_current_lands_on_cuenta_2() -> None:
    base = _table()
    result = any_order(base, _added(base, 11, 10, C[2], None))
    new = next(x for x in result.lines if x.id == uid(2, 11))
    assert new.check_id == C[2]
    assert sum(_totals(result)) == result.totals.total
    assert result.flags == []


def test_the_seat_chip_picks_the_check_its_seat_is_on() -> None:
    base = _table()
    # Cuenta 1 is current, but seat 6 sits on Cuenta 2: the beer goes there.
    result = any_order(base, _added(base, 11, 10, C[1], 6))
    assert next(x for x in result.lines if x.id == uid(2, 11)).check_id == C[2]


def test_an_add_and_a_move_on_two_devices_end_the_same_in_any_order() -> None:
    base = _table()
    added = _added(base, 11, 10, C[2], None)  # device A: a beer on Cuenta 2
    moved = _moved(base, 4, C[2], 20)  # device B: seat 4's beer to Cuenta 2
    result = any_order(base, added, moved)
    on = {x.id: x.check_id for x in result.lines}
    assert on[uid(2, 11)] == C[2] and on[uid(2, 4)] == C[2]
    assert _totals(result)[1] - _totals(base)[1] > 0
    assert sum(_totals(result)) == result.totals.total
    assert result.flags == []


def test_two_devices_move_one_dish_the_later_clock_wins_in_any_order() -> None:
    base = _table(3)
    to_two = _moved(base, 4, C[2], 10)
    to_three = _moved(base, 4, C[3], 20)
    result = any_order(base, to_two, to_three)
    assert next(x for x in result.lines if x.id == uid(2, 4)).check_id == C[3]
    assert sum(_totals(result)) == result.totals.total


def test_a_shared_dish_moved_whole_onto_one_check_ends_its_share() -> None:
    base = _table()
    shared = edit(
        base, 5, lines=with_line(base, uid(2, 9), t=5, share_check_ids=sorted(C[1:3], key=str))
    )
    result = any_order(base, shared, _moved(shared, 9, C[1], 10))
    gringa = next(x for x in result.lines if x.id == uid(2, 9))
    assert (gringa.check_id, gringa.share_check_ids) == (C[1], [])


def test_a_move_off_a_check_another_device_paid_is_stored_and_flagged() -> None:
    base = _table()
    owed = _totals(base)[0]
    moved = _moved(base, 4, C[2], 20)
    # Device B, before it saw the move, took all of Cuenta 1 in cash, seat 4's beer included.
    paid = edit(base, 20, payments=[payment(1, owed, check_n=1, t=20, method="cash")])
    result = any_order(base, moved, paid)
    one = next(c for c in result.checks if c.id == C[1])
    assert one.totals.paid == owed and one.totals.total < owed
    assert SyncFlag.sync_conflict in result.flags
    assert len(result.payments) == 1


def test_a_move_onto_a_check_another_device_paid_is_stored_and_flagged() -> None:
    """Device B takes all of Cuenta 2 in cash; device A, offline, moves seat 4's beer onto it.
    Cuenta 2 owes the beer after its guests left: stored as sent, a person looks."""
    base = _table()
    owed = _totals(base)[1]
    paid = edit(base, 15, payments=[payment(1, owed, check_n=2, t=15, method="cash")])
    moved = _moved(base, 4, C[2], 20)
    result = any_order(base, paid, moved)
    two = next(c for c in result.checks if c.id == C[2])
    assert two.totals.paid == owed and two.totals.due == BEER
    assert next(x for x in result.lines if x.id == uid(2, 4)).check_id == C[2]
    assert SyncFlag.sync_conflict in result.flags


def test_a_split_on_a_fast_clock_then_a_cobro_is_not_flagged() -> None:
    """Tablet A runs two minutes fast and splits: every line's check clock says 14:02. Tablet B
    takes part of Cuenta 1 at 14:01. No dish crossed: the check clocks are the split's own."""
    base = _table()
    split = base.model_copy(
        update={
            "lines": [
                x.model_copy(
                    update={"changed_at": x.changed_at.model_copy(update={"check": at(120)})}
                )
                for x in base.lines
            ],
            "changed_at": base.changed_at.model_copy(update={"split": at(120)}),
        }
    )
    part = edit(split, 60, payments=[payment(1, 1000, check_n=1, t=60, method="cash")])
    result = any_order(split, part)
    assert next(c for c in result.checks if c.id == C[1]).totals.due > 0
    assert result.flags == []


def _split_at(base: p.Order, t: float) -> p.Order:
    """The order as a split made at second `t` leaves it: every line's check clock and the
    split's clock say `t`."""
    return base.model_copy(
        update={
            "lines": [
                x.model_copy(
                    update={"changed_at": x.changed_at.model_copy(update={"check": at(t)})}
                )
                for x in base.lines
            ],
            "changed_at": base.changed_at.model_copy(update={"split": at(t)}),
        }
    )


def test_a_crossing_after_a_split_is_flagged() -> None:
    """Split at 14:00:05, Cuenta 2 charged in full at :15, a beer moved onto it offline at :20."""
    base = _split_at(_table(), 5)
    owed = _totals(base)[1]
    paid = edit(base, 15, payments=[payment(1, owed, check_n=2, t=15, method="cash")])
    result = any_order(base, paid, _moved(base, 4, C[2], 20))
    assert SyncFlag.sync_conflict in result.flags


def test_a_resplit_after_another_tablet_charged_is_flagged() -> None:
    """Tablet B charges Cuenta 2 in full; tablet A, offline, splits again ten minutes later and
    puts seat 4's beer on Cuenta 2. A tablet never splits once a cobro stands (#1054)."""
    base = _split_at(_table(), 5)
    owed = _totals(base)[1]
    paid = edit(base, 15, payments=[payment(1, owed, check_n=2, t=15, method="cash")])
    later = 15 + 600
    resplit = edit(
        base, later, lines=with_line(base, uid(2, 4), t=later, check_id=C[2], share_check_ids=[])
    )
    resplit = resplit.model_copy(
        update={"changed_at": resplit.changed_at.model_copy(update={"split": at(later)})}
    )
    result = any_order(base, paid, resplit)
    assert next(c for c in result.checks if c.id == C[2]).totals.due == BEER
    assert SyncFlag.sync_conflict in result.flags


def test_a_move_then_a_later_resplit_is_still_flagged() -> None:
    """Tablet A, offline, moves the beer onto the charged Cuenta 2 and then splits again ten
    minutes later, leaving the beer there: the split's clock passes the move's, the flag stays."""
    base = _split_at(_table(), 5)
    owed = _totals(base)[1]
    paid = edit(base, 15, payments=[payment(1, owed, check_n=2, t=15, method="cash")])
    moved = _moved(base, 4, C[2], 20)
    resplit = edit(moved, 620).model_copy(
        update={"changed_at": moved.changed_at.model_copy(update={"split": at(620)})}
    )
    result = any_order(base, paid, resplit)
    assert SyncFlag.sync_conflict in result.flags


def test_charging_the_dish_that_crossed_clears_the_flag() -> None:
    """After the crossing, a person charges the moved beer on Cuenta 2: nothing is owed, nothing
    is left to look at."""
    base = _table()
    owed = _totals(base)[1]
    paid = edit(base, 15, payments=[payment(1, owed, check_n=2, t=15, method="cash")])
    moved = _moved(base, 4, C[2], 20)
    crossed = server(base, paid, moved)
    assert SyncFlag.sync_conflict in crossed.flags
    beer = payment(2, BEER, check_n=2, t=30, method="cash")
    charged = edit(crossed, 30, payments=[*crossed.payments, beer])
    result = server(base, paid, moved, charged)
    assert next(c for c in result.checks if c.id == C[2]).totals.due == 0
    assert SyncFlag.sync_conflict not in result.flags


def test_a_move_the_later_payment_covered_is_not_flagged() -> None:
    """The beer went to Cuenta 2 first, and Cuenta 2 was paid with it: nothing to look at."""
    base = _table()
    moved = _moved(base, 4, C[2], 10)
    owed = _totals(moved)[1]
    paid = edit(moved, 20, payments=[payment(1, owed, check_n=2, t=20, method="cash")])
    result = any_order(base, moved, paid)
    assert next(c for c in result.checks if c.id == C[2]).totals.due == 0
    assert result.flags == []
