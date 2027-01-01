"""#1679 (proposed, recommended default "devolver-platillo"): a dish refunded on a closed bill.

"Devolver un platillo" adds a `dish_refunded` event (`tamal_contracts.pos.DishRefundData`): the
dishes, the payment the money goes back on, the drawer that pays it, the amount the device worked
out and, if the cashier chose it, the payment's whole tip. The bill stays closed and nothing is
rewritten: the refund is a fact added by id, and every number here is read from the merged
document, so any order of arrival ends the same.

- **Amount** (`refund_amount`): each dish's line `amounts.net` (its price with IVA, less its
  share of every discount) shared by unit as a split shares centavos (`money.split_evenly`: the
  first units take the leftover centavos), the units taken in the order of the line's refunds by
  (`at` to the millisecond, then id). Integers only, nothing rounded. A line sold by weight, or
  with a fractional quantity, is refunded whole (its whole `net`). The units a courtesy freed
  (`Discount.qty`, #1744, proposed) are worth nothing and come last: `net` is shared by the units
  paid for, which a refund takes first.
- **Over** (`standing_refunds`): a refund that names an unknown, voided or replaced dish, more of
  a dish than is left of it, a unit a courtesy freed (#1750, proposed, `takes_free`: a line made
  free whole, or one past the units paid for; the rule gives it nothing, and unless it is over
  for another reason too it still uses up the units paid for it covers), an unknown or reversed
  payment, more than is left on its payment
  (amount plus tip, less the earlier refunds on it), a tip that is not the payment's whole tip
  (or one already given back), or an `amount` that is not the rule's. It is stored and counted as
  given (the money went); `refunds_off` makes the order `sync_conflict`, for a person.
- **A whole bill** (#1851, proposed, recommended default "devolver-toda"): the parts of one
  "Devolver toda la cuenta" (one refund per payment, the same `data.whole_bill_id`, the same
  dishes) are one refund (`work_out`): the dishes are taken once, the parts' `amount`s add up to
  their worth, each part's money is checked on its own payment, and if one is over all are.
  What one gives back is `whole_bill.plan`.
- **Money** (`drawer_refunds`): the drawer that paid it is the shift its `shift_id` names, as a
  payment's (`shifts.drawer_of`'s rule): a cash one leaves that drawer with its tip; a card one
  was given back on the terminal.

Pure: no clock, no database. The app's twin is `apps/app/src/local/dishRefund.ts`; both pass the
shared vectors in `packages/api-contracts/vectors/dish_refund.json`.
"""

import datetime as dt
from collections.abc import Callable, Collection, Iterable, Mapping, Sequence
from dataclasses import dataclass
from decimal import Decimal
from uuid import UUID

from pydantic import ValidationError

from tamal_contracts.money import counts, courtesy_units
from tamal_contracts.pin import instant_ms
from tamal_contracts.pos import (
    DiscountKind,
    DishRefund,
    DishRefundData,
    Order,
    OrderEvent,
    OrderEventKind,
    PaymentMethod,
)

REFUND_REACH_DAYS = 7
"""#1679 (proposed): the server's corte reads the dish refunds of bills of a business date up to
this many days before its shift's (and a day after): a refund of an older bill is stored and
counted on the bill, but no drawer's corte lists it."""


@dataclass(frozen=True)
class LineFact:
    """What the rule reads of a line: its quantity, its `amounts.net`, whether it counts, how
    many of its units a courtesy freed (`Discount.qty`, #1744; 0 when none or the whole line),
    and whether a courtesy freed the whole line (`comped`, #1750)."""

    qty: Decimal
    net: int
    live: bool
    free: int = 0
    comped: bool = False


