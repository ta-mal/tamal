"""#2018 (proposed, recommended default, waiter loop r103): a family lunch where the grandparents
paid their check first. The other seats are regrouped by family in "Dividir" and the flan "al
centro" is shared by the four families, to the centavo, while the paid check and its dishes stay
exactly as they were; the server merges it fact by fact and flags nothing."""

import json
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, edit, line, order, payment, priced, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.regroup import center_checks, regroup

VECTORS = json.loads(
    (Path(__file__).parent / "vectors" / "regroup.json").read_text(encoding="utf-8")
)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _vid(kind: int, n: int) -> UUID:
    return UUID(f"00000000-0000-0000-{kind:04x}-{n:012x}")


def _doc(spec: dict[str, Any]) -> p.Order:
    """The order of a case, priced; a payment that stands pays its check (half if `owing`)."""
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
    for n, check_n, seat, shares, voided, price in spec["lines"]:
        base = line(n, price, check_n=check_n).model_dump(mode="json")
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
    document = order().model_dump(mode="json") | {
        "split_mode": spec["split"],
        "status": "open",
        "checks": checks,
        "lines": lines,
        "payments": [],
    }
    unpaid = priced(p.Order.model_validate(document))
    owes = {c.id: c.totals.total for c in unpaid.checks}
    payments = []
    for i, (check_n, reversed_) in enumerate(spec["payments"], 1):
        whole = owes.get(_vid(1, check_n), 0)
        amount = whole // 2 if check_n in spec["owing"] else whole
        base = payment(i, max(amount, 1)).model_dump(mode="json")
        base["check_id"] = str(_vid(1, check_n))
        if reversed_:
            base["reversal"] = {
                "at": base["created_at"],
                "by": base["created_by"],
                "reason_code": "x",
            }
        payments.append(base)
    document |= {
        "payments": payments,
        "status": spec["status"],
        "closed_at": order().opened_at.isoformat() if closed else None,
    }
    return priced(p.Order.model_validate(document))


def _choice(case: dict[str, Any]) -> tuple[int, dict[UUID, int], dict[UUID, list[int]]]:
    choice = case["choice"]
    place = {_vid(2, int(n)): seq for n, seq in choice["place"].items()}
    share = {_vid(2, int(n)): seqs for n, seqs in choice["share"].items()}
    return choice["count"], place, share


def _saved(
    document: p.Order,
    count: int,
    places: Mapping[UUID, tuple[int, Sequence[int]]],
    t: float | None = None,
) -> p.Order:
    """What the tablet saves (`splitByItem`): the first `count` checks of the split keep their ids
    and number, each dish where the plan puts it, a split by dish. With `t`, as a device at second
    `t`: the split's clock and the clock of every dish that moves (only those) move too."""
    kept = sorted((c for c in document.checks if c.in_split), key=lambda c: (c.seq, str(c.id)))
    ids = [c.id for c in kept[:count]]
    checks = [
        c.model_copy(update={"seq": n, "in_split": True}) for n, c in enumerate(kept[:count], 1)
    ]
    lines = list(document.lines)
    for line_id, (seq, shares) in places.items():
        now = next(x for x in lines if x.id == line_id)
        check_id = ids[seq - 1]
        share_ids = sorted((ids[s - 1] for s in shares), key=str)
        if now.check_id == check_id and now.share_check_ids == share_ids:
            continue
        lines = with_line(
            document.model_copy(update={"lines": lines}),
            line_id,
            t=t,
            check_id=check_id,
            share_check_ids=share_ids,
        )
    if t is not None:
        return edit(document, t, split_mode=p.SplitMode.by_item, checks=checks, lines=lines)
    return priced(
        document.model_copy(
            update={"split_mode": p.SplitMode.by_item, "checks": checks, "lines": lines}
        )
    )


