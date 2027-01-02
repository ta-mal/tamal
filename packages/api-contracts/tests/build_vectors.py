"""Builds vectors/totals.json: orders whose amounts are right, for every implementation to pass.

    uv run python packages/api-contracts/tests/build_vectors.py

Each case is a complete Order document plus `expect`, a few numbers worked out by hand. An
implementation of the money rules passes when, for every case, recomputing the order's amounts
from its facts gives back exactly the document. To add a case: add it to CASES with its
hand-computed `expect`, run this file, commit the JSON.
"""

import datetime as dt
import json
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.money import compute_order

TARGET = Path(__file__).resolve().parents[1] / "vectors" / "totals.json"
T0 = dt.datetime(2026, 12, 1, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
STAFF, DEVICE, LOC, SHIFT = (UUID(int=n) for n in (1, 2, 3, 4))
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)


def _id(kind: int, n: int) -> UUID:
    return UUID(int=kind * 1000 + n)


def check(n: int, part: tuple[int, int] | None = None) -> p.Check:
    equal = p.EqualPart(part=part[0], parts=part[1]) if part else None
    return p.Check(id=_id(1, n), seq=n, status=p.CheckStatus.open, totals=ZERO, equal_part=equal)


def line(
    n: int,
    price: int,
    qty: str = "1",
    *,
    check_n: int = 1,
    rate: str = "0.16",
    mods: tuple[int, ...] = (),
    mod_qty: tuple[int, ...] = (),
    discount: p.Discount | None = None,
    void: bool = False,
    seat: int | None = None,
    shares: tuple[int, ...] = (),
    kind: str | None = None,
) -> p.OrderLine:
    """`mods` are the options' price deltas; `mod_qty` how many times each was taken (#1905),
    1 for any it leaves out. `kind` (TM-2277): the menu item's kind when rung, or none."""
    return p.OrderLine(
        kind=MenuItemKind(kind) if kind else None,
        seat=seat,
        share_check_ids=[_id(1, n) for n in shares],
        id=_id(2, n),
        menu_item_id=_id(3, n),
        name=f"Item {n}",
        qty=D(qty),
        price=price,
        tax_rate=D(rate),
        check_id=_id(1, check_n),
        created_at=T0,
        created_by=STAFF,
        device_id=DEVICE,
        modifiers=[
            p.LineModifier(
                group_id=_id(4, i),
                option_id=_id(5, i),
                name=f"Mod {i}",
                price_delta=delta,
                qty=mod_qty[i] if i < len(mod_qty) else 1,
            )
            for i, delta in enumerate(mods)
        ],
        discount=discount,
        void=p.LineVoid(at=T0, by=STAFF, reason_code="wrong_item", was_prepared=False)
        if void
        else None,
        amounts=NONE,
    )


def disc(
    kind: str,
    *,
    percent: str | None = None,
    amount: int | None = None,
    qty: int | None = None,
    cap: int | None = None,
    scope: str | None = None,
) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind(kind),
        percent=D(percent) if percent else None,
        amount=amount,
        qty=qty,
        cap=cap,
        scope=p.DiscountScope(scope) if scope else None,
        reason_code="promo",
        at=T0,
        by=STAFF,
    )


def pay(
    n: int, check_n: int, method: str, amount: int, tip: int = 0, tendered: int | None = None
) -> p.Payment:
    change = tendered - amount - tip if tendered is not None else None
    return p.Payment(
        id=_id(6, n),
        check_id=_id(1, check_n),
        shift_id=SHIFT,
        method=p.PaymentMethod(method),
        amount=amount,
        tip=tip,
        tendered=tendered,
        change=change,
        created_at=T0,
        created_by=STAFF,
        device_id=DEVICE,
    )


def order(
    lines: list[p.OrderLine],
    *,
    checks: list[p.Check] | None = None,
    split: str = "none",
    discount: p.Discount | None = None,
    payments: list[p.Payment] | None = None,
) -> p.Order:
    return p.Order(
        id=_id(9, 1),
        location_id=LOC,
        business_date=T0.date(),
        folio="A-0001",
        channel=p.OrderChannel.dine_in,
        status=p.OrderStatus.open,
        split_mode=p.SplitMode(split),
        opened_at=T0,
        opened_by=STAFF,
        assigned_to=STAFF,
        device_id=DEVICE,
        updated_at=T0,
        checks=checks or [check(1)],
        lines=lines,
        discount=discount,
        payments=payments or [],
        totals=ZERO,
    )