def takes_free(line: LineFact, done: Decimal, qty: Decimal) -> bool:
    """#1750 (proposed, "devolver-sin-cortesia"): `qty` of `line`, after `done` of it was
    refunded, names a unit a courtesy freed: any of a line made free whole, or one past the
    units paid for (a refund takes those first). It cost the guest nothing: the tablet never
    offers it, and a refund that names it is over (stored and flagged, never refused)."""
    if line.comped:
        return True
    return line.free > 0 and done + qty > line.qty - line.free


def _paid_part(line: LineFact, done: Decimal, qty: Decimal) -> Decimal:
    """Of `qty` of `line` after `done`, the units paid for it covers (skeptic review round 1):
    a refund that also names a freed unit still uses them up, so they are never given back twice
    (a 0.29.0 tablet wrote "2 of 2" for a line with 1 free, honest then)."""
    if not takes_free(line, done, qty):
        return qty
    paid = Decimal(0) if line.comped else line.qty - line.free
    return max(Decimal(0), min(qty, paid - done))


@dataclass(frozen=True)
class PaymentFact:
    """What the rule reads of a payment: its amount and tip, and whether it was reversed."""

    amount: int
    tip: int
    reversed: bool


@dataclass(frozen=True)
class Asked:
    """One refund as the device wrote it (`DishRefundData`, with its event's id and `at`), and
    the "Devolver toda la cuenta" it is part of (`whole`, `data.whole_bill_id`, #1851)."""

    id: str
    at_ms: int
    payment_id: str
    items: tuple[tuple[str, Decimal], ...]
    amount: int
    tip: int
    whole: str | None = None


@dataclass(frozen=True)
class Worked:
    """What the rule gives one refund: its amount by the rule, whether it went over, and each
    dish's part of that amount (line id, how much of it, centavos), as the refund lists them."""

    id: str
    computed: int
    over: bool
    shares: tuple[tuple[str, Decimal, int], ...] = ()


def _whole(value: Decimal) -> bool:
    return value == value.to_integral_value()


def unit_share(line: LineFact, done: Decimal, qty: Decimal) -> int | None:
    """What `qty` of `line` is worth, after `done` of it was refunded: the units from `done` on of
    the line's `net` split evenly by unit (the first units take the leftover centavos), or the
    whole `net` for a line sold by weight or with a fractional quantity, refunded whole. None:
    not a refund the line allows (voided or replaced, nothing asked, more than is left, a part of
    a unit, or a part of a weighed line)."""
    if not line.live or qty <= 0 or done + qty > line.qty:
        return None
    if _whole(line.qty) and _whole(qty) and _whole(done):
        # `money.split_evenly(net, paid)[done : done + qty]` summed, with no list of units (a
        # line's quantity may be huge): each unit is `base`, the first `extra` take a centavo.
        # The units a courtesy freed (#1744) come last and are worth nothing: `net` is what the
        # paid ones cost, so a refund takes them first.
        paid = int(line.qty) - line.free
        base, extra = divmod(line.net, paid)
        start, end = min(int(done), paid), min(int(done + qty), paid)
        return base * (end - start) + max(0, min(end, extra) - start)
    if done == 0 and qty == line.qty:
        return line.net
    return None


def work_out(
    lines: Mapping[str, LineFact], payments: Mapping[str, PaymentFact], asked: Iterable[Asked]
) -> list[Worked]:
    """Each refund's amount by the rule and whether it went over, in the order of (`at_ms`, id).
    What a refund that went over asked of a dish is not taken from that dish, so a later honest
    one still finds it; its money is taken from its payment (it was given back). #1750: one over
    only because it names a freed unit still takes the units paid for it covers.

    #1851 (proposed, "devolver-toda"): the parts of one "Devolver toda la cuenta" (the same
    `whole`) are one refund, worked out where its first part falls: every part names the same
    dishes (else all are over), the dishes are taken once, each part's money is checked on its
    own payment, and their `amount`s add up to the dishes' worth. If one part is over, all are,
    and none of the dishes is taken (unless, #1750, a freed unit is the only reason); each
    part's `computed` is the dishes' worth."""
    return _work(lines, payments, asked).worked