@pytest.mark.parametrize("case", VECTORS["regroup"], ids=lambda c: c["name"])
def test_the_shared_vectors_regroup(case: dict[str, Any]) -> None:
    document = _doc(case["order"])
    count, place, share = _choice(case)
    found = regroup(document, count, place, share)
    expect = case["expect"]
    assert found.refused == expect["refused"]
    assert found.seq == expect["check"]
    assert found.count == expect["count"]
    places = {_vid(2, int(n)): (seq, shares) for n, (seq, shares) in expect["places"].items()}
    assert {k: (s, list(v)) for k, (s, v) in found.places.items()} == places
    if expect["owed"] is not None:
        saved = _saved(document, found.count, places)
        owed = [[c.totals.total, c.totals.paid] for c in sorted(saved.checks, key=lambda c: c.seq)]
        assert owed == expect["owed"]
        assert sum(c.totals.total for c in saved.checks) == saved.totals.total


@pytest.mark.parametrize("case", VECTORS["center"], ids=lambda c: c["name"])
def test_the_shared_vectors_center(case: dict[str, Any]) -> None:
    found = center_checks(_doc(case["order"]))
    assert found == [_vid(1, n) for n in case["expect"]]


# The merge ------------------------------------------------------------------------------------


def _r103() -> p.Order:
    """Nine checks by dish; check 1 (the grandparents, two dishes) paid; the flan shared by the
    eight others."""
    case = VECTORS["regroup"][0]
    return _doc(case["order"])


def test_the_regroup_merges_with_no_flag_and_the_paid_check_stays_paid() -> None:
    base = _r103()
    count, place, share = _choice(VECTORS["regroup"][0])
    found = regroup(base, count, place, share)
    assert found.refused is None
    # 20 minutes after the cobro: past the clock-skew tolerance, so a flag would show.
    pushed = _saved(base, found.count, found.places, t=1200)
    merged = merge_order(base, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected
    result = merged.document
    assert result is not None
    first = next(c for c in result.checks if c.seq == 1)
    assert (first.totals.total, first.totals.paid, first.totals.due) == (17000, 17000, 0)
    assert first.status is p.CheckStatus.paid
    assert [c.totals.total for c in sorted(result.checks, key=lambda c: c.seq)][1:] == [
        18126,
        18125,
        18125,
        18125,
    ]
    assert result.flags == []


@pytest.mark.parametrize(
    ("moved", "to"),
    [(2, 2), (3, 1)],
    ids=["a paid dish moved off the paid check", "a dish moved onto the paid check"],
)
def test_a_pushed_regroup_that_changes_the_paid_check_is_flagged(moved: int, to: int) -> None:
    """The tablet refuses these (`line_paid`, `check_paid`); a tablet that sends one anyway (an
    older or tampered one) is stored and flagged, never refused: the paid check is then paid more
    than it owes, or owes a dish after its cobro. The regroup comes 20 minutes after the cobro,
    past the merge's clock-skew tolerance (#1748)."""
    base = _r103()
    count, place, share = _choice(VECTORS["regroup"][0])
    found = regroup(base, count, place, share)
    places = dict(found.places)
    places[_vid(2, moved)] = (to, ())
    pushed = _saved(base, found.count, places, t=1200)
    merged = merge_order(base, pushed, CTX)
    assert merged.result.outcome is not PushOutcome.rejected
    result = merged.document
    assert result is not None
    first = next(c for c in result.checks if c.seq == 1)
    assert first.totals.total != first.totals.paid
    assert SyncFlag.sync_conflict in result.flags


def test_each_family_pays_its_part_after_the_regroup() -> None:
    base = _r103()
    count, place, share = _choice(VECTORS["regroup"][0])
    found = regroup(base, count, place, share)
    regrouped = _saved(base, found.count, found.places, t=1200)
    cash = payment(2, 18126, t=1260, method="cash").model_copy(update={"check_id": _vid(1, 2)})
    pays = edit(regrouped, 1260, payments=[*regrouped.payments, cash])
    stored = merge_order(base, regrouped, CTX).document
    result = merge_order(stored, pays, CTX).document
    assert result is not None
    assert result.flags == []
    assert result.totals.due == 3 * 18125