# name, why it exists, the order, numbers worked out by hand
CASES: list[tuple[str, str, p.Order, dict[str, Any]]] = [
    (
        "simple",
        "2 x $28.00. IVA inside 56.00 is 56.00 - 48.28 = 7.72.",
        order([line(1, 2800, "2")]),
        {"total": 5600, "tax": 772, "subtotal": 4828},
    ),
    (
        "modifiers",
        "$35 + $5 + $15 = $55.00. IVA is 55.00 - 47.41 = 7.59.",
        order([line(1, 3500, mods=(500, 1500))]),
        {"total": 5500, "tax": 759},
    ),
    (
        "modifiers_repeated",
        "#1905: 2 combos at $99.00, each with Pastor taken twice at +$5.00 and a free "
        "Horchata: (99 + 2 x 5) x 2 = $218.00. IVA is 218.00 - 187.93 = 30.07.",
        order([line(1, 9900, "2", mods=(500, 0), mod_qty=(2, 1))]),
        {"total": 21800, "tax": 3007, "gross": 21800},
    ),
    (
        "by_weight",
        "0.350 kg at $420.00 per kg = $147.00.",
        order([line(1, 42000, "0.350")]),
        {"total": 14700, "tax": 2028},
    ),
    (
        "round_half_up",
        "0.125 x $0.20 = 2.5 centavos, which rounds up to 3.",
        order([line(1, 20, "0.125", rate="0")]),
        {"total": 3, "tax": 0},
    ),
    (
        "zero_rate",
        "An item with no IVA: tax is 0 and subtotal equals total.",
        order([line(1, 2500, "2", rate="0")]),
        {"total": 5000, "tax": 0, "subtotal": 5000},
    ),
    (
        "line_percent_discount",
        "10 % of $33.33 is 333.3 centavos, rounded to 333. Net $30.00.",
        order([line(1, 3333, discount=disc("percent", percent="10"))]),
        {"total": 3000, "discount": 333, "gross": 3333, "tax": 414},
    ),
    (
        "line_amount_discount_capped",
        "A $50 discount on a $30 line takes off only $30.",
        order([line(1, 3000, discount=disc("amount", amount=5000)), line(2, 1000)]),
        {"total": 1000, "discount": 3000},
    ),
    (
        "courtesy_line",
        "A courtesy is free but stays on the order: it shows as a discount.",
        order([line(1, 5500, discount=disc("courtesy")), line(2, 2800)]),
        {"total": 2800, "discount": 5500},
    ),
    (
        "courtesy_some_units",
        "#1744: a courtesy on 1 of 2 Gringas at $85.00 takes one unit's even share of the "
        "line, $85.00; with a $45.00 beer the bill is $130.00.",
        order([line(1, 8500, "2", discount=disc("courtesy", qty=1)), line(2, 4500)]),
        {"total": 13000, "discount": 8500},
    ),
    (
        "courtesy_some_units_modifiers",
        "#1744: 2 of 3 at $40.00 with a $5.00 extra each: the comped units take their extras "
        "too, $90.00; IVA inside the $45.00 left is 45.00 - 38.79 = 6.21.",
        order([line(1, 4000, "3", mods=(500,), discount=disc("courtesy", qty=2))]),
        {"total": 4500, "discount": 9000, "tax": 621},
    ),
    (
        "courtesy_units_not_fewer",
        "#1744: a courtesy on as many units as the line has (or more) makes the line free whole.",
        order([line(1, 8500, "2", discount=disc("courtesy", qty=2)), line(2, 4500)]),
        {"total": 4500, "discount": 17000},
    ),
    (
        "courtesy_units_weighed",
        "#1744: a dish sold by weight has no units: a courtesy with qty makes it free whole.",
        order([line(1, 20000, "1.5", discount=disc("courtesy", qty=1)), line(2, 4500)]),
        {"total": 4500, "discount": 30000},
    ),
    (
        "courtesy_units_order_discount",
        "#1744: 10 % off the order comes off what the courtesy left: 85.00 + 45.00 = 130.00, "
        "13.00 shared 8.50 : 4.50.",
        order(
            [line(1, 8500, "2", discount=disc("courtesy", qty=1)), line(2, 4500)],
            discount=disc("percent", percent="10"),
        ),
        {"total": 11700, "discount": 9800},
    ),
    (
        "percent_capped",
        "TM-2111: 50 % allowed by a manager's PIN at $45.00 on two $45.00 beers; a $65.00 "
        "Michelada and a $145.00 Alambre come later: 50 % of $300.00 is $150.00, held at the "
        "$45.00 cap and shared 6.75 : 6.75 : 9.75 : 21.75 by what each dish costs, total $255.00.",
        order(
            [line(1, 4500), line(2, 4500), line(3, 6500), line(4, 14500)],
            discount=disc("percent", percent="50", cap=4500),
        ),
        {"total": 25500, "discount": 4500, "line_discounts": [675, 675, 975, 2175]},
    ),
    (
        "percent_under_cap",
        "TM-2111: the same 50 % capped at $45.00 on one beer left takes 50 % of $45.00, $22.50: "
        "the cap is the most, never a floor.",
        order([line(1, 4500)], discount=disc("percent", percent="50", cap=4500)),
        {"total": 2250, "discount": 2250},
    ),
    (
        "percent_food_only",
        'TM-2277: 20 % "Solo comida" on a $85.00 Gringa, $75.00 Tacos and a $45.00 beer: 20 % '
        "of the $160.00 of food is $32.00, shared 17.00 : 15.00; the beer keeps its price.",
        order(
            [line(1, 8500, kind="dish"), line(2, 7500, kind="dish"), line(3, 4500, kind="drink")],
            discount=disc("percent", percent="20", scope="food"),
        ),
        {"total": 17300, "discount": 3200, "line_discounts": [1700, 1500, 0]},
    ),
    (
        "percent_drinks_only_odd_centavos",
        'TM-2277: 15 % "Solo bebidas" of $33.33 + $33.34 of drinks is 1000.05 centavos, rounded '
        "once to $10.00 and shared 5.00 : 5.00; a combo and a line with no kind (an older "
        "tablet's) are in neither drink group and keep their price.",
        order(
            [
                line(1, 3333, kind="drink"),
                line(2, 3334, kind="drink"),
                line(3, 9900, kind="combo"),
                line(4, 2500),
            ],
            discount=disc("percent", percent="15", scope="drinks"),
        ),
        {"total": 18067, "discount": 1000, "line_discounts": [500, 500, 0, 0]},
    ),
    (
        "percent_group_with_no_lines",
        'TM-2277: 20 % "Solo bebidas" on a bill with no drinks takes nothing.',
        order(
            [line(1, 8500, kind="dish")],
            discount=disc("percent", percent="20", scope="drinks"),
        ),
        {"total": 8500, "discount": 0, "line_discounts": [0]},
    ),
    (
        "percent_food_capped",
        'TM-2277: 50 % "Solo comida" a manager allowed at $30.00: 50 % of the $85.00 Gringa is '
        "$42.50, held at the cap; the beer keeps its price.",
        order(
            [line(1, 8500, kind="dish"), line(2, 4500, kind="drink")],
            discount=disc("percent", percent="50", cap=3000, scope="food"),
        ),
        {"total": 10000, "discount": 3000, "line_discounts": [3000, 0]},
    ),
    (
        "voided_line",
        "A voided line keeps its gross for the trail and adds nothing to the total.",
        order([line(1, 2800, "2"), line(2, 5500, void=True)]),
        {"total": 5600, "discount": 0, "gross": 5600},
    ),
    (
        "superseded_line",
        "Line 2 was made to replace line 1 (2 tacos instead of 1). Line 1 was not voided: it is "
        "superseded, keeps its gross for the trail and adds nothing. Total $56.00.",
        order(
            [
                line(1, 2800).model_copy(update={"superseded_by": _id(2, 2)}),
                line(2, 2800, "2").model_copy(update={"replaces_line_id": _id(2, 1)}),
            ]
        ),
        {"total": 5600, "gross": 5600, "discount": 0, "line_nets": [0, 5600]},
    ),
    (
        "order_discount_shared",
        "$1.00 off three $10.00 lines: 34 + 33 + 33 centavos, first line first.",
        order([line(1, 1000), line(2, 1000), line(3, 1000)], discount=disc("amount", amount=100)),
        {"total": 2900, "discount": 100, "gross": 3000, "line_discounts": [34, 33, 33]},
    ),
    (
        "order_percent_after_line_discount",
        "Line 1: $100 - 50 % = $50. Order: 10 % of ($50 + $50) = $10, shared 5 + 5. Total $90.",
        order(
            [line(1, 10000, discount=disc("percent", percent="50")), line(2, 5000)],
            discount=disc("percent", percent="10"),
        ),
        {"total": 9000, "discount": 6000, "line_discounts": [5500, 500]},
    ),
    (
        "split_by_item",
        "Two checks, each with its own lines: $56.00 and $55.00.",
        order(
            [line(1, 2800, "2", check_n=1), line(2, 5500, check_n=2)],
            checks=[check(1), check(2)],
            split="by_item",
        ),
        {"total": 11100, "check_totals": [5600, 5500]},
    ),
    (
        "split_equal_remainder",
        "$1,000.00 in 3: the first check takes the extra centavo.",
        order(
            [line(1, 100000)],
            checks=[check(1, (1, 3)), check(2, (2, 3)), check(3, (3, 3))],
            split="equal",
        ),
        {
            "total": 100000,
            "tax": 13793,
            "check_totals": [33334, 33333, 33333],
            "check_taxes": [4598, 4598, 4597],
        },
    ),
    (
        "split_equal_two_centavos",
        "$0.02 in 3: two checks of 1 centavo and one of 0.",
        order(
            [line(1, 2, rate="0")],
            checks=[check(1, (1, 3)), check(2, (2, 3)), check(3, (3, 3))],
            split="equal",
        ),
        {"total": 2, "check_totals": [1, 1, 0]},
    ),
    (
        "split_by_seat_shared_dish",
        "#1289 (v0.75.0): seats 1 and 2 each pay their own dish and half of the dish with no seat "
        "($100.01 with IVA): 5,001 + 5,000 centavos, the extra centavo to check 1. Its IVA "
        "1,379 splits 690 + 689 on top of each seat's own.",
        order(
            [
                line(1, 10000, seat=1, check_n=1),
                line(2, 20000, seat=2, check_n=2),
                line(3, 10001, check_n=1),
            ],
            checks=[check(1), check(2)],
            split="by_seat",
        ),
        {
            "total": 40001,
            "tax": 5517,
            "check_totals": [15001, 25000],
            "check_taxes": [2069, 3448],
        },
    ),
    (
        "split_by_seat_three_remainder",
        "#1289: three seats, one $1,000.00 dish shared by all (no IVA on the seats' own): the "
        "shared total 100,000 and its IVA 13,793 split like an equal split in 3.",
        order(
            [
                line(1, 5000, rate="0", seat=1, check_n=1),
                line(2, 5000, rate="0", seat=2, check_n=2),
                line(3, 5000, rate="0", seat=3, check_n=3),
                line(4, 100000, check_n=1),
            ],
            checks=[check(1), check(2), check(3)],
            split="by_seat",
        ),
        {
            "total": 115000,
            "tax": 13793,
            "check_totals": [38334, 38333, 38333],
            "check_taxes": [4598, 4598, 4597],
        },
    ),
    (
        "split_by_seat_discounted_and_voided",
        "#1289: a 10 % discount on the whole order reaches the shared dish before it is shared; "
        "a voided dish adds nothing. The 10 % of 1,800.01 is 180.00, shared out by the rules: "
        "seat 1 pays 900.00, seat 2 450.00, the shared dish is 270.01 and splits 135.01 + "
        "135.00: checks 1,035.01 and 585.00.",
        order(
            [
                line(1, 100000, rate="0", seat=1, check_n=1),
                line(2, 50000, rate="0", seat=2, check_n=2),
                line(3, 30001, rate="0", check_n=2),
                line(4, 99900, rate="0", check_n=1, void=True),
            ],
            checks=[check(1), check(2)],
            split="by_seat",
            discount=disc("percent", percent="10"),
        ),
        {
            "total": 162001,
            "discount": 18000,
            "check_totals": [103501, 58500],
        },
    ),
    (
        "shared_dish_two_checks",
        "#1618 (v0.131.0): a $90.01 botana shared by checks 1 and 2 of a split by dish: 45.01 + "
        "45.00, the odd centavo to check 1; its IVA 12.42 splits 6.21 + 6.21 on top of each "
        "check's own dish.",
        order(
            [
                line(1, 10000, check_n=1),
                line(2, 20000, check_n=2),
                line(3, 9001, check_n=1, shares=(1, 2)),
            ],
            checks=[check(1), check(2)],
            split="by_item",
        ),
        {
            "total": 39001,
            "tax": 5380,
            "check_totals": [14501, 24500],
            "check_taxes": [2000, 3380],
        },
    ),
    (
        "shared_dish_three_checks_discounted",
        "#1618: a $100.00 dish shared by checks 1 to 3, then by checks 2 and 3 only a $45.01 one, "
        "with a 10 % order discount. 10 % of 1,645.01 is 164.50: each $500.00 dish nets 450.00, "
        "the first shared one 90.00 (30.00 each), the second 40.51 (20.26 + 20.25: check 2 is "
        "the first of those sharing it).",
        order(
            [
                line(1, 50000, rate="0", check_n=1),
                line(2, 50000, rate="0", check_n=2),
                line(3, 50000, rate="0", check_n=3),
                line(4, 10000, rate="0", check_n=1, shares=(1, 2, 3)),
                line(5, 4501, rate="0", check_n=2, shares=(2, 3)),
            ],
            checks=[check(1), check(2), check(3)],
            split="by_item",
            discount=disc("percent", percent="10"),
        ),
        {
            "total": 148051,
            "discount": 16450,
            "check_totals": [48000, 50026, 50025],
        },
    ),
    (
        "shared_pool_grouped_seats",
        "#1695 (v0.163.0): seats 1 and 2 paid their own; seats 3 to 6 grouped share $45.01 x 3 "
        "+ $85.00 = $220.03, one pool divided once: 55.01, 55.01, 55.01, 55.00 (dish by dish it "
        "would be 55.03, 55.00, 55.00, 55.00). Its IVA 30.35 is 7.59 + 7.59 + 7.59 + 7.58.",
        order(
            [
                line(1, 4500, seat=1, check_n=1),
                line(2, 8500, seat=2, check_n=2),
                line(3, 4501, seat=3, check_n=3, shares=(3, 4, 5, 6)),
                line(4, 4501, seat=4, check_n=4, shares=(3, 4, 5, 6)),
                line(5, 4501, seat=5, check_n=5, shares=(3, 4, 5, 6)),
                line(6, 8500, seat=6, check_n=6, shares=(3, 4, 5, 6)),
            ],
            checks=[check(n) for n in range(1, 7)],
            split="by_seat",
            payments=[pay(1, 1, "cash", 4500), pay(2, 2, "cash", 8500)],
        ),
        {
            "total": 35003,
            "paid": 13000,
            "check_totals": [4500, 8500, 5501, 5501, 5501, 5500],
        },
    ),
    (
        "shared_pool_two_sets",
        "#1695: two pools in one order, three $85.00 dishes by checks 1 to 3 (85.00 each, where "
        "dish by dish it would be 85.02, 84.99, 84.99) and a $10.01 botana by checks 2 and 3 "
        "alone (5.01 + 5.00, as in #1618).",
        order(
            [
                line(1, 8500, rate="0", check_n=1, shares=(1, 2, 3)),
                line(2, 8500, rate="0", check_n=2, shares=(1, 2, 3)),
                line(3, 8500, rate="0", check_n=3, shares=(1, 2, 3)),
                line(4, 1001, rate="0", check_n=2, shares=(2, 3)),
            ],
            checks=[check(1), check(2), check(3)],
            split="by_item",
        ),
        {"total": 26501, "check_totals": [8500, 9001, 9000]},
    ),
    (
        "mixed_payment_with_tip",
        "$580.00 paid $300 cash + $280 card with a $58 tip on the card. Nothing due; tip apart.",
        order(
            [line(1, 58000)],
            payments=[pay(1, 1, "cash", 30000, tendered=30000), pay(2, 1, "card", 28000, tip=5800)],
        ),
        {"total": 58000, "paid": 58000, "due": 0, "tip": 5800},
    ),
    (
        "cash_with_change",
        "$430.00 paid with a $500 bill: $70.00 change, which is not part of `paid`.",
        order([line(1, 43000)], payments=[pay(1, 1, "cash", 43000, tendered=50000)]),
        {"total": 43000, "paid": 43000, "due": 0, "change": 7000},
    ),
    (
        "partial_payment",
        "$200 paid on a $580 check: $380.00 still due.",
        order([line(1, 58000)], payments=[pay(1, 1, "card", 20000)]),
        {"total": 58000, "paid": 20000, "due": 38000},
    ),
    (
        "qr_payment_with_tip",
        "#870: a guest pays the $580.00 check by QR with a $58.00 tip. Nothing due; tip apart.",
        order([line(1, 58000)], payments=[pay(1, 1, "qr", 58000, tip=5800)]),
        {"total": 58000, "paid": 58000, "due": 0, "tip": 5800},
    ),
    (
        "paid_twice_card_and_qr",
        "#870: a cashier charged $580.00 by card and the guest paid it by QR too: paid "
        "$1,160.00, due -$580.00 (the server flags `sync_conflict`; a manager refunds one).",
        order([line(1, 58000)], payments=[pay(1, 1, "card", 58000), pay(2, 1, "qr", 58000)]),
        {"total": 58000, "paid": 116000, "due": -58000, "tip": 0},
    ),
    (
        "payments_past_the_cap",
        "#972: a rogue tablet's payments, each inside the cap, together pass 2^53 - 1 centavos. "
        '`paid` and `tip` stop at the cap ("at least that much"), `due` follows from `paid`.',
        order(
            [line(1, 58000)],
            payments=[
                pay(1, 1, "card", 2**53 - 11, tip=2**53 - 11),
                pay(2, 1, "card", 2**53 - 11, tip=2**53 - 11),
            ],
        ),
        {"total": 58000, "paid": 2**53 - 1, "due": 58000 - (2**53 - 1), "tip": 2**53 - 1},
    ),
    (
        "lines_past_the_cap",
        "#975: two lines, each inside the cap, together pass 2^53 - 1 centavos. `total`, `gross` "
        'stop at the cap ("at least that much"); `due` follows from `total`.',
        order([line(1, 2**53 - 11, rate="0"), line(2, 2**53 - 11, rate="0")]),
        {"total": 2**53 - 1, "gross": 2**53 - 1, "tax": 0, "due": 2**53 - 1},
    ),
    (
        "lines_past_the_cap_by_item",
        "#975: the same two lines on two checks. Each check is inside the cap and keeps its "
        "exact total; only the order's sums stop at the cap.",
        order(
            [line(1, 2**53 - 11, rate="0", check_n=1), line(2, 2**53 - 11, rate="0", check_n=2)],
            checks=[check(1), check(2)],
            split="by_item",
        ),
        {"total": 2**53 - 1, "check_totals": [2**53 - 11, 2**53 - 11]},
    ),
    (
        "lines_past_the_cap_discounted",
        "#975: lines past the cap with an order discount: `discount` and `gross` are sums too.",
        order(
            [line(1, 2**53 - 11, rate="0"), line(2, 2**53 - 11, rate="0")],
            discount=disc("percent", percent="50"),
        ),
        {"total": 2**53 - 11, "discount": 2**53 - 11, "gross": 2**53 - 1},
    ),
    (
        "lines_past_the_cap_taxed",
        "#981: two lines past the cap at the top tax rate (9.9999). `total` and `tax` both stop "
        "at the cap, so `subtotal` (total less tax) reads 0.",
        order([line(1, 2**53 - 11, rate="9.9999"), line(2, 2**53 - 11, rate="9.9999")]),
        {"total": 2**53 - 1, "tax": 2**53 - 1, "subtotal": 0, "due": 2**53 - 1},
    ),
    (
        "lines_past_the_cap_equal_split",
        "#981: two lines past the cap split equally in two. The order's total stops at the cap "
        "(2^53 - 1, odd), and the parts share that capped total: the first takes the extra "
        "centavo.",
        order(
            [line(1, 2**53 - 11, rate="0"), line(2, 2**53 - 11, rate="0")],
            checks=[check(1, (1, 2)), check(2, (2, 2))],
            split="equal",
        ),
        {"total": 2**53 - 1, "check_totals": [2**52, 2**52 - 1]},
    ),
]