@dataclass(frozen=True)
class Ledger:
    """What `_work` leaves: each refund's view, how much of each line the refunds took, what is
    left on each payment (amount and tip less its refunds, 0 once reversed), and the payments
    whose tip went back."""

    worked: list[Worked]
    done: dict[str, Decimal]
    left: dict[str, int]
    tips_back: frozenset[str]


def _groups(asked: Iterable[Asked]) -> list[list[Asked]]:
    """The refunds by (`at_ms`, id), the parts of one whole-bill refund (#1851) together where
    the first of them falls."""
    out: list[list[Asked]] = []
    wholes: dict[str, list[Asked]] = {}
    for r in sorted(asked, key=lambda a: (a.at_ms, a.id)):
        if r.whole is None:
            out.append([r])
        elif r.whole in wholes:
            wholes[r.whole].append(r)
        else:
            wholes[r.whole] = [r]
            out.append(wholes[r.whole])
    return out


def _same_dishes(a: Sequence[tuple[str, Decimal]], b: Sequence[tuple[str, Decimal]]) -> bool:
    return len(a) == len(b) and all(x == y for x, y in zip(a, b, strict=True))


def _work(
    lines: Mapping[str, LineFact], payments: Mapping[str, PaymentFact], asked: Iterable[Asked]
) -> Ledger:
    done: dict[str, Decimal] = {}
    left = {pid: 0 if p.reversed else p.amount + p.tip for pid, p in payments.items()}
    tips_back: set[str] = set()
    worked: list[Worked] = []
    for group in _groups(asked):
        lead = group[0]
        over = not all(_same_dishes(r.items, lead.items) for r in group)
        free = False
        computed = 0
        took: dict[str, Decimal] = {}
        shares: list[tuple[str, Decimal, int]] = []
        for line_id, qty in lead.items:
            line = lines.get(line_id)
            before = done.get(line_id, Decimal(0)) + took.get(line_id, Decimal(0))
            share = None if line is None else unit_share(line, before, qty)
            if line is None or share is None:
                over = True
                continue
            computed += share
            shares.append((line_id, qty, share))
            # #1750: the rule gives only what the units paid for are worth
            free = free or takes_free(line, before, qty)
            took[line_id] = took.get(line_id, Decimal(0)) + _paid_part(line, before, qty)
        for r in group:
            pay = payments.get(r.payment_id)
            if pay is None:
                over = True
                continue
            if r.tip not in (0, pay.tip) or (r.tip > 0 and r.payment_id in tips_back):
                over = True
            if r.amount + r.tip > left[r.payment_id]:
                over = True
            left[r.payment_id] = max(0, left[r.payment_id] - r.amount - r.tip)
            if r.tip > 0:
                tips_back.add(r.payment_id)
        if sum(r.amount for r in group) != computed:
            over = True
        if not over:
            for line_id, qty in took.items():
                done[line_id] = done.get(line_id, Decimal(0)) + qty
        worked.extend(
            Worked(id=r.id, computed=computed, over=over or free, shares=tuple(shares))
            for r in group
        )
    return Ledger(worked=worked, done=done, left=left, tips_back=frozenset(tips_back))


def refund_data(event: OrderEvent) -> DishRefundData | None:
    """The refund a `dish_refunded` event says, or None: another kind, or `data` the contract
    does not read (stored as sent, and the order is `sync_conflict`). Skeptic review round 1:
    every id in its canonical spelling (lowercase, hyphens), as the app's reader and the
    server's corte query match them, so no reader counts a refund another skips."""
    if event.kind is not OrderEventKind.dish_refunded:
        return None
    try:
        data = DishRefundData.model_validate(event.data)
    except ValidationError:
        return None
    raw = event.data
    items = raw.get("items")
    # #1851: a whole-bill refund's id in its canonical spelling too (null or absent: none)
    whole = None if data.whole_bill_id is None else str(data.whole_bill_id)
    spelled = (
        raw.get("payment_id") == str(data.payment_id)
        and raw.get("shift_id") == str(data.shift_id)
        and raw.get("whole_bill_id") == whole
        and isinstance(items, list)
        and all(
            isinstance(row, dict) and row.get("line_id") == str(item.line_id)
            for row, item in zip(items, data.items, strict=True)
        )
    )
    return data if spelled else None


