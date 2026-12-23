"""#1440 (proposed, recommended default; contract 5.1 rule 10): the copies a fold makes of the
versions of one dish name the dish's first copy on the bill in `replaces_line_id`, which the bill
may not hold (no fold brought the dish as first rung). They are still one family, keyed by that
id, so the dish counts once however many tablets folded it there and in whatever order the
server gets their pushes."""

from itertools import permutations

from pos_documents import line, uid

from tamal_contracts.pos import OrderLine
from tamal_pos_core.replaced import families, with_superseded

SLOT = uid(2, 99)  # the dish's first copy on the bill, which it does not hold


def _copies() -> tuple[OrderLine, OrderLine]:
    # Two tablets folded two changed versions of one dish onto the bill, neither as first rung.
    one = line(1, qty="2", t=10).model_copy(update={"replaces_line_id": SLOT})
    two = line(2, qty="3", t=20).model_copy(update={"replaces_line_id": SLOT})
    return one, two


def test_lines_naming_one_missing_line_are_one_family() -> None:
    one, two = _copies()
    assert list(families([one, two]).values()) == [[one, two]]


def test_one_counts_in_any_order() -> None:
    one, two = _copies()
    first = line(3, t=5)  # an unrelated dish stays its own
    for lines in permutations([one, two, first]):
        counting = {x.id for x in with_superseded(list(lines)) if x.superseded_by is None}
        assert counting == {two.id, first.id}


def test_the_first_copy_arriving_later_joins_them() -> None:
    one, two = _copies()
    slot = line(99, qty="1", t=1)
    counting = [x.id for x in with_superseded([one, two, slot]) if x.superseded_by is None]
    assert counting == [two.id]
