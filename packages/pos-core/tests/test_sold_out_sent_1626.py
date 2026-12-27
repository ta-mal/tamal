"""#1626 (proposed, recommended default): a dish sent to the kitchen while the location held it
"agotado" (sold out). The server never refuses the sale: it stores the order and flags it
`sold_out_sent`, for the kitchen and the manager. The flag is raised once, when the server first
learns that a line went to the kitchen (`sent_at`) at or after the instant its dish was marked
agotado, and it stays (`STICKY`): the dish coming back never clears it."""

import datetime as dt
from dataclasses import replace

from pos_documents import CTX, ITEMS, at, line, order, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import Merged, PushContext, merge_order
from tamal_pos_core.flags import STICKY

GRINGA, TACO = ITEMS[0], ITEMS[1]
MARKED = at(60)  # the manager marked the Gringa agotado one minute in
OUT = replace(CTX, sold_out={GRINGA: MARKED})


def sent(one: p.OrderLine, t: float) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(t)})


def pushed(
    document: p.Order, ctx: PushContext = OUT, stored: p.Order | None = None
) -> Merged[p.Order]:
    merged = merge_order(stored, document, ctx)
    assert merged.result.outcome is not PushOutcome.rejected
    return merged


def doc(merged: Merged[p.Order]) -> p.Order:
    assert merged.document is not None
    return merged.document


def test_a_gringa_sent_after_it_ran_out_is_stored_and_flagged() -> None:
    merged = pushed(order([sent(line(1, 12000, t=90), 120)]))
    assert merged.result.outcome is PushOutcome.applied
    assert [x.id for x in doc(merged).lines] == [line(1).id]
    assert merged.result.flags == [SyncFlag.sold_out_sent]
    assert doc(merged).flags == [SyncFlag.sold_out_sent]


def test_the_flag_is_one_that_happened_and_stays() -> None:
    assert SyncFlag.sold_out_sent in STICKY


def test_a_gringa_sent_before_the_mark_raises_nothing() -> None:
    assert pushed(order([sent(line(1, 12000, t=10), 30)])).result.flags == []


def test_a_dish_still_on_the_menu_raises_nothing() -> None:
    taco = line(1, 12000, item=1, t=90)
    assert pushed(order([sent(taco, 120)])).result.flags == []


def test_an_unsent_line_of_a_sold_out_dish_raises_nothing_until_it_is_sent() -> None:
    unsent = order([line(1, 12000, t=90)])
    first = pushed(unsent)
    assert first.result.flags == []
    then = pushed(order([sent(line(1, 12000, t=90), 120)], t=120), stored=first.document)
    assert then.result.flags == [SyncFlag.sold_out_sent]


def test_a_line_the_server_already_holds_as_sent_is_not_flagged_again() -> None:
    before = merge_order(None, order([sent(line(1, 12000, t=10), 30)]), CTX).document
    again = pushed(order([sent(line(1, 12000, t=10), 30)], t=200), stored=before)
    assert again.result.flags == []


def test_the_flag_stays_when_the_dish_comes_back() -> None:
    first = pushed(order([sent(line(1, 12000, t=90), 120)]))
    back = replace(CTX, sold_out={})
    later = order([sent(line(1, 12000, t=90), 120), line(2, 9000, item=1, t=300)], t=300)
    assert pushed(later, back, first.document).result.flags == [SyncFlag.sold_out_sent]


def test_a_mark_with_no_instant_counts_for_any_send() -> None:
    unknown = replace(CTX, sold_out={GRINGA: None})
    assert pushed(order([sent(line(1, 12000), 5)]), unknown).result.flags == [
        SyncFlag.sold_out_sent
    ]


def test_without_the_list_the_flag_is_never_raised() -> None:
    assert pushed(order([sent(line(1, 12000, t=90), 120)]), CTX).result.flags == []


def test_a_void_arriving_first_or_last_ends_the_same() -> None:
    """The kitchen got the dish either way: a void (or which push brings it) changes nothing."""
    gone = sent(line(1, 12000, t=90), 120).model_copy(update={"void": void(150)})
    together = pushed(order([gone], t=150))
    first = pushed(order([sent(line(1, 12000, t=90), 120)], t=120))
    apart = pushed(order([gone], t=150), stored=first.document)
    assert together.result.flags == apart.result.flags == [SyncFlag.sold_out_sent]
    assert doc(together).lines == doc(apart).lines


def test_two_lines_on_two_tablets_flag_the_order_once() -> None:
    both = order([sent(line(1, 12000, t=90), 120), sent(line(2, 12000, t=95, device=1), 121)])
    assert pushed(both).result.flags == [SyncFlag.sold_out_sent]


def test_the_mark_and_the_send_compare_instants_not_wall_clock_text() -> None:
    """A mark stamped in UTC and a send stamped at the restaurant's offset are one timeline."""
    utc = replace(CTX, sold_out={GRINGA: MARKED.astimezone(dt.UTC)})
    assert pushed(order([sent(line(1, 12000, t=90), 60)]), utc).result.flags == [
        SyncFlag.sold_out_sent
    ]
    assert pushed(order([sent(line(1, 12000, t=10), 59)]), utc).result.flags == []


def test_a_gringa_sent_after_its_por_hoy_mark_ended_raises_nothing_1728() -> None:
    """#1728: a mark "Por hoy" ends at the next business day's start (`sold_out_ends`): a dish
    sent from then on was for sale, though the mark is still the one the server holds; one sent
    while the mark held, arriving after it ended, is still flagged."""
    ends = replace(OUT, sold_out_ends={GRINGA: at(300)})
    assert pushed(order([sent(line(1, 12000, t=290), 300)]), ends).result.flags == []
    assert pushed(order([sent(line(1, 12000, t=90), 299)]), ends).result.flags == [
        SyncFlag.sold_out_sent
    ]
