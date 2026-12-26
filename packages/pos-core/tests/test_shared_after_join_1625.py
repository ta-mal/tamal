"""#1625 (proposed, recommended default): "Por mesa de origen" shares what was asked for after the
join ("Compartido") by every table's check in equal parts, with #1618's shared dish: the checks by
`seq`, the first taking the leftover centavos. It is saved as an ordinary split by dish with
`share_check_ids`, so it merges by the rules every share follows: any order of arrival ends the
same, a later move or unshare wins by its clock, and a check already paid keeps its payment (a
share changed after it is stored and held, never refused)."""

from itertools import permutations
from uuid import UUID

from pos_documents import CTX, TABLE, at, check, edit, line, order, payment, uid, with_line

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.line_origins import SHARED, line_origins, origin_split

MESA_2, MESA_3 = UUID(int=6), UUID(int=7)
BILL_2, BILL_3 = uid(9, 2), uid(9, 3)
OWN, FROM_2, FROM_3, AFTER = uid(2, 1), uid(2, 3), uid(2, 4), uid(2, 5)
CHECKS = [check(1), check(2, device=1), check(3, device=1)]
C1, C2, C3 = (c.id for c in CHECKS)


def _merged_in(n: int, t: float, source: UUID, copies: list[tuple[UUID, UUID]]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(7, n),
        kind=p.OrderEventKind.merged_in,
        at=at(t),
        by=UUID(int=11),
        device_id=UUID(int=20),
        data={
            "from_order_id": str(source),
            "line_count": len(copies),
            "copy_of": [{"copy": str(c), "dish": str(d), "line": str(d)} for c, d in copies],
        },
    )


def _chain() -> tuple[p.Order, dict[UUID, p.Order]]:
    """Mesa 3 (line 31, $40.00) joined into Mesa 2 (line 21, $30.00) at 30 s, then Mesa 2 into
    Mesa 1 (line 1, $20.00) at 60 s; a dish of $10.00 (line 5) asked for after, at 90 s."""
    mesa3 = order(
        [line(31, 4000, t=5)], id=BILL_3, table_id=MESA_3, table_label="3", folio="A-0003"
    )
    mesa2 = order(
        [line(21, 3000, t=10), line(22, 4000, t=30)],
        id=BILL_2,
        table_id=MESA_2,
        table_label="2",
        folio="A-0002",
        events=[_merged_in(2, 30, BILL_3, [(uid(2, 22), uid(2, 31))])],
    )
    target = order(
        [line(1, 2000), line(3, 3000, t=60), line(4, 4000, t=60), line(5, 1000, t=90)],
        table_id=TABLE,
        table_label="1",
        events=[_merged_in(1, 60, BILL_2, [(FROM_2, uid(2, 21)), (FROM_3, uid(2, 31))])],
        t=90,
    )
    return target, {BILL_2: mesa2, BILL_3: mesa3}


def server(*pushes: p.Order) -> p.Order:
    stored: p.Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected, merged.result
        stored = merged.document
    assert stored is not None
    return stored


def any_order(base: p.Order, *devices: p.Order) -> p.Order:
    results = [server(base, *arrival) for arrival in permutations(devices)]
    assert all(result == results[0] for result in results)
    return results[0]


def _by_origin(doc: p.Order, bills: dict[UUID, p.Order], t: float) -> p.Order:
    """What a tablet saves on "Por mesa de origen": each dish on its table's check, the shared
    ones on every check (their own check the first)."""
    split = origin_split(doc, bills)
    assert split is not None
    ids = {c.seq: c.id for c in CHECKS[: split.count]}
    lines = doc.lines
    for line_id, seq in split.placement.items():
        shares = sorted(ids[n] for n in split.shares.get(line_id, []))
        lines = with_line(
            doc.model_copy(update={"lines": lines}),
            line_id,
            t=t,
            check_id=ids[seq],
            share_check_ids=shares,
        )
    return edit(doc, t, split_mode=p.SplitMode.by_item, checks=CHECKS[: split.count], lines=lines)


def _totals(doc: p.Order) -> list[int]:
    return [c.totals.total for c in sorted(doc.checks, key=lambda c: c.seq)]


def test_a_dish_after_a_chained_join_is_shared_by_three_tables_the_first_takes_the_centavo() -> (
    None
):
    target, bills = _chain()
    assert line_origins(target, bills).by_line[AFTER] == SHARED
    split = origin_split(target, bills)
    assert split is not None
    assert (split.count, split.shared, split.shares) == (3, [AFTER], {AFTER: [1, 2, 3]})
    done = server(target, _by_origin(server(target), bills, t=100))
    after = next(x for x in done.lines if x.id == AFTER)
    assert (after.check_id, after.share_check_ids) == (C1, sorted([C1, C2, C3]))
    # $10.00 in three: $3.34, $3.33, $3.33; each table pays its own dishes plus its part.
    assert _totals(done) == [2000 + 334, 3000 + 333, 4000 + 333]
    assert sum(_totals(done)) == done.totals.total == 10000
    assert done.flags == []


def test_a_split_by_origin_and_a_dish_added_after_it_end_the_same_in_any_order() -> None:
    target, bills = _chain()
    stored = server(target)
    split = _by_origin(stored, bills, t=100)
    later = edit(stored, 95, lines=[*stored.lines, line(6, 500, t=95)])
    result = any_order(stored, split, later)
    after = next(x for x in result.lines if x.id == AFTER)
    assert after.share_check_ids == sorted([C1, C2, C3])
    assert sum(_totals(result)) == result.totals.total == 10500


def test_the_waiter_can_still_move_or_unshare_a_compartido_dish_the_later_clock_wins() -> None:
    target, bills = _chain()
    split = server(target, _by_origin(server(target), bills, t=100))
    moved = edit(split, 120, lines=with_line(split, AFTER, t=120, check_id=C3, share_check_ids=[]))
    shared_two = edit(
        split, 110, lines=with_line(split, AFTER, t=110, check_id=C1, share_check_ids=[C1, C2])
    )
    result = any_order(split, moved, shared_two)
    after = next(x for x in result.lines if x.id == AFTER)
    assert (after.check_id, after.share_check_ids) == (C3, [])
    assert _totals(result) == [2000, 3000, 5000]
    # Shared by two only: $5.00 each.
    two = server(split, shared_two)
    assert _totals(two) == [2500, 3500, 4000]


def test_a_check_paid_after_the_split_keeps_its_payment_when_another_device_unshares() -> None:
    target, bills = _chain()
    split = server(target, _by_origin(server(target), bills, t=100))
    assert _totals(split)[1] == 3333
    pays = edit(split, 110, payments=[payment(1, 3333, check_n=2, t=110)])
    pays = pays.model_copy(
        update={"payments": [x.model_copy(update={"check_id": C2}) for x in pays.payments]}
    )
    unshares = edit(
        split, 120, lines=with_line(split, AFTER, t=120, check_id=C1, share_check_ids=[])
    )
    result = any_order(split, pays, unshares)
    two = next(c for c in result.checks if c.id == C2)
    # The payment keeps its check; it now owes less than it was paid: stored, and a person looks.
    assert (two.totals.paid, two.totals.total) == (3333, 3000)
    assert SyncFlag.sync_conflict in result.flags
    assert [x.id for x in result.payments] == [uid(6, 1)]
    assert result.updated_at >= at(120)
