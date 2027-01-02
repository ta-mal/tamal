"""The money rules, as code. The device and the server must both get exactly these numbers.

This is the reference implementation of docs/tamal/03-api-contract.md section 4. It is small
on purpose so it can be ported line by line to the client; `vectors/totals.json` holds the
cases both implementations must pass.

Rules:
1. Integer centavos everywhere. No float is ever involved.
2. Menu prices include IVA.
3. A line's gross is qty x (unit price + modifiers), rounded half up once.
4. A line discount comes off the gross. The order discount comes off what is left of all
   lines, and is shared out to the lines in proportion (largest remainder), so the lines
   still add up to the order. A percent with a `cap` (TM-2111, proposed) is rounded once and
   then takes at most the cap: what a manager's PIN allowed in pesos. A percent with a `scope`
   (TM-2277) comes off the lines of that group alone and is shared over them alone
   (`in_scope`).
5. The IVA of a line is the tax inside its net: net - round(net / (1 + rate)).
6. An order split in N equal checks gives the first checks the leftover centavos.
7. Tips are not sales: they are summed apart and never taxed.
8. A check is paid when it has a live payment and nothing is due. Its status is computed,
   like its amounts.
9. The gross of a check or an order is its total plus its discount: what it would cost with
   no discount.
10. A suggested tip is a percent of the total (with IVA, after discounts), rounded half up.
11. A line counts unless it was voided or superseded (`superseded_by`). One that does not
    count keeps its gross for the trail and adds nothing.
12. A dish some checks share (`share_check_ids`, #1618; contract section 4 rule 9) is divided
    evenly between them, its net, IVA and discount each, the checks by `seq` and the first
    taking the leftover centavos (`line_shares`). An equal split ignores it: there every check
    shares everything. Since #1695 the dishes that exactly the same checks share are one pool,
    divided once (`share_parts`), so grouped seats pay equal parts to the centavo.

The models refuse what these rules cannot compute: a negative tax rate, a unit price beyond
the centavos the contract carries. A document that never went through the models gets the
same `ValueError` here, not an arithmetic error.
"""

from collections.abc import Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID

from tamal_contracts.catalog import MenuItemKind
from tamal_contracts.common import MAX_CENTS
from tamal_contracts.pos import (
    Check,
    CheckStatus,
    Discount,
    DiscountKind,
    DiscountScope,
    LineAmounts,
    Order,
    OrderLine,
    SplitMode,
    Totals,
)


def round_half_up(value: Decimal) -> int:
    return int(value.quantize(Decimal(1), rounding=ROUND_HALF_UP))


def split_evenly(total: int, parts: int) -> list[int]:
    """Divide centavos in equal parts; the first parts take the remainder. Always sums to total."""
    if parts < 1 or total < 0:
        raise ValueError("parts must be at least 1 and total cannot be negative")
    base, remainder = divmod(total, parts)
    return [base + (1 if i < remainder else 0) for i in range(parts)]


