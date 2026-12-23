"""#1440 (proposed, recommended default; contract 5.1 rule 10): the copies a fold makes of the
versions of one dish name the dish's first copy on the bill in `replaces_line_id`, which the bill
may not hold (no fold brought the dish as first rung). They are still one family, keyed by that
id, so the dish counts once however many tablets folded it there and in whatever order the
server gets their pushes."""

from itertools import permutations

from pos_documents import event, line, order, uid
from pydantic import JsonValue

from tamal_contracts.pos import OrderLine
from tamal_pos_core.references import redact_order_texts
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


def test_the_copies_a_join_names_reach_every_tablet_unmasked() -> None:
    # An id whose digits read as a card number: masked in a key, kept as a value.
    card_like = "bc151d99-1c2b-54ef-8992-871546585826"
    copy_of: list[JsonValue] = [{"copy": card_like, "dish": str(uid(2, 1)), "line": card_like}]
    merged_in = event(1, "merged_in").model_copy(update={"data": {"copy_of": copy_of}})
    out, hit = redact_order_texts(order([line(1)]).model_copy(update={"events": [merged_in]}))
    assert not hit
    assert out.events[0].data == {"copy_of": copy_of}


def test_a_line_beats_the_one_it_replaces_whatever_their_clocks() -> None:
    # Two tablets folded one dish onto the bill with one id; the server keeps whichever copy
    # reached it first, and its `created_at` is that tablet's. A change made on the bill (one
    # more) names the copy: it counts whichever copy the server kept.
    change = line(2, qty="2", t=20).model_copy(update={"replaces_line_id": SLOT})
    for copy_at in (10, 30):
        copy = line(99, t=copy_at)
        for lines in permutations([copy, change]):
            counting = [x.id for x in with_superseded(list(lines)) if x.superseded_by is None]
            assert counting == [change.id]
