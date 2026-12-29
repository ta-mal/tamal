"""TM-2111 (proposed, recommended default, waiter loop r118): a manager's PIN for a percent off the
whole bill allows the pesos shown, never more.

Ana rings 2 Cerveza ($90.00) and asks 50 % off; Marisol's PIN allows "50 % = $45.00 sobre lo pedido
ahora". The discount carries that cap (`Discount.cap`, centavos). Dishes added later never take it
past $45.00; a dish taken off lowers it under the cap; a new PIN widens it. The server holds the
cap too: a device whose amounts took more is stored and flagged `totals_mismatch`, never refused,
and a PIN-backed percent with no cap (an older app) that grew after the PIN is held
`permission_missing` for a manager to look at. Same for a join that brings dishes in (#2001).
"""

from dataclasses import replace
from decimal import Decimal as D
from uuid import UUID

from pos_documents import (
    CTX,
    ITEMS,
    MANAGER,
    STAFF,
    WAITER,
    check,
    discount,
    edit,
    event,
    line,
    order,
    priced,
    void,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, discount_amount
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

WITH_STAFF = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
BEER, MICHELADA, ALAMBRE = 4500, 6500, 14500


def pin_half(cap: int | None, *, t: float = 10) -> p.Discount:
    """50 % off the bill, given by Ana with Marisol's PIN, capped at `cap` centavos."""
    given = discount("50", t=t, by=WAITER, authorized_by=MANAGER)
    return p.Discount.model_validate({**given.model_dump(), "cap": cap})


def two_beers(off: p.Discount) -> p.Order:
    return order([line(1, BEER), line(2, BEER)], discount=off)


def grown(document: p.Order, t: float = 20) -> p.Order:
    """Ana adds a Michelada and an Alambre de res after the PIN."""
    added = [line(3, MICHELADA, t=t), line(4, ALAMBRE, t=t)]
    return edit(document, t, lines=[*document.lines, *added])


def test_the_cap_holds_when_dishes_are_added() -> None:
    bill = grown(two_beers(pin_half(4500)))
    assert bill.totals.gross == 30000
    assert bill.totals.discount == 4500
    assert bill.totals.total == 25500


def test_the_cap_is_shared_over_every_dish_and_adds_up() -> None:
    bill = grown(two_beers(pin_half(4500)))
    assert sum(x.amounts.discount for x in bill.lines) == 4500


def test_a_new_pin_raises_the_cap_to_the_new_amount() -> None:
    stored = grown(two_beers(pin_half(4500)))
    assert stored.totals.discount == 4500
    widened = edit(stored, 30, discount=pin_half(15000, t=30))
    merged = merge_order(stored, widened, WITH_STAFF)
    assert merged.document is not None
    assert merged.document.discount is not None
    assert merged.document.discount.cap == 15000
    assert merged.document.totals.discount == 15000
    assert merged.result.flags == []


def test_a_dish_taken_off_lowers_the_discount_under_the_cap() -> None:
    bill = grown(two_beers(pin_half(4500)))
    assert bill.totals.discount == 4500
    lines = bill.lines
    for gone in (line(2).id, line(3).id, line(4).id):
        lines = [x.model_copy(update={"void": void(30)}) if x.id == gone else x for x in lines]
    one_left = edit(bill, 30, lines=lines)
    assert one_left.totals.gross == BEER
    assert one_left.totals.discount == 2250


def test_the_percent_is_rounded_once_before_the_cap() -> None:
    capped = pin_half(None).model_copy(update={"percent": D("33.3333"), "cap": 1000})
    assert discount_amount(1001, capped) == 334
    assert discount_amount(9001, capped) == 1000


def test_a_cap_is_only_for_a_percent() -> None:
    try:
        p.Discount.model_validate(
            {**pin_half(None).model_dump(), "kind": "amount", "percent": None, "amount": 500,
             "cap": 400}
        )  # fmt: skip
    except ValueError as error:
        assert "only a percent carries a cap" in str(error)
    else:
        raise AssertionError("an amount discount with a cap was accepted")


def test_an_equal_split_shares_the_capped_discount() -> None:
    bill = grown(two_beers(pin_half(4500)))
    split = edit(
        bill,
        25,
        split_mode=p.SplitMode.equal,
        checks=[check(1, (1, 2), in_split=True), check(2, (2, 2), in_split=True)],
    )
    assert split.totals.discount == 4500
    assert sum(c.totals.discount for c in split.checks) == 4500
    assert sum(c.totals.total for c in split.checks) == 25500


def test_a_split_by_dish_shares_the_capped_discount() -> None:
    bill = grown(two_beers(pin_half(4500)))
    moved = [x.model_copy(update={"check_id": check(2).id}) if x.price == ALAMBRE else x
             for x in bill.lines]  # fmt: skip
    split = edit(
        bill,
        25,
        split_mode=p.SplitMode.by_item,
        checks=[check(1, in_split=True), check(2, in_split=True)],
        lines=moved,
    )
    assert sum(c.totals.discount for c in split.checks) == 4500


def device_ignoring_the_cap(document: p.Order) -> p.Order:
    """A device that keeps the cap on the discount but counts the whole 50 %."""
    assert document.discount is not None
    loose = compute_order(document.model_copy(update={"discount": pin_half(None)}))
    return loose.model_copy(update={"discount": document.discount})


def test_a_sale_over_its_cap_is_stored_at_the_cap_and_flagged_never_refused() -> None:
    sent = device_ignoring_the_cap(grown(two_beers(pin_half(4500))))
    assert sent.totals.discount == 15000
    merged = merge_order(None, sent, WITH_STAFF)
    assert merged.result.outcome is not PushOutcome.rejected
    assert merged.document is not None
    assert merged.document.totals.discount == 4500
    assert SyncFlag.totals_mismatch in merged.result.flags


def test_an_uncapped_pin_percent_that_grew_after_the_pin_is_held() -> None:
    merged = merge_order(None, grown(two_beers(pin_half(None))), WITH_STAFF)
    assert merged.result.outcome is not PushOutcome.rejected
    assert SyncFlag.permission_missing in merged.result.flags


def test_an_uncapped_pin_percent_that_did_not_grow_is_clean() -> None:
    merged = merge_order(None, two_beers(pin_half(None)), WITH_STAFF)
    assert merged.result.flags == []


def test_an_uncapped_pin_percent_with_a_dish_swapped_for_a_cheaper_one_is_clean() -> None:
    bill = two_beers(pin_half(None))
    lines = with_line(bill, line(2).id, void=void(20))
    swapped = edit(bill, 20, lines=[*lines, line(3, 2000, t=20)])
    assert swapped.totals.discount == 3250  # under the $45.00 the PIN saw
    assert merge_order(None, swapped, WITH_STAFF).result.flags == []


def test_an_uncapped_pin_percent_grown_by_taking_a_courtesy_off_is_held() -> None:
    """Review round 1: a courtesy on the Alambre, Marisol's PIN for 50 % with no cap (an older
    tablet), then the courtesy comes off: the PIN never saw the Alambre's $145.00."""
    free = discount("100", t=5).model_copy(
        update={"kind": p.DiscountKind.courtesy, "percent": None}
    )
    alambre = line(3, ALAMBRE).model_copy(update={"discount": free})
    bill = order([line(1, BEER), line(2, BEER), alambre], discount=pin_half(None))
    assert merge_order(None, bill, WITH_STAFF).result.flags == []
    paid_full = edit(bill, 30, lines=with_line(bill, line(3).id, t=30, discount=None))
    assert paid_full.totals.discount == 11750
    merged = merge_order(None, paid_full, WITH_STAFF)
    assert merged.result.outcome is not PushOutcome.rejected
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_dish_discount_added_after_an_uncapped_pin_is_held_too() -> None:
    """Strict on purpose (#2128): the dish's value at the PIN is gone once its discount changed,
    so the older tablet's order is held for a manager even though the bill's share went down."""
    bill = order([line(1, BEER), line(2, BEER), line(3, ALAMBRE)], discount=pin_half(None))
    assert merge_order(None, bill, WITH_STAFF).result.flags == []
    ten = discount("10", t=30)
    cheaper = edit(bill, 30, lines=with_line(bill, line(3).id, t=30, discount=ten))
    # $14.50 off the Alambre, then 50 % of $220.50 = $110.25, under the $117.50 the PIN saw
    assert bill.totals.discount == 11750
    assert cheaper.totals.discount == 1450 + 11025
    merged = merge_order(None, cheaper, WITH_STAFF)
    assert merged.result.outcome is not PushOutcome.rejected
    assert SyncFlag.permission_missing in merged.result.flags


def test_a_percent_given_by_a_person_who_may_discount_may_grow() -> None:
    mine = discount("50", t=10, by=MANAGER)
    merged = merge_order(None, grown(two_beers(mine)), WITH_STAFF)
    assert merged.result.flags == []
    assert merged.document is not None
    assert merged.document.totals.discount == 15000


def test_a_capped_pin_percent_that_grew_is_not_held() -> None:
    merged = merge_order(None, grown(two_beers(pin_half(4500))), WITH_STAFF)
    assert merged.result.flags == []


# #2001: a join brings dishes into a bill with a whole-bill percent -----------------------------


def joined(off: p.Discount, *, authorized_by: UUID | None = None) -> p.Order:
    """Mesa 4's Alambre joins into Mesa 5, which had 50 % off its two beers."""
    target = two_beers(off)
    copy = line(500, ALAMBRE, t=40, item=1)
    join = event(500, "merged_in", t=40, authorized_by=authorized_by)
    return priced(
        edit(target, 40, lines=[*target.lines, copy]).model_copy(
            update={"events": [*target.events, join]}
        )
    )


def test_a_join_into_a_capped_bill_keeps_the_discount_at_the_cap() -> None:
    """#2001's PIN at the join still applies (the tablet gives the percent again on it, next test); with
    it the bill is clean and the joined Alambre never pushes the discount past the cap."""
    merged = merge_order(None, joined(pin_half(4500), authorized_by=MANAGER), WITH_STAFF)
    assert merged.document is not None
    assert merged.document.totals.gross == 23500
    assert merged.document.totals.discount == 4500
    assert merged.result.flags == []


def test_the_join_s_pin_giving_the_percent_again_with_a_new_cap_is_clean() -> None:
    """The tablet's join on a manager's PIN gives the capped percent again at the join's instant
    with its new worth (TM-2111 with #2001): the Alambre is covered, nothing is held."""
    bill = joined(pin_half(4500), authorized_by=MANAGER)
    again = pin_half(11750, t=40)
    merged = merge_order(None, priced(edit(bill, 40, discount=again)), WITH_STAFF)
    assert merged.document is not None
    assert merged.document.totals.discount == 11750
    assert merged.result.flags == []


def test_a_join_into_an_uncapped_pin_bill_is_held_even_with_a_pin_on_the_join() -> None:
    """An older tablet's uncapped percent grows with the Alambre past what the PIN saw: held."""
    merged = merge_order(None, joined(pin_half(None), authorized_by=MANAGER), WITH_STAFF)
    assert merged.result.outcome is not PushOutcome.rejected
    assert SyncFlag.permission_missing in merged.result.flags