def allocate(total: int, weights: Sequence[int]) -> list[int]:
    """Share `total` in proportion to `weights` (largest remainder). Always sums to total."""
    if total < 0 or any(w < 0 for w in weights):
        raise ValueError("total and weights cannot be negative")
    weight_sum = sum(weights)
    if weight_sum == 0:
        if total:
            raise ValueError("nothing to allocate onto")
        return [0] * len(weights)
    shares = [total * w // weight_sum for w in weights]
    remainders = [total * w % weight_sum for w in weights]
    left = total - sum(shares)
    # Largest remainder first; ties go to the earlier line so the result is deterministic.
    for i in sorted(range(len(weights)), key=lambda i: (-remainders[i], i))[:left]:
        shares[i] += 1
    return shares


def tax_included(net: int, rate: Decimal) -> int:
    """The IVA inside an amount that already includes it."""
    if rate < 0:
        raise ValueError("a tax rate cannot be negative")
    return net - round_half_up(Decimal(net) / (1 + rate))


def line_gross(line: OrderLine) -> int:
    unit = line.price + sum(m.price_delta * m.qty for m in line.modifiers)
    if abs(unit) > MAX_CENTS:
        raise ValueError("price plus the modifiers must stay within 2^53 - 1 centavos")
    return max(0, round_half_up(line.qty * unit))


def courtesy_units(discount: Discount | None, qty: Decimal | None) -> int | None:
    """#1744 (proposed, "cortesia-por-plato"): how many of a line of `qty` units a courtesy makes
    free, when it is fewer than all of them; None when it is the whole line (no `qty` on it, the
    line has no more units than that, or it is sold by weight: its quantity is no whole number)."""
    if discount is None or discount.kind is not DiscountKind.courtesy or discount.qty is None:
        return None
    if qty is None or qty != qty.to_integral_value() or discount.qty >= qty:
        return None
    return discount.qty


def discount_amount(base: int, discount: Discount | None, *, qty: Decimal | None = None) -> int:
    """What a discount takes off `base`. `qty` is the line's quantity, for a courtesy on some of
    its units (#1744): those units' even share of `base`, the first units taking the leftover
    centavos (`split_evenly`'s rule, worked out with no list per unit). None: the order's."""
    if discount is None or base <= 0:
        return 0
    if discount.kind is DiscountKind.courtesy:
        units = courtesy_units(discount, qty)
        if units is None:
            return base
        assert qty is not None
        each, left = divmod(base, int(qty))
        return min(base, units * each + min(units, left))
    if discount.kind is DiscountKind.percent:
        assert discount.percent is not None
        off = min(base, round_half_up(Decimal(base) * discount.percent / 100))
        # TM-2111 (proposed): rounded once above, then held at what the manager's PIN allowed.
        return off if discount.cap is None else min(off, discount.cap)
    assert discount.amount is not None
    return min(base, discount.amount)


def in_scope(line: OrderLine, discount: Discount | None) -> bool:
    """TM-2277 ("descuento-grupo"): whether the order's discount covers `line`. No scope: every
    line. "Solo comida": a line whose kind is set and is not a drink. "Solo bebidas": a drink. A
    line with no kind (an older tablet's) is in neither group."""
    if discount is None or discount.scope is None:
        return True
    if line.kind is None:
        return False
    return (line.kind is MenuItemKind.drink) is (discount.scope is DiscountScope.drinks)


def order_discount_base(order: Order) -> int:
    """What the order's discount comes off: the lines that count and that it covers (TM-2277),
    each after its own discount (rule 4). TM-2111: the base a tablet works a manager's cap out
    of."""
    return sum(
        line_gross(line) - discount_amount(line_gross(line), line.discount, qty=line.qty)
        for line in order.lines
        if counts(line) and in_scope(line, order.discount)
    )


def _paid_and_tip(order: Order, check_id: UUID | None = None) -> tuple[int, int]:
    live = [
        p
        for p in order.payments
        if p.reversal is None and (check_id is None or p.check_id == check_id)
    ]
    # #972: each payment is inside the cap, but a rogue tablet's can sum past it. The sums stop
    # at `MAX_CENTS` (they read "at least that much"), so the order is stored and flagged, never
    # refused as `out_of_range` (contract section 5).
    paid = min(sum(p.amount for p in live), MAX_CENTS)
    return paid, min(sum(p.tip for p in live), MAX_CENTS)


def _line_sums(amounts: Sequence[LineAmounts]) -> tuple[int, int, int]:
    """The total (net), tax and discount of some lines. #975: each line is inside the cap, but
    a rogue tablet's lines can sum past it. The sums stop at `MAX_CENTS` (they read "at least
    that much"), so the order is stored and flagged, never refused as `out_of_range`."""
    return (
        min(sum(a.net for a in amounts), MAX_CENTS),
        min(sum(a.tax for a in amounts), MAX_CENTS),
        min(sum(a.discount for a in amounts), MAX_CENTS),
    )


def _totals(total: int, tax: int, discount: int, paid: int, tip: int) -> Totals:
    return Totals(
        gross=min(total + discount, MAX_CENTS),  # #975: a sum of two capped sums
        subtotal=total - tax,
        discount=discount,
        tax=tax,
        total=total,
        tip=tip,
        paid=paid,
        due=total - paid,
    )


def counts(line: OrderLine) -> bool:
    """A line counts unless it was voided, or superseded by a line that replaced it."""
    return line.void is None and line.superseded_by is None


@dataclass(frozen=True)
class LineShare:
    """#1618: one check's part of a shared dish ("½ Guacamole $45.00")."""

    check_id: UUID
    part: int  # 1 for the first check by `seq`
    parts: int  # how many checks share the dish
    total: int
    tax: int
    discount: int


def line_shares(line: OrderLine, checks: Sequence[Check]) -> list[LineShare]:
    """#1618 (proposed): what each check that shares `line` pays of it, the checks by `seq` (then
    id), each of the line's net, IVA and discount divided evenly with the leftover centavos to the
    first (money rule 9). Empty for a line no checks share. `line` has its amounts computed."""
    if not line.share_check_ids:
        return []
    seq = {c.id: c.seq for c in checks}
    if any(c not in seq for c in line.share_check_ids):
        raise ValueError(f"line {line.id}: a check that shares it is not in the order")
    ids = sorted(line.share_check_ids, key=lambda c: (seq[c], c))
    n = len(ids)
    a = line.amounts
    return [
        LineShare(check_id=c, part=i, parts=n, total=total, tax=tax, discount=discount)
        for i, (c, total, tax, discount) in enumerate(
            zip(
                ids,
                split_evenly(a.net, n),
                split_evenly(a.tax, n),
                split_evenly(a.discount, n),
                strict=True,
            ),
            1,
        )
    ]


def _handed_round(amounts: Sequence[int], n: int) -> list[list[int]]:
    """Each amount in `n` even parts, its leftover centavos handed to the parts in turn, amount by
    amount, each starting where the one before stopped: the parts of every position then add up
    to `split_evenly(sum(amounts), n)` at that position."""
    start = 0
    out: list[list[int]] = []
    for amount in amounts:
        base, rest = divmod(amount, n)
        parts = [base] * n
        for k in range(rest):
            parts[(start + k) % n] += 1
        start = (start + rest) % n
        out.append(parts)
    return out


def share_parts(lines: Sequence[OrderLine], checks: Sequence[Check]) -> dict[UUID, list[LineShare]]:
    """#1695 (proposed, recommended default, waiter loop r26): what each check pays of every
    counting dish that checks share (money rule 9). The dishes that exactly the same checks share
    are one pool: its net, IVA and discount are each divided once, the checks by `seq` (then id)
    and the first taking the leftover centavos, so seats grouped to split equally pay equal parts
    to the centavo. Each dish's part on a check (what the bill shows) is its own even split, its
    leftover centavos handed round the checks dish by dish in id order, so a check's dish parts
    add up to its part of the pool. A pool of one dish is `line_shares` (#1618). The lines have
    their amounts computed; keyed by line id, empty for an order with no shared dish."""
    seq = {c.id: c.seq for c in checks}
    pools: dict[tuple[UUID, ...], list[OrderLine]] = {}
    for line in lines:
        if not counts(line) or not line.share_check_ids:
            continue
        if any(c not in seq for c in line.share_check_ids):
            raise ValueError(f"line {line.id}: a check that shares it is not in the order")
        ids = tuple(sorted(line.share_check_ids, key=lambda c: (seq[c], c)))
        pools.setdefault(ids, []).append(line)
    out: dict[UUID, list[LineShare]] = {}
    for ids, pooled in pools.items():
        n = len(ids)
        members = sorted(pooled, key=lambda x: str(x.id))
        nets = _handed_round([x.amounts.net for x in members], n)
        taxes = _handed_round([x.amounts.tax for x in members], n)
        discounts = _handed_round([x.amounts.discount for x in members], n)
        for x, net, tax, discount in zip(members, nets, taxes, discounts, strict=True):
            out[x.id] = [
                LineShare(
                    check_id=c,
                    part=i,
                    parts=n,
                    total=net[i - 1],
                    tax=tax[i - 1],
                    discount=discount[i - 1],
                )
                for i, c in enumerate(ids, 1)
            ]
    return out


def check_status(totals: Totals) -> CheckStatus:
    """Paid: it has a live payment and nothing is due. A reversal makes it open again."""
    return CheckStatus.paid if totals.paid > 0 and totals.due <= 0 else CheckStatus.open


def compute_order(order: Order) -> Order:
    """Return a copy of the order with every amount, and the status of each check, recomputed
    from its facts."""
    live = [line for line in order.lines if counts(line)]
    gross = {line.id: line_gross(line) for line in order.lines}
    own_discount = {
        line.id: discount_amount(gross[line.id], line.discount, qty=line.qty) for line in live
    }
    # TM-2277: the order's discount comes off the lines it covers and is shared over them alone.
    covered = [line for line in live if in_scope(line, order.discount)]
    after_own = [gross[line.id] - own_discount[line.id] for line in covered]
    order_discount = discount_amount(sum(after_own), order.discount)
    shared = {line.id: 0 for line in live}
    shared.update(zip((x.id for x in covered), allocate(order_discount, after_own), strict=True))

    lines: list[OrderLine] = []
    for line in order.lines:
        if not counts(line):
            amounts = LineAmounts(gross=gross[line.id], discount=0, net=0, tax=0)
        else:
            discount = own_discount[line.id] + shared[line.id]
            net = gross[line.id] - discount
            amounts = LineAmounts(
                gross=gross[line.id],
                discount=discount,
                net=net,
                tax=tax_included(net, line.tax_rate),
            )
        lines.append(line.model_copy(update={"amounts": amounts}))

    live_amounts = [line.amounts for line in lines if counts(line)]
    total, tax, discount_total = _line_sums(live_amounts)

    ordered = sorted(order.checks, key=lambda c: c.seq)
    by_check: dict[UUID, Totals] = {}
    if order.split_mode is SplitMode.equal:
        n = len(ordered)
        parts = zip(
            ordered,
            split_evenly(total, n),
            split_evenly(tax, n),
            split_evenly(discount_total, n),
            strict=True,
        )
        for check, part_total, part_tax, part_discount in parts:
            paid, tip = _paid_and_tip(order, check.id)
            by_check[check.id] = _totals(part_total, part_tax, part_discount, paid, tip)
    else:
        # #1289: in a split by seat, a line with no seat is shared by the checks of the split
        # and its amounts are divided evenly (the first checks take the extra centavo).
        by_seat = order.split_mode is SplitMode.by_seat
        members = [c for c in ordered if c.in_split] if by_seat else []
        # #1618: a dish some checks share is theirs alone, never in the dishes every check shares.
        unseated = (
            [x.amounts for x in lines if counts(x) and x.seat is None and not x.share_check_ids]
            if members
            else []
        )
        share = {c.id: (0, 0, 0) for c in ordered}
        shared_parts: dict[UUID, list[LineShare]] = {c.id: [] for c in ordered}
        # #1695: the dishes the same checks share are one pool, divided once.
        for dish_parts in share_parts(lines, ordered).values():
            for part in dish_parts:
                shared_parts[part.check_id].append(part)
        if unseated:
            s_total, s_tax, s_discount = _line_sums(unseated)
            n = len(members)
            for c, a, b, d in zip(
                members,
                split_evenly(s_total, n),
                split_evenly(s_tax, n),
                split_evenly(s_discount, n),
                strict=True,
            ):
                share[c.id] = (a, b, d)
        for check in ordered:
            own = [
                x.amounts
                for x in lines
                if counts(x)
                and not x.share_check_ids
                and x.check_id == check.id
                and not (members and x.seat is None)
            ]
            own += [
                LineAmounts(gross=0, discount=y.discount, net=y.total, tax=y.tax)
                for y in shared_parts[check.id]
            ]
            o_total, o_tax, o_discount = _line_sums(own)
            a, b, d = share[check.id]
            paid, tip = _paid_and_tip(order, check.id)
            by_check[check.id] = _totals(
                min(o_total + a, MAX_CENTS),
                min(o_tax + b, MAX_CENTS),
                min(o_discount + d, MAX_CENTS),
                paid,
                tip,
            )

    checks: list[Check] = [
        c.model_copy(update={"totals": by_check[c.id], "status": check_status(by_check[c.id])})
        for c in order.checks
    ]
    paid, tip = _paid_and_tip(order)
    return order.model_copy(
        update={
            "lines": lines,
            "checks": checks,
            "totals": _totals(total, tax, discount_total, paid, tip),
        }
    )


def totals_match(order: Order) -> bool:
    """True when the amounts on the document are the ones these rules give. A check's status
    is not an amount: a stale one is corrected, not reported."""
    fresh = compute_order(order)
    return (
        fresh.totals == order.totals
        and [c.totals for c in fresh.checks] == [c.totals for c in order.checks]
        and [line.amounts for line in fresh.lines] == [line.amounts for line in order.lines]
    )


def tip_suggestions(total: int, percents: Sequence[Decimal]) -> list[int]:
    """The tip each percent suggests for a check or an order: that percent of its `total`
    (with IVA, after discounts), rounded half up. In the order of `percents`
    (`PosSettings.tip_presets_pct`)."""
    if not 0 <= total <= MAX_CENTS:
        raise ValueError("the total must be from 0 to 2^53 - 1 centavos")
    tips = []
    for percent in percents:
        if percent < 0:
            raise ValueError("a tip percent cannot be negative")
        tip = round_half_up(Decimal(total) * percent / 100)
        if tip > MAX_CENTS:
            raise ValueError("the tip must stay within 2^53 - 1 centavos")
        tips.append(tip)
    return tips


BIG_TIP_PCT = 30
"""#858 (proposed): the tips of a check together over this percent of its total are a big tip:
a person without `pos.discount` needs a manager's PIN for it (`Payment.tip_approval`)."""


def is_big_tip(tips: int, check_total: int) -> bool:
    """Whether `tips` (all the live tips of a check, the new one included) are more than
    `BIG_TIP_PCT` percent of the check's `total`. Whole centavos, no rounding."""
    return tips * 100 > check_total * BIG_TIP_PCT


def expected_cash(
    opening_float: int,
    cash_payments: int,
    cash_in: int,
    cash_out: int,
    withdrawals: int,
    corrections: int = 0,
) -> int:
    """What should be in the drawer. `cash_payments` is amount + tip of every live cash payment
    (change is already out of it, because `amount` is what was applied)."""
    return opening_float + cash_payments + cash_in - cash_out - withdrawals + corrections