def _check(name: str, result: p.Order, expect: dict[str, Any]) -> None:
    got: dict[str, Any] = {
        **result.totals.model_dump(),
        "line_discounts": [x.amounts.discount for x in result.lines],
        "line_nets": [x.amounts.net for x in result.lines],
        "check_totals": [c.totals.total for c in sorted(result.checks, key=lambda c: c.seq)],
        "check_taxes": [c.totals.tax for c in sorted(result.checks, key=lambda c: c.seq)],
        "change": sum(x.change or 0 for x in result.payments),
    }
    for key, value in expect.items():
        assert got[key] == value, f"{name}: {key} is {got[key]}, expected {value} by hand"


def build() -> str:
    cases = []
    for name, why, draft, expect in CASES:
        result = compute_order(draft)
        _check(name, result, expect)
        cases.append(
            {"name": name, "why": why, "expect": expect, "order": result.model_dump(mode="json")}
        )
    doc = {
        "about": "Money rules of docs/tamal/03-api-contract.md section 4. For each case, recompute "
        "every amount of `order` from its facts: the result must equal `order` exactly.",
        "cases": cases,
    }
    return json.dumps(doc, indent=1, ensure_ascii=False) + "\n"


# PINs ---------------------------------------------------------------------------------------

PIN_TARGET = TARGET.with_name("pin.json")
# (the PIN, PBKDF2 rounds): one of each length a PIN can have.
PIN_CASES = [("4821", 100_000), ("90210", 150_000), ("000000", 100_000)]


