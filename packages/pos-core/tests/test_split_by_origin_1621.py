"""#1621 (proposed, recommended default, waiter loop r14): "Por mesa de origen" is a split by dish
the tablet saves like any other (contract 5.3 rule 5), so it merges by the rules every split
follows: two devices, one splitting the joined bill by origin and one adding a dish after the join,
end the same in either order of arrival, and the dish added reads as shared on both."""

from uuid import UUID

from pos_documents import CTX, TABLE, at, check, edit, line, order, uid, with_line

from tamal_contracts import pos as p
from tamal_pos_core import merge_order
from tamal_pos_core.line_origins import SHARED, line_origins, origin_split

MESA_2 = UUID(int=6)
SOURCE = uid(9, 2)
JOIN_T = 60


def _joined() -> tuple[p.Order, dict[UUID, p.Order]]:
    """Mesa 1 (line 1, rung at 0 s) and Mesa 2's dish (line 2 there) joined in at 60 s as line 3."""
    source = order(
        [line(2, 2500, t=5)], id=SOURCE, table_id=MESA_2, table_label="2", folio="A-0002"
    )
    copy = line(3, 2500, t=JOIN_T)
    joined = p.OrderEvent(
        id=uid(7, 1),
        kind=p.OrderEventKind.merged_in,
        at=at(JOIN_T),
        by=UUID(int=11),
        device_id=UUID(int=20),
        data={
            "from_order_id": str(SOURCE),
            "line_count": 1,
            "copy_of": [{"copy": str(copy.id), "dish": str(uid(2, 2)), "line": str(uid(2, 2))}],
        },
    )
    target = order(
        [line(1, 1000), copy], events=[joined], table_id=TABLE, table_label="1", t=JOIN_T
    )
    return target, {SOURCE: source}


def _stored(stored: p.Order | None, pushed: p.Order) -> p.Order:
    merged = merge_order(stored, pushed, CTX)
    assert merged.document is not None, merged.result
    return merged.document


def _split_by_origin(doc: p.Order, bills: dict[UUID, p.Order], t: float) -> p.Order:
    split = origin_split(doc, bills)
    assert split is not None
    checks = [check(1), check(2, device=1)]
    ids = {1: checks[0].id, 2: checks[1].id}
    lines = doc.lines
    for line_id, seq in split.placement.items():
        lines = with_line(doc.model_copy(update={"lines": lines}), line_id, t=t, check_id=ids[seq])
    return edit(doc, t, split_mode=p.SplitMode.by_item, checks=checks, lines=lines)


def test_a_split_by_origin_and_a_dish_added_after_the_join_end_the_same_in_either_order() -> None:
    target, bills = _joined()
    stored = _stored(None, target)
    a = _split_by_origin(stored, bills, t=90)
    b = edit(stored, 95, lines=[*stored.lines, line(4, 800, t=95)])

    a_then_b = _stored(_stored(stored, a), b)
    b_then_a = _stored(_stored(stored, b), a)

    def facts(doc: p.Order) -> object:
        return (
            doc.split_mode,
            [(c.id, c.seq, c.in_split) for c in doc.checks],
            [(x.id, x.check_id) for x in doc.lines],
            [c.totals.total for c in sorted(doc.checks, key=lambda c: c.seq)],
        )

    assert facts(a_then_b) == facts(b_then_a)
    # Mesa 1's dish and the one added after the join on check 1, Mesa 2's on check 2.
    seq_of = {c.id: c.seq for c in a_then_b.checks}
    assert {x.id: seq_of[x.check_id] for x in a_then_b.lines} == {
        uid(2, 1): 1,
        uid(2, 3): 2,
        uid(2, 4): 1,
    }
    for doc in (a_then_b, b_then_a):
        origins = line_origins(doc, bills)
        assert origins.by_line[uid(2, 4)] == SHARED
        assert [t.label for t in origins.tables] == ["1", "2"]
