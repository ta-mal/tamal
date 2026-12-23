"""The money rules: hand-checked cases, and properties that must hold for any order."""

import json
import random
from decimal import Decimal as D
from typing import Any

import pytest
from build_vectors import CASES, STAFF, T0, TARGET, build, check, disc, line, order, pay

from tamal_contracts import pos as p
from tamal_contracts.money import (
    BIG_TIP_PCT,
    allocate,
    compute_order,
    expected_cash,
    is_big_tip,
    line_gross,
    split_evenly,
    tax_included,
    tip_suggestions,
    totals_match,
)
from tamal_contracts.pos import Order

VECTORS: list[dict[str, Any]] = json.loads(TARGET.read_text(encoding="utf-8"))["cases"]


def test_the_vectors_file_is_current() -> None:
    assert TARGET.read_text(encoding="utf-8") == build(), "run tests/build_vectors.py"


@pytest.mark.parametrize("case", VECTORS, ids=[c["name"] for c in VECTORS])
def test_every_vector_recomputes_to_itself(case: dict[str, Any]) -> None:
    document = Order.model_validate(case["order"])
    assert totals_match(document)
    assert compute_order(document).model_dump(mode="json") == case["order"]


def test_there_is_a_vector_for_every_case() -> None:
    assert [c["name"] for c in VECTORS] == [name for name, *_ in CASES]


def test_a_wrong_amount_is_noticed() -> None:
    good = Order.model_validate(VECTORS[0]["order"])
    bad = good.model_copy(update={"totals": good.totals.model_copy(update={"total": 1})})
    assert not totals_match(bad)


def test_split_evenly_gives_the_first_parts_the_leftover() -> None:
    assert split_evenly(100000, 3) == [33334, 33333, 33333]
    assert split_evenly(0, 4) == [0, 0, 0, 0]
    assert split_evenly(7, 1) == [7]


def test_allocate_is_proportional_and_exact() -> None:
    assert allocate(100, [1, 1, 1]) == [34, 33, 33]
    assert allocate(100, [3, 1]) == [75, 25]
    assert allocate(0, [5, 5]) == [0, 0]
    assert allocate(0, []) == []
    with pytest.raises(ValueError):
        allocate(10, [0, 0])


def test_tax_inside_a_price() -> None:
    assert tax_included(11600, D("0.16")) == 1600
    assert tax_included(100, D("0")) == 0
    assert tax_included(1, D("0.16")) == 0
    for negative in ("-0.0001", "-0.5", "-1"):  # -1 would divide by zero
        with pytest.raises(ValueError, match="cannot be negative"):
            tax_included(100, D(negative))


def test_a_line_the_models_never_saw_is_refused_with_a_value_error() -> None:
    """The models bound what a line can say. A document that skipped them (stored before the
    bounds existed, or built by hand) is refused the same way, never with an arithmetic error
    from deep inside `Decimal`."""
    largest = 2**53 - 1
    # -(2^53 - 1) centavos taken 1,110,223,024,626 times: the gross would be 0 by the rules,
    # and qty x unit is just past the 28 digits Decimal multiplies with.
    absurd = p.LineModifier.model_construct(
        group_id=STAFF, option_id=STAFF, name="Mod", price_delta=-largest, qty=1_110_223_024_626
    )
    unseen = line(1, 0).model_copy(update={"modifiers": [absurd]})
    with pytest.raises(ValueError, match="within 2\\^53 - 1 centavos"):
        line_gross(unseen)
    draft = order([line(1, 1000)])
    with pytest.raises(ValueError, match="within 2\\^53 - 1 centavos"):
        compute_order(draft.model_copy(update={"lines": [unseen]}))
    negative_rate = line(1, 1000).model_copy(update={"tax_rate": D("-1")})
    with pytest.raises(ValueError, match="cannot be negative"):
        compute_order(draft.model_copy(update={"lines": [negative_rate]}))
    # at the bound itself everything computes: qty x unit has 28 digits at most
    widest = line(1, 0, "999999999999.999999", mods=(-largest,))
    assert line_gross(widest) == 0
    assert line_gross(line(1, largest, "0.000001")) == 9007199255  # 9007199254.74, rounded


def test_a_check_is_paid_when_it_has_a_payment_and_nothing_is_due() -> None:
    two = [check(1), check(2)]
    lines = [line(1, 1000), line(2, 500, check_n=2)]

    def statuses(*payments: Any) -> list[str]:
        document = order(lines, checks=two, split="by_item", payments=list(payments))
        return [c.status.value for c in compute_order(document).checks]

    assert statuses() == ["open", "open"]
    assert statuses(pay(1, 1, "card", 999)) == ["open", "open"]
    assert statuses(pay(1, 1, "card", 1000)) == ["paid", "open"]
    assert statuses(pay(1, 1, "card", 600), pay(2, 1, "cash", 400)) == ["paid", "open"]
    assert statuses(pay(1, 1, "card", 1000), pay(2, 2, "card", 700)) == ["paid", "paid"]
    reversed_payment = pay(1, 1, "card", 1000).model_copy(
        update={
            "reversal": p.PaymentReversal(at=T0, by=STAFF, reason_code="wrong_method"),
        }
    )
    assert statuses(reversed_payment) == ["open", "open"]
    # what the document said before does not matter: the status is computed
    claimed = order(lines, checks=[c.model_copy(update={"status": "paid"}) for c in two])
    assert [c.status.value for c in compute_order(claimed).checks] == ["open", "open"]
    free = order([line(1, 1000, discount=disc("courtesy"))])
    assert compute_order(free).checks[0].status.value == "open"  # nothing was paid