def build_pin() -> str:
    """Worked cases of `tamal_contracts.pin`, for the client's implementation: from a PIN and
    a device's verifier key to the verifier in the snapshot and to the two kinds of proof."""
    cases = []
    for n, (digits, iterations) in enumerate(PIN_CASES, 1):
        salt = bytes(range(n, n + pin.SALT_BYTES))
        verifier_key = bytes((7 * n + i) % 256 for i in range(pin.KEY_BYTES))
        key = pin.pin_key(digits, salt, iterations)
        proofs = pin.proof_key(verifier_key, key)
        staff, device, session = _id(7, n), _id(8, n), _id(4, n)
        started = T0 + dt.timedelta(minutes=n, milliseconds=123 * n)
        session_message = pin.session_message(session, staff, device, started)
        voided_line = _id(2, n)
        allowed = pin.authorization_message(staff, device, "void", voided_line, started)
        priced = pin.price_authorization_message(staff, device, voided_line, started, 10_000 + n)
        tipped = pin.tip_authorization_message(staff, device, voided_line, started, 5_000 + n)
        # #175 (proposed, v0.155.0): a recount signs the shift, its person, count and reason
        recount_reason = ["Faltó contar un billete", "Conté\notra vez: 50 % 🧾", "Revisión"][n - 1]
        recounted = pin.recount_authorization_message(
            staff,
            device,
            _id(9, n),
            started,
            by=_id(10, n),
            counted_cash=150_000 + n,
            reason=recount_reason,
        )
        # #1030 (proposed, v0.54.13): a cash movement signs its kind and signed amount
        # #1032 (proposed, v0.54.14): and its shift, the movement it corrects, its reason, its
        # expense category and its note
        # #1487 (proposed, v0.94.0): a receipt of a closed shift's cash also signs the waiter and
        # that shift, at the end; every other movement signs what it did before
        moved = []
        for kind, amount, corrects, category, note, late in (
            ("cash_out", 4_500 + n, None, _id(6, n), "Tortillas\nde Ana: 50 % 🌮", False),
            ("correction", -300 - n, _id(5, n), None, None, False),
            ("cash_in", 13_000 + n, None, None, None, True),
        ):
            reason = "supplies" if corrects is None else "counted_wrong"
            reason = "waiter_hand_in" if late else reason
            waiter, closed = (_id(11, n), _id(12, n)) if late else (None, None)
            fields = {
                "shift_id": _id(9, n),
                "created_by": _id(10, n),
                "corrects_id": corrects,
                "reason_code": reason,
                "expense_category_id": category,
                "note": note,
                "from_staff_id": waiter,
                "from_shift_id": closed,
            }
            message = pin.cash_movement_authorization_message(
                staff,
                device,
                voided_line,
                started,
                kind,
                amount,
                shift_id=_id(9, n),
                created_by=_id(10, n),
                reason_code=reason,
                corrects_id=corrects,
                expense_category_id=category,
                note=note,
                from_staff_id=waiter,
                from_shift_id=closed,
            )
            moved.append((kind, amount, fields, message))
        # #920: the percent as a person may type it, and the same value in its shortest form
        typed = ["5.0000", "012.50", "100"][n - 1]
        percent = ["5", "12.5", "100"][n - 1]
        notes = [None, "Cumpleaños\nde Ana: 50 %", "Cortesía 🎂 de la casa"]
        discounted = pin.discount_authorization_message(
            staff,
            device,
            "line_discount",
            voided_line,
            started,
            "percent",
            percent=D(typed),
            reason_code="promo",
            note=notes[n - 1],
        )
        amounted = pin.discount_authorization_message(
            staff,
            device,
            "order_discount",
            voided_line,
            started,
            "amount",
            amount=1_500 + n,
            reason_code="regular_customer",
            note=notes[n % 3],
        )
        courtesy = pin.discount_authorization_message(
            staff,
            device,
            "line_discount",
            voided_line,
            started,
            "courtesy",
            reason_code="staff_meal",
            note=notes[(n + 1) % 3],
        )
        # #1744 (proposed, v0.181.0): a courtesy on some of a line's units signs how many
        some_units = pin.discount_authorization_message(
            staff,
            device,
            "line_discount",
            voided_line,
            started,
            "courtesy",
            qty=n,
            reason_code="complaint",
            note=notes[(n + 2) % 3],
        )
        # TM-2111 (proposed): a whole-bill percent a manager allowed signs its cap in centavos
        cap = 4_500 + n
        capped = pin.discount_authorization_message(
            staff,
            device,
            "order_discount",
            voided_line,
            started,
            "percent",
            percent=D(typed),
            cap=cap,
            reason_code="promo",
            note=notes[n - 1],
        )
        # TM-2277 ("descuento-grupo"): a whole-bill percent for one group signs it last
        scope = ("food", "drinks", "food")[n - 1]
        scoped = pin.discount_authorization_message(
            staff,
            device,
            "order_discount",
            voided_line,
            started,
            "percent",
            percent=D(typed),
            cap=cap if n != 2 else None,
            scope=scope,
            reason_code="promo",
            note=notes[n - 1],
        )
        cases.append(
            {
                "pin": digits,
                "salt_b64": pin.b64(salt),
                "iterations": iterations,
                "verifier_key_b64": pin.b64(verifier_key),
                "pin_key_b64": pin.b64(key),
                "verifier": pin.make_verifier(digits, salt, iterations, verifier_key).model_dump(
                    mode="json"
                ),
                "proof_key_b64": pin.b64(proofs),
                "session": {
                    "id": str(session),
                    "staff_id": str(staff),
                    "device_id": str(device),
                    "started_at": started.isoformat(),
                    "started_at_ms": pin.instant_ms(started),
                    "message": session_message.decode("ascii"),
                    "proof": pin.prove(proofs, session_message),
                },
                "authorization": {
                    "staff_id": str(staff),
                    "device_id": str(device),
                    "subject": "void",
                    "subject_id": str(voided_line),
                    "at": started.isoformat(),
                    "message": allowed.decode("ascii"),
                    "proof": pin.prove(proofs, allowed),
                },
                # #791 (proposed, v0.39.0): a line's price under the floor signs the price too.
                "price_authorization": {
                    "staff_id": str(staff),
                    "device_id": str(device),
                    "line_id": str(voided_line),
                    "price": 10_000 + n,
                    "at": started.isoformat(),
                    "message": priced.decode("ascii"),
                    "proof": pin.prove(proofs, priced),
                },
                # #1082 (proposed, v0.56.0): a reopen or a cancel signs the event's kind and the
                # order's id; #1090 (proposed, v0.57.0): and its cycle, message v3.
                "event_authorizations": [
                    {
                        "staff_id": str(staff),
                        "device_id": str(device),
                        "event_id": str(voided_line),
                        "kind": kind,
                        "order_id": str(_id(1, n)),
                        "cycle": cycle,
                        "at": started.isoformat(),
                        "message": signed.decode("ascii"),
                        "proof": pin.prove(proofs, signed),
                    }
                    for kind, cycle in (("reopened", n + 1), ("cancelled", n))
                    for signed in [
                        pin.event_authorization_message(
                            staff, device, voided_line, started, kind, _id(1, n), cycle
                        )
                    ]
                ],
                # #858 (proposed, v0.46.0): a big tip signs the payment's id and the tip.
                "tip_authorization": {
                    "staff_id": str(staff),
                    "device_id": str(device),
                    "payment_id": str(voided_line),
                    "tip": 5_000 + n,
                    "at": started.isoformat(),
                    "message": tipped.decode("ascii"),
                    "proof": pin.prove(proofs, tipped),
                },
                # #175 (proposed, v0.155.0): a manager's allowing the closer's recount signs the
                # shift, the person who counts, the count in centavos and the reason (base64 of
                # its UTF-8), message v2.
                "recount_authorization": {
                    "staff_id": str(staff),
                    "device_id": str(device),
                    "shift_id": str(_id(9, n)),
                    "by": str(_id(10, n)),
                    "counted_cash": 150_000 + n,
                    "reason": recount_reason,
                    "at": started.isoformat(),
                    "message": recounted.decode("ascii"),
                    "proof": pin.prove(proofs, recounted),
                },
                # #1030 (proposed, v0.54.13), #1032 (proposed, v0.54.14): a cash movement signs
                # its kind, its amount in centavos as stored (a correction's is signed: `-303`),
                # its shift, the movement it corrects, its reason, its expense category and its
                # note (`-` for none; the note as base64 of its UTF-8), message v2.
                "cash_movement_authorizations": [
                    {
                        "staff_id": str(staff),
                        "device_id": str(device),
                        "movement_id": str(voided_line),
                        "kind": kind,
                        "amount": amount,
                        **{k: None if v is None else str(v) for k, v in fields.items()},
                        "at": started.isoformat(),
                        "message": message.decode("ascii"),
                        "proof": pin.prove(proofs, message),
                    }
                    for kind, amount, fields, message in moved
                ],
                # #847 (v0.49.0), #920 (proposed, v0.51.0): a discount signs its kind, value,
                # reason and note (message v3). `value` is a percent in its shortest form, an
                # amount in centavos, `-` for a courtesy; `percent` is the percent as typed
                # (`5.0000`, `012.50`: a client signs the shortest form of it), null for the
                # other kinds; `note` is null when there is none. #1744 (v0.181.0): `qty` is how
                # many units a courtesy on some of a line's units makes free (it signs that
                # number), null otherwise. TM-2111 (proposed): `cap` is the centavos a whole-bill
                # percent may take at most (it signs `<percent>/<cap>`), null otherwise. TM-2277:
                # `scope` is the group a whole-bill percent covers (`food` or `drinks`; it signs
                # `@<scope>` last), null for the whole bill.
                "discount_authorizations": [
                    {
                        "staff_id": str(staff),
                        "device_id": str(device),
                        "subject": subject,
                        "subject_id": str(voided_line),
                        "kind": kind,
                        "percent": as_typed,
                        "qty": int(value) if kind == "courtesy" and value != "-" else None,
                        "cap": int(value.split("@")[0].split("/")[1]) if "/" in value else None,
                        "scope": value.split("@")[1] if "@" in value else None,
                        "value": value,
                        "reason_code": reason,
                        "note": note,
                        "at": started.isoformat(),
                        "message": message.decode("ascii"),
                        "proof": pin.prove(proofs, message),
                    }
                    for subject, kind, as_typed, value, reason, note, message in [
                        (
                            "line_discount",
                            "percent",
                            typed,
                            percent,
                            "promo",
                            notes[n - 1],
                            discounted,
                        ),
                        (
                            "order_discount",
                            "amount",
                            None,
                            str(1_500 + n),
                            "regular_customer",
                            notes[n % 3],
                            amounted,
                        ),
                        (
                            "line_discount",
                            "courtesy",
                            None,
                            "-",
                            "staff_meal",
                            notes[(n + 1) % 3],
                            courtesy,
                        ),
                        (
                            "line_discount",
                            "courtesy",
                            None,
                            str(n),
                            "complaint",
                            notes[(n + 2) % 3],
                            some_units,
                        ),
                        (
                            "order_discount",
                            "percent",
                            typed,
                            f"{percent}/{cap}",
                            "promo",
                            notes[n - 1],
                            capped,
                        ),
                        (
                            "order_discount",
                            "percent",
                            typed,
                            f"{percent}/{cap}@{scope}" if n != 2 else f"{percent}@{scope}",
                            "promo",
                            notes[n - 1],
                            scoped,
                        ),
                    ]
                ],
            }
        )
    doc = {
        "about": "PINs on a shared device (docs/tamal/03-api-contract.md section 5.7). "
        "pin_key = PBKDF2-HMAC-SHA-256(pin, salt, iterations, 32 bytes). "
        "verifier.hash = HMAC-SHA-256(verifier_key, 'tamal/pin-verifier/v1' + pin_key). "
        "proof_key = HMAC-SHA-256(verifier_key, 'tamal/pin-proof/v1' + pin_key). "
        "proof = HMAC-SHA-256(proof_key, message). A message is its parts joined by a line "
        "feed; an instant is whole milliseconds since 1970, rounded down. Bytes are base64.",
        "cases": cases,
    }
    return json.dumps(doc, indent=1, ensure_ascii=False) + "\n"