@dataclass(frozen=True)
class Refund:
    """A standing dish refund of an order: its event, what it says, and the rule's view of it."""

    event: OrderEvent
    data: DishRefundData
    computed: int
    over: bool
    shares: tuple[tuple[str, Decimal, int], ...]
    """`Worked.shares`: they add up to `computed`."""


@dataclass(frozen=True)
class DayRefund:
    """A dish refund the corte counts, as the day's lists place it: its `amount` (centavos, no
    tip), the tip it gave back, the local hour of its `at` and the waiter it comes off (None:
    nobody's), the payment method, and the bill and shares for the dish rows."""

    amount: int
    tip: int
    hour: str
    waiter: UUID | None
    method: PaymentMethod
    order: Order
    refund: Refund
    day: dt.date
    """The business date it falls on."""


# TODO: #1785 a courtesy on the whole order frees every line too: read it as `comped`.
def _facts(order: Order) -> tuple[dict[str, LineFact], dict[str, PaymentFact]]:
    lines = {
        str(line.id): LineFact(
            qty=line.qty,
            net=line.amounts.net,
            live=counts(line),
            free=courtesy_units(line.discount, line.qty) or 0,
            comped=line.discount is not None
            and line.discount.kind is DiscountKind.courtesy
            and courtesy_units(line.discount, line.qty) is None,
        )
        for line in order.lines
    }
    payments = {
        str(pay.id): PaymentFact(amount=pay.amount, tip=pay.tip, reversed=pay.reversal is not None)
        for pay in order.payments
    }
    return lines, payments


def _asked(event: OrderEvent, data: DishRefundData) -> Asked:
    return Asked(
        id=str(event.id),
        at_ms=instant_ms(event.at),
        payment_id=str(data.payment_id),
        items=tuple((str(item.line_id), item.qty) for item in data.items),
        amount=data.amount,
        tip=data.tip,
        whole=None if data.whole_bill_id is None else str(data.whole_bill_id),
    )


def ledger(order: Order) -> Ledger:
    """#1851: what the order's readable dish refunds leave (`_work`): what each took of a line,
    what is left on each payment and whose tip went back."""
    parsed = [(e, d) for e in order.events if (d := refund_data(e)) is not None]
    lines, payments = _facts(order)
    return _work(lines, payments, (_asked(e, d) for e, d in parsed))


def standing_refunds(order: Order) -> list[Refund]:
    """The order's dish refunds that the contract reads, by (`at` to the millisecond, id), each
    with the rule's amount and whether it went over."""
    parsed = [(e, d) for e in order.events if (d := refund_data(e)) is not None]
    lines, payments = _facts(order)
    worked = {w.id: w for w in work_out(lines, payments, (_asked(e, d) for e, d in parsed))}
    out = []
    for e, d in parsed:
        w = worked[str(e.id)]
        out.append(Refund(event=e, data=d, computed=w.computed, over=w.over, shares=w.shares))
    return sorted(out, key=lambda r: (instant_ms(r.event.at), str(r.event.id)))


def unknown_refund_shift(order: Order, shifts: Collection[UUID]) -> bool:
    """#1689 (proposed): a dish refund the contract reads names a drawer (`data.shift_id`) that
    is not among `shifts` (the shifts of the order's location the server holds or the push
    brings): it pays from no drawer the server knows, so no corte lists it. The server stores it
    and flags the order `sync_conflict`, worked out again on every push of the order."""
    return any(
        (data := refund_data(event)) is not None and data.shift_id not in shifts
        for event in order.events
        if event.kind is OrderEventKind.dish_refunded
    )