def test_the_gross_is_what_it_would_cost_with_no_discount() -> None:
    lines = [
        line(1, 10000, discount=disc("percent", percent="50")),
        line(2, 5000, check_n=2),
        line(3, 9900, check_n=2, void=True),
    ]
    two = [check(1), check(2)]
    whole = disc("amount", amount=1000)
    result = compute_order(order(lines, checks=two, split="by_item", discount=whole))
    assert (result.totals.gross, result.totals.discount, result.totals.total) == (15000, 6000, 9000)
    for totals in (result.totals, *(c.totals for c in result.checks)):
        assert totals.gross == totals.total + totals.discount
    live = [x for x in result.lines if x.void is None]
    assert result.totals.gross == sum(x.amounts.gross for x in live)  # a voided line adds nothing
    assert [c.totals.gross for c in result.checks] == [10000, 5000]
    # in an equal split the gross of each check is still its total plus its discount
    thirds = [check(n, (n, 3)) for n in (1, 2, 3)]
    equal = compute_order(order([line(1, 10000)], checks=thirds, split="equal", discount=whole))
    assert [c.totals.gross for c in equal.checks] == [3334, 3333, 3333]
    assert sum(c.totals.gross for c in equal.checks) == equal.totals.gross == 10000
    wrong = result.model_copy(update={"totals": result.totals.model_copy(update={"gross": 1})})
    assert not totals_match(wrong)


def test_a_superseded_line_counts_for_nothing_like_a_voided_one() -> None:
    old = line(1, 1000).model_copy(update={"superseded_by": line(2, 1).id})
    new = line(2, 1000, "3").model_copy(update={"replaces_line_id": old.id})
    result = compute_order(order([old, new], discount=disc("percent", percent="10")))
    assert [x.amounts.net for x in result.lines] == [0, 2700]
    assert result.lines[0].amounts.gross == 1000  # kept for the trail
    assert (result.totals.gross, result.totals.total) == (3000, 2700)
    # by check too
    two = [check(1), check(2)]
    apart = order(
        [old, new.model_copy(update={"check_id": two[1].id})], checks=two, split="by_item"
    )
    assert [c.totals.total for c in compute_order(apart).checks] == [0, 3000]


def test_tip_suggestions() -> None:
    assert tip_suggestions(58000, [D("10"), D("15"), D("20")]) == [5800, 8700, 11600]
    assert tip_suggestions(3333, [D("10"), D("12.5")]) == [333, 417]  # 333.3 and 416.625
    assert tip_suggestions(5, [D("10")]) == [1]  # half a centavo rounds up
    assert tip_suggestions(4, [D("10")]) == [0]
    assert tip_suggestions(0, [D("15")]) == [0] and tip_suggestions(100, []) == []
    assert tip_suggestions(100, [D("0"), D("100")]) == [0, 100]
    for total, percent in ((-1, "10"), (100, "-1"), (2**53, "10"), (2**53 - 1, "101")):
        with pytest.raises(ValueError):
            tip_suggestions(total, [D(percent)])


def test_expected_cash() -> None:
    # float 1,500 + cash sales 583.34 + cash in 0 - cash out 3,500 + the 3,150 correction
    assert expected_cash(150000, 58334, 0, 350000, 0, corrections=315000) == 173334