REFUND_PIN_TARGET = TARGET.with_name("dish_refund_pin.json")


def build_refund_pin() -> str:
    """#1689 (proposed, v0.165.0): worked cases of `pin.dish_refund_authorization_message`, for
    the tablet's `dishRefundAuthorizationMessage`: the quantities as a device writes them in
    `data.items` (`1.000`, `0.250`), which the message signs in their shortest form."""
    cases = []
    for n, (digits, iterations) in enumerate(PIN_CASES, 1):
        salt = bytes(range(n, n + pin.SALT_BYTES))
        verifier_key = bytes((7 * n + i) % 256 for i in range(pin.KEY_BYTES))
        proofs = pin.proof_key(verifier_key, pin.pin_key(digits, salt, iterations))
        at = T0 + dt.timedelta(minutes=n, milliseconds=321 * n)
        items = [
            [(str(_id(2, n)), "1")],
            [(str(_id(2, n)), "1.000"), (str(_id(3, n)), "0.250")],
            [(str(_id(3, n)), "12")],
        ][n - 1]
        fields: dict[str, Any] = {
            "staff_id": str(_id(7, n)),
            "device_id": str(_id(8, n)),
            "event_id": str(_id(4, n)),
            "order_id": str(_id(1, n)),
            "cycle": n - 1,
            "payment_id": str(_id(6, n)),
            "shift_id": str(_id(9, n)),
            "items": [{"line_id": line_id, "qty": qty} for line_id, qty in items],
            "amount": 2_700 * n + n,
            "tip": [0, 750, 0][n - 1],
            "reason_code": ["no_llego", "calidad", None][n - 1],
            # #1851: a part of a "Devolver toda la cuenta" signs its id too
            "whole_bill_id": [None, None, str(_id(10, n))][n - 1],
            "at": at.isoformat(),
            "at_ms": pin.instant_ms(at),
        }
        message = pin.dish_refund_authorization_message(
            _id(7, n),
            _id(8, n),
            _id(4, n),
            at,
            order_id=_id(1, n),
            cycle=fields["cycle"],
            payment_id=_id(6, n),
            shift_id=_id(9, n),
            items=[(UUID(line_id), D(qty)) for line_id, qty in items],
            amount=fields["amount"],
            tip=fields["tip"],
            reason_code=fields["reason_code"],
            whole_bill_id=None
            if fields["whole_bill_id"] is None
            else UUID(fields["whole_bill_id"]),
        )
        cases.append(
            {
                "pin": digits,
                "proof_key_b64": pin.b64(proofs),
                **fields,
                "message": message.decode("ascii"),
                "proof": pin.prove(proofs, message),
            }
        )
    doc = {
        "about": "#1689 (proposed, v0.165.0): the manager's PIN proof of a dish refunded on a "
        "closed bill (`dish_refunded`) signs its money: 'tamal/pin-authorization/v4', the "
        "manager, the device, 'dish_refund', the event, its `at` in ms, the order, the cycle, "
        "the payment, the drawer (`shift_id`), the amount, the tip, the dishes (each "
        "`line_id:qty` with the quantity in its shortest form, joined by commas, in the "
        "event's order) and the reason (`-` for none), joined by line feeds; #1851 (v0.211.0): "
        "a part of a whole-bill refund (`whole_bill_id`, null for none) adds its id on one more "
        "line. proof = HMAC-SHA-256(proof_key, message), base64.",
        "cases": cases,
    }
    return json.dumps(doc, indent=1, ensure_ascii=False) + "\n"


if __name__ == "__main__":
    TARGET.parent.mkdir(parents=True, exist_ok=True)
    TARGET.write_text(build(), encoding="utf-8")
    print(f"wrote {TARGET} ({len(CASES)} cases)")
    PIN_TARGET.write_text(build_pin(), encoding="utf-8")
    print(f"wrote {PIN_TARGET} ({len(PIN_CASES)} cases)")
    REFUND_PIN_TARGET.write_text(build_refund_pin(), encoding="utf-8")
    print(f"wrote {REFUND_PIN_TARGET} ({len(PIN_CASES)} cases)")