def refund_shift_ids(orders: Iterable[Order]) -> set[UUID]:
    """The drawers (`data.shift_id`) the readable dish refunds of `orders` name."""
    return {
        data.shift_id
        for order in orders
        for event in order.events
        if (data := refund_data(event)) is not None
    }


# TODO: #1699 flag a recorder without `pos.pay` and a refund on an order that is not closed.
def refunds_off(order: Order) -> bool:
    """A dish refund does not fit the bill: unreadable, or over (`standing_refunds`). The server
    stores it and flags the order `sync_conflict` (`flags.needs_a_person`)."""
    events = [e for e in order.events if e.kind is OrderEventKind.dish_refunded]
    if not events:
        return False
    if any(refund_data(e) is None for e in events):
        return True
    return any(r.over for r in standing_refunds(order))


def refund_amount(order: Order, items: Sequence[tuple[UUID, Decimal]]) -> int | None:
    """What a new refund of `items` is worth on `order` after its standing refunds (a device asks
    this before it writes one), or None when the dishes do not allow it, or when they name a
    unit a courtesy freed (#1750). #1851: the dishes of a whole-bill refund count once, not once
    per part (`ledger`)."""
    lines, _ = _facts(order)
    done = dict(ledger(order).done)
    total = 0
    for line_id, qty in items:
        key = str(line_id)
        line = lines.get(key)
        before = done.get(key, Decimal(0))
        share = None if line is None else unit_share(line, before, qty)
        if share is None or (line is not None and takes_free(line, before, qty)):
            return None
        total += share
        done[key] = done.get(key, Decimal(0)) + qty
    return total


# TODO: #1699 work out an order's refunds once per corte, not again for each of its payments.
def tip_refunded_at(order: Order, payment_id: UUID) -> dt.datetime | None:
    """When the payment's tip was first given back by a dish refund (by `at`, then id), or None.
    Only a refund that gave back the whole tip counts (security review round 1): a part of it is
    over, flagged for a manager, and leaves the tip owed to its waiter."""
    tip = next((pay.tip for pay in order.payments if pay.id == payment_id), 0)
    for r in standing_refunds(order):
        if r.data.payment_id == payment_id and r.data.tip > 0 and r.data.tip == tip:
            return r.event.at
    return None


def drawer_refunds(
    orders: Iterable[Order], shift_id: UUID, drawer: Callable[[UUID, dt.datetime], UUID]
) -> list[DishRefund]:
    """The dish refunds of `orders` whose drawer is `shift_id`: `drawer(data.shift_id, at)`, the
    payment rule the caller passes (`shifts.drawer_at`), by (`at` to the millisecond, id). One
    whose payment is not on its order pays from no drawer (it is `sync_conflict`)."""
    rows: list[DishRefund] = []
    for order in orders:
        methods = {pay.id: pay.method for pay in order.payments}
        for r in standing_refunds(order):
            method = methods.get(r.data.payment_id)
            if method is None or drawer(r.data.shift_id, r.event.at) != shift_id:
                continue
            rows.append(
                DishRefund(
                    order_id=order.id,
                    folio=order.folio,
                    event_id=r.event.id,
                    payment_id=r.data.payment_id,
                    method=method,
                    amount=r.data.amount,
                    tip=r.data.tip,
                    authorized_by=r.event.authorized_by,
                    at=r.event.at,
                    over=r.over,
                    # #1689: the server's mark: no proof of this refund's money, or no manager
                    unverified=r.event.unproven,
                )
            )
    return sorted(rows, key=lambda d: (instant_ms(d.at), str(d.event_id)))


def cash_out(rows: Iterable[DishRefund]) -> int:
    """What the cash ones among `rows` took from the drawer: amount and tip."""
    return sum(r.amount + r.tip for r in rows if r.method is PaymentMethod.cash)