def test_properties_hold_for_random_orders() -> None:
    rng = random.Random(20261201)
    for _ in range(1000):
        n_checks = rng.randint(1, 5)
        equal = n_checks > 1 and rng.random() < 0.5
        checks = [check(n, (n, n_checks) if equal else None) for n in range(1, n_checks + 1)]
        lines = []
        for i in range(1, rng.randint(1, 8) + 1):
            kind = rng.choice(["none", "none", "percent", "amount", "courtesy"])
            line_discount = (
                None
                if kind == "none"
                else disc("percent", percent=str(rng.randint(1, 100)))
                if kind == "percent"
                else disc("amount", amount=rng.randint(1, 9000))
                if kind == "amount"
                else disc("courtesy")
            )
            lines.append(
                line(
                    i,
                    rng.randint(0, 50000),
                    rng.choice(["1", "2", "3", "0.5", "0.333", "1.275"]),
                    check_n=rng.randint(1, n_checks),
                    rate=rng.choice(["0.16", "0.16", "0.08", "0"]),
                    mods=tuple(rng.randint(0, 2500) for _ in range(rng.randint(0, 2))),
                    discount=line_discount,
                    void=rng.random() < 0.1,
                )
            )
        whole = rng.choice(
            [
                None,
                None,
                disc("percent", percent=str(rng.randint(1, 100))),
                disc("amount", amount=rng.randint(1, 20000)),
            ]
        )
        mode = "equal" if equal else "by_item" if n_checks > 1 else "none"
        result = compute_order(order(lines, checks=checks, split=mode, discount=whole))

        live = [x.amounts for x in result.lines if x.void is None]
        assert result.totals.total == sum(a.net for a in live)
        assert result.totals.tax == sum(a.tax for a in live)
        assert result.totals.discount == sum(a.discount for a in live)
        assert all(a.net == a.gross - a.discount for a in live)
        # the checks always add up to the order: the property owners said their POS breaks
        assert sum(c.totals.total for c in result.checks) == result.totals.total
        assert sum(c.totals.tax for c in result.checks) == result.totals.tax
        assert sum(c.totals.discount for c in result.checks) == result.totals.discount
        assert all(c.totals.subtotal == c.totals.total - c.totals.tax for c in result.checks)
        assert compute_order(result) == result  # computing twice changes nothing
        if equal:
            parts = [c.totals.total for c in sorted(result.checks, key=lambda c: c.seq)]
            assert max(parts) - min(parts) <= 1 and parts == sorted(parts, reverse=True)


def test_by_seat_checks_always_add_up_and_share_the_unseated_dishes_evenly() -> None:
    """#1289: each check is its seat's own dishes plus an equal share of the dishes with no seat
    (their total, tax and discount, the extra centavo to the first checks)."""
    rng = random.Random(1289)
    for _ in range(1000):
        n_checks = rng.randint(2, 6)
        checks = [check(n) for n in range(1, n_checks + 1)]
        lines = []
        for i in range(1, rng.randint(1, 9) + 1):
            seat = rng.choice([None, *range(1, n_checks + 1)])
            lines.append(
                line(
                    i,
                    rng.randint(0, 50000),
                    rng.choice(["1", "2", "3", "0.5", "1.275"]),
                    check_n=seat or 1,
                    rate=rng.choice(["0.16", "0.08", "0"]),
                    discount=rng.choice([None, disc("percent", percent=str(rng.randint(1, 100)))]),
                    void=rng.random() < 0.1,
                    seat=seat,
                )
            )
        whole = rng.choice([None, disc("amount", amount=rng.randint(1, 20000))])
        result = compute_order(order(lines, checks=checks, split="by_seat", discount=whole))
        assert sum(c.totals.total for c in result.checks) == result.totals.total
        assert sum(c.totals.tax for c in result.checks) == result.totals.tax
        assert sum(c.totals.discount for c in result.checks) == result.totals.discount
        assert all(c.totals.subtotal == c.totals.total - c.totals.tax for c in result.checks)
        assert compute_order(result) == result
        ordered = sorted(result.checks, key=lambda c: c.seq)
        amounts = {x.id: x.amounts for x in result.lines}
        own = [
            sum(
                amounts[x.id].net
                for x in lines
                if x.void is None and x.seat is not None and x.check_id == c.id
            )
            for c in ordered
        ]
        shared = [c.totals.total - mine for c, mine in zip(ordered, own, strict=True)]
        assert max(shared) - min(shared) <= 1 and shared == sorted(shared, reverse=True)
        assert min(shared) >= 0


def test_by_seat_with_no_unseated_dish_is_a_split_by_dish() -> None:
    lines = [line(1, 1000, seat=1), line(2, 500, check_n=2, seat=2)]
    two = [check(1), check(2)]
    seated = compute_order(order(lines, checks=two, split="by_seat"))
    by_dish = compute_order(order(lines, checks=two, split="by_item"))
    assert [c.totals for c in seated.checks] == [c.totals for c in by_dish.checks]


def test_by_seat_shares_only_among_the_checks_of_the_split() -> None:
    """A check left out of the split (something still points at it) gets no share."""
    left_out = check(3).model_copy(update={"in_split": False})
    lines = [line(1, 1000, seat=1), line(2, 600, check_n=2, seat=2), line(3, 301, rate="0")]
    result = compute_order(order(lines, checks=[check(1), check(2), left_out], split="by_seat"))
    assert [c.totals.total for c in result.checks] == [1151, 750, 0]


def test_a_big_tip_is_more_than_30_percent_of_the_check() -> None:
    """#858 (proposed): the tips of a check together over 30 % of its total need a manager."""
    assert BIG_TIP_PCT == 30
    assert not is_big_tip(3000, 10000) and is_big_tip(3001, 10000)
    assert not is_big_tip(0, 0) and is_big_tip(1, 0)
    assert not is_big_tip(0, 10000)
    # no rounding: 30 % of 333 centavos is 99.9, so 100 is over and 99 is not
    assert not is_big_tip(99, 333) and is_big_tip(100, 333)
    assert is_big_tip(2**53 - 1, 2**53 - 1)
