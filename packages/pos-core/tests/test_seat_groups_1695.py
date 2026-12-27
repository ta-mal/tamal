"""#1695 (proposed, recommended default, waiter loop r26): "Juntar cuentas". Seats 3 to 6 of a
table split by seat, after seats 1 and 2 paid, are grouped to split the rest equally: every dish of
theirs is shared by the four checks, the money rules divide them once, nothing paid changes, and
the server merges it fact by fact so devices end the same in any order of arrival."""

import json
from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, check, edit, line, order, payment, priced, uid, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.seat_groups import group_checks

VECTORS = json.loads(
    (Path(__file__).parent / "vectors" / "seat_groups.json").read_text(encoding="utf-8")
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
    return priced(p.Order.model_validate(document))


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_shared_vectors(case: dict[str, Any]) -> None:
    found = group_checks(_doc(case["order"]), [_vid(1, n) for n in case["group"]])
    expect = case["expect"]
    assert found.refused == expect["refused"]
    assert found.paid_check == (None if expect["paid"] is None else _vid(1, expect["paid"]))
    assert {k: v for k, v in found.shares.items()} == {
        _vid(2, int(n)): [_vid(1, c) for c in checks] for n, checks in expect["shares"].items()
    }


# The merge ------------------------------------------------------------------------------------

C = [uid(1, n) for n in range(7)]
GROUP = [C[3], C[4], C[5], C[6]]
PRICES = (4500, 8500, 4501, 4501, 4501, 8500)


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


def _table() -> p.Order:
    """Six seats split by seat; seats 1 and 2 paid their own dish in cash."""
    lines = [
        line(n, price, check_n=n).model_copy(update={"seat": n})
        for n, price in enumerate(PRICES, 1)
    ]
    return order(
        lines,
        checks=[check(n) for n in range(1, 7)],
        split_mode=p.SplitMode.by_seat,
        payments=[payment(1, 4500, check_n=1, method="cash"), payment(2, 8500, check_n=2)],
    )


def _grouped(base: p.Order, t: float, ids: list[UUID] = GROUP) -> p.Order:
    found = group_checks(base, ids)
    assert found.refused is None
    lines = base.lines
    for line_id, shares in found.shares.items():
        copy = base.model_copy(update={"lines": lines})
        lines = with_line(copy, line_id, t=t, share_check_ids=shares)
    return edit(base, t, lines=lines)


def _owed(document: p.Order) -> list[tuple[int, int, int]]:
    ordered = sorted(document.checks, key=lambda c: c.seq)
    return [(c.totals.total, c.totals.paid, c.totals.due) for c in ordered]


def test_grouped_after_two_paid_each_owes_an_equal_part_and_the_paid_stay() -> None:
    result = any_order(_table(), _grouped(_table(), 10))
    assert _owed(result) == [
        (4500, 4500, 0),
        (8500, 8500, 0),
        (5501, 0, 5501),
        (5501, 0, 5501),
        (5501, 0, 5501),
        (5500, 0, 5500),
    ]
    assert [x.id for x in result.payments] == [uid(6, 1), uid(6, 2)]
    assert result.flags == []


def test_a_group_and_a_card_and_cash_payment_on_two_devices_end_the_same() -> None:
    base = _table()
    grouped = _grouped(base, 10)
    # Device B has the group and takes one card and one cash part.
    pays = edit(
        grouped,
        20,
        payments=[
            *grouped.payments,
            payment(3, 5501, check_n=3, t=20),
            payment(4, 5501, check_n=4, t=20, method="cash"),
        ],
    )
    result = any_order(base, grouped, pays)
    assert _owed(result)[2:] == [(5501, 5501, 0), (5501, 5501, 0), (5501, 0, 5501), (5500, 0, 5500)]
    assert result.flags == []


def test_two_devices_group_different_seats_the_later_clock_wins_dish_by_dish() -> None:
    base = _table()
    four = _grouped(base, 10)
    two = _grouped(base, 20, [C[5], C[6]])
    result = any_order(base, four, two)
    shares = {x.id: x.share_check_ids for x in result.lines}
    assert shares[uid(2, 3)] == GROUP and shares[uid(2, 5)] == [C[5], C[6]]
    assert sum(c.totals.total for c in result.checks) == result.totals.total


def test_a_group_landing_on_a_check_another_device_paid_is_stored_and_flagged() -> None:
    base = _table()
    grouped = _grouped(base, 10)
    # Device B, before it saw the group, took Asiento 6's own $85.00: it now owes $55.00.
    paid_six = edit(base, 20, payments=[*base.payments, payment(3, 8500, check_n=6, t=20)])
    result = any_order(base, grouped, paid_six)
    six = next(c for c in result.checks if c.id == C[6])
    assert (six.totals.total, six.totals.paid) == (5500, 8500)
    assert SyncFlag.sync_conflict in result.flags
    assert len(result.payments) == 3
