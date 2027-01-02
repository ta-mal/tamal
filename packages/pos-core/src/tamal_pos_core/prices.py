"""#310 (ERMO, 2026-12-10, "Flag any change"): a POS line charged off the menu price holds the
sale for review (`SyncFlag.price_changed`).

A line is checked once, when the server first receives it: a line's price, quantity and options
never change after that (contract 5.1), and a later change of the menu (a new price, the
open-price mark) must never clear a hold nobody reviewed, so the flag stays on the order
(`flags.STICKY`) until a person clears the hold. Every line the push brings is checked, voided or
replaced ones too: an honest tablet rings every line at the menu's price.

A line is off the menu (each rule but the first is proposed by ERMO's agent, not decided by him):
- its `price` is not the menu price in effect at the location on the order's business date, or
  there is none to compare with; since #463 (proposed), when the server receives the line on
  another business date (a backdated order, or a new line on an older order), on that date too
  (`days_checked`);
- its quantity has a fraction, which would charge a part of the plate, unless the item is marked
  "sold by weight" (#462, proposed: its `price` is per kilo and any quantity is fine, but one
  so small that a priced line charges 0 centavos is held, and since #470, proposed, one under
  1 g, `MIN_WEIGHT_KG`; since #477, proposed, one under the item's own minimum when an owner set
  it, `MenuItem.min_weight_kg`, which is never below that 1 g);
- one of its options is not the catalog's: another `price_delta`, an option the catalog does not
  have, of another group than the line says, or of a group the item does not offer; or an option
  that takes money off (`price_delta` below 0) is taken more than once (however it is listed), or
  more money-off options of a group than its `max_select`; or one of its options is archived
  (#462, proposed: an expired promo, as an archived item);
- its `tax_rate` is not the menu's on its order's business date (#462, proposed: the rate the
  snapshot gives, the price row's or the tenant's default, dated since #473), when the caller
  passes one; for a line received on another business date, the rate of that date, or its
  order's date's when not lower (#473, proposed, `_rate_ok`).
A line of an item marked "open price" (market fish, the daily special) is held only for the
checks above that are not its price or quantity (#746, proposed: its options and tax rate), or
when its `price`, or what it charges in all (`OPEN_PRICE_FLOOR`, #791), is under 1 peso (a
manager's approval never lifts that), or its `price` or net unit price (money-off options taken
off) is under the item's own floor, `MenuItem.min_price` (#750, proposed), unless a manager's
proven `price_approval` comes with it (`price_approved`). A line of an off-menu item
(#1930, proposed, "platillo-libre": a dish the menu does not have, `MenuPrices.off_menu`) is
held when its `price`, or what it charges in all, is under 1 peso (never lifted), its quantity
has a fraction, its tax rate or options fail as any line's, or its `price` is above the
location's limit a unit (`off_menu_pin_above`) with no manager's proven approval; its price is
never compared with a menu price. A line of an item
the catalog does not know is `unknown_menu_item`'s. A discount recorded as a discount leaves
`price` alone and is `permission_missing`'s (`pos.discount`).
"""

import datetime as dt
from collections import Counter
from decimal import Decimal
from uuid import UUID

from tamal_contracts import pin
from tamal_contracts.money import round_half_up
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderLine, SyncFlag
from tamal_pos_core.context import UNCHECKED, MenuPrices, PushContext
from tamal_pos_core.identity import at_an_edge

OPEN_PRICE_FLOOR = 100
"""#746 (proposed, the recommended default): the least an open-price line's `price` may be, in
centavos (1 peso; for an item sold by weight, per kilo). Under it the line is held, so a
waiter cannot ring the fish at 1 centavo. Since #750 (proposed) a dish may have a higher floor of
its own (`MenuPrices.min_price`)."""


def price_approved(line: OrderLine, ctx: PushContext, *, proven: bool = False) -> bool:
    """#750 (proposed): a manager allowed this line's open price under the floor. The line carries
    `price_approval`, whose person may discount (`pos.discount`, when the staff is known) and
    whose proof is the one only that person's PIN, typed on the pushing device for this very line
    and its price at that instant, could make (`UNCHECKED`: taken as given, like every proof
    then). An approval that does not check lifts nothing: the line is held as without one, and
    the proof is also `identity_unverified`'s (`identity.new_acts_of_order`).

    `proven` (#791, proposed): the server already checked this very approval when it first
    received the line (`rung_off_menu`), so another device's push that checks the line again does
    not check the proof again: it is made with the first device's key and would fail."""
    approval = line.price_approval
    if approval is None:
        return False
    if ctx.staff is not None and Permission.pos_discount not in ctx.staff.get(
        approval.authorized_by, ()
    ):
        return False
    if proven or ctx.proof_keys is UNCHECKED:
        return True
    key = ctx.proof_keys.get(approval.authorized_by)
    if key is None:
        return False
    # #791 (proposed): the proof signs the price the line was rung at.
    # #1023: a far-off approval is held at the calendar's edge; the proof signs the time sent.
    typed_at = ctx.signed_price_at.get(line.id) if at_an_edge(approval.at) else None
    message = pin.price_authorization_message(
        approval.authorized_by, ctx.device_id, line.id, typed_at or approval.at, line.price
    )
    return pin.verify(key, message, approval.authorization_proof)


MIN_WEIGHT_KG = Decimal("0.001")
"""#470 (proposed, the recommended default): the least a line of an item sold by weight may weigh,
1 g. Less is a typo (0.0001 kg for 1 kg) or a plate given away, and is held."""


def days_checked(order: Order, ctx: PushContext) -> tuple[dt.date, ...]:
    """The business dates a new line of `order` is checked against: the order's own, and since
    #463 (proposed) also the server's business date when it receives the push, when that is
    another day. A tablet sends `opened_at`, so it could backdate an order to sell at an older,
    lower price; a price that did not change between the two days holds nothing."""
    if ctx.received_at is None or ctx.business_date_of is None:
        return (order.business_date,)
    today = ctx.business_date_of(ctx.received_at)
    return (order.business_date,) if today == order.business_date else (order.business_date, today)


def _rate_ok(rate: Decimal, rates: list[Decimal | None]) -> bool:
    """Whether a line's tax rate is the menu's: `rates` are the rates of `days_checked`, its
    order's day first and the day received last. A late line may be at the day received's rate
    (the one the tablet pulled), or at its order's day's when that is not lower (#473, proposed:
    a tablet that was offline sold at its day's rate; a lower one is held as a price is, since
    the tablet could backdate the order to book less IVA)."""
    ordered, received = rates[0], rates[-1]
    return rate == received or (
        rate == ordered and ordered is not None and received is not None and ordered >= received
    )


LATE_MIN_WEIGHT_DAYS = 2
"""#512 (proposed, the recommended default): how many calendar days the order's business date may
be before the business date the server receives a line on and still have the order's day's
minimum weight count. An honest tablet offline overnight is within it; an order dated further
back (a wrong or tampered clock) is held to the minimum of the day received. Closed days count
too, so a tablet offline over a closed stretch may be held, and a person clears it."""


def _least_weight(item: UUID, days: tuple[dt.date, ...], prices: MenuPrices) -> Decimal:
    """The least a line of a by-weight item may weigh. With the dated minimum (#501, proposed),
    the lowest of the days checked (an unset day counts as the 1 g floor), so a plate rung before
    the owner set or raised the minimum is not held; else the item's current minimum. `days` is
    `days_checked`: the order's business date first, the day received last. Since #512
    (proposed), an order dated more than `LATE_MIN_WEIGHT_DAYS` days before the day received is
    checked against that day's minimum only; a backdate within the window still gets the lower
    minimum of its day (the money stays right, as the price is checked on both days)."""
    if prices.min_weight_on is None:
        return max(MIN_WEIGHT_KG, prices.min_weight.get(item, MIN_WEIGHT_KG))
    on = prices.min_weight_on

    def least(day: dt.date) -> Decimal:
        return max(MIN_WEIGHT_KG, on(item, day) or MIN_WEIGHT_KG)

    ordered, received = days[0], days[-1]
    if (received - ordered).days > LATE_MIN_WEIGHT_DAYS:
        return least(received)
    return min(least(day) for day in days)


def _off_menu(
    line: OrderLine, days: tuple[dt.date, ...], prices: MenuPrices, approved: bool = False
) -> bool:
    item = line.menu_item_id
    if item in prices.off_menu:
        # #1930 (proposed): a dish not on the menu is rung at the price the waiter typed, never
        # compared with a menu price. The 1 peso floor on the price and on what the line charges
        # and no part of a plate hold for everyone; above the location's limit a manager's
        # proven approval is needed, and it lifts that limit only, never the floor.
        charged = round_half_up(
            line.qty * (line.price + sum(m.price_delta * m.qty for m in line.modifiers))
        )
        if (
            line.price < OPEN_PRICE_FLOOR
            or charged < OPEN_PRICE_FLOOR
            or line.qty != line.qty.to_integral_value()
            or (line.price > prices.off_menu_pin_above and not approved)
        ):
            return True
    elif item in prices.open_price:
        # #746 (proposed): open price turns off the price and quantity checks only; a price
        # under the floor, the tax rate and the options are checked like any other line's. The
        # floor is on the price and on what the line charges (a tiny quantity or a money-off
        # option must not get round it).
        # #750 (proposed): a manager's proven approval lifts the dish's own floor, but not a line
        # that charges nothing (a free plate is a courtesy's job) and not a part of a plate.
        # #791 (proposed): the 1 peso floor is the plain floor, on the price and on what the
        # line charges, approved or not; an approval lifts the dish's own floor down to it.
        charged = round_half_up(
            line.qty * (line.price + sum(m.price_delta * m.qty for m in line.modifiers))
        )
        if line.price < OPEN_PRICE_FLOOR or charged < OPEN_PRICE_FLOOR:
            return True
        # #750 (proposed): the dish's own floor, when an owner set one, on the net unit price
        # (a money-off option must not get under it); and a part of a plate of a dish not sold
        # by weight is held, as it would charge less than the floor.
        floor = prices.min_price.get(item)
        if floor is not None:
            net = line.price + sum(m.price_delta * m.qty for m in line.modifiers)
            if (not approved and (line.price < floor or net < floor)) or (
                item not in prices.by_weight and line.qty != line.qty.to_integral_value()
            ):
                return True
    elif any(line.price != prices.price_on(item, day) for day in days):
        return True
    if item in prices.open_price or item in prices.off_menu:
        pass
    elif line.menu_item_id in prices.by_weight:
        # Any weight from 1 g, and one that charges something: 0.0001 kg is a typo for 1 kg, and
        # 0.000001 kg would be a free plate.
        # #477 (proposed): the item's own minimum, when an owner set one, else the 1 g floor.
        if line.qty < _least_weight(item, days, prices) or (
            line.price > 0 and round_half_up(line.qty * line.price) == 0
        ):
            return True
    elif line.qty != line.qty.to_integral_value():
        return True
    rate_on = prices.tax_rate_on
    if rate_on is not None and not _rate_ok(line.tax_rate, [rate_on(item, day) for day in days]):
        return True
    if wrong_kind(line, prices):
        return True
    offered = prices.item_groups.get(line.menu_item_id, ())
    for m in line.modifiers:
        if (
            m.option_id in prices.archived_options
            or prices.option_deltas.get(m.option_id) != m.price_delta
            or prices.option_groups.get(m.option_id) != m.group_id
            or m.group_id not in offered
        ):
            return True
    # Money off: each option at most once, and no more of them in a group than it allows.
    # TODO: #1911 also hold a group whose options in all (with `qty`) pass its `max_select`.
    per_option: Counter[UUID] = Counter()
    per_group: Counter[UUID] = Counter()
    for m in line.modifiers:
        if m.price_delta < 0:
            per_option[m.option_id] += m.qty
            per_group[m.group_id] += m.qty
    return any(n > 1 for n in per_option.values()) or any(
        n > prices.group_max.get(group, 1) for group, n in per_group.items()
    )


def with_verified_approvals(stored: Order | None, merged: Order, ctx: PushContext) -> Order:
    """#796 (proposed): `server_verified` is the server's. A line the server holds keeps its own
    mark (the merge keeps the stored line); a line it receives now gets the mark from
    `price_approved` on this push, whatever the device wrote: a device cannot vouch for itself."""
    seen = {line.id for line in stored.lines} if stored is not None else set()
    lines = []
    for line in merged.lines:
        approval = line.price_approval
        if approval is not None and line.id not in seen:
            ok = price_approved(line, ctx)
            if approval.server_verified != ok:
                line = line.model_copy(
                    update={"price_approval": approval.model_copy(update={"server_verified": ok})}
                )
        lines.append(line)
    return merged.model_copy(update={"lines": lines})


def wrong_kind(line: OrderLine, prices: MenuPrices) -> bool:
    """TM-2277 ("descuento-grupo"): the kind a line says (`OrderLine.kind`) decides whether "Solo
    comida" or "Solo bebidas" takes money off it, so a beer said to be a dish is held like a wrong
    price. A line that says no kind (an older tablet's) is in neither group: nothing to check."""
    known = prices.kinds.get(line.menu_item_id)
    return line.kind is not None and known is not None and line.kind is not known


def rung_off_menu(stored: Order | None, merged: Order, ctx: PushContext) -> bool:
    """Whether a line of `merged` the server had not received before (`stored` is what it had)
    is off the menu. False when the caller passes no menu prices. A table merge's copies are
    left out by the caller, `merge_order` (#481, `merge_copies`).

    #517 (proposed): a line of an unknown item is not checked, and `unknown_menu_item` is worked
    out again on every push. So on the push that clears it (`stored` carries it and every item
    of `merged` is known now), the lines the server held are checked too, on the same days as a
    new line (`days_checked`: a tablet could backdate the order to an older, lower price). The
    server does not know which of them were unknown, so lines checked on arrival are checked
    again then: one rung before a price change of that day is held, and a person clears it."""
    prices = ctx.menu_prices
    if prices is None:
        return False
    seen = {line.id: line for line in stored.lines} if stored is not None else {}
    # #791, #796 (proposed): an approval the server proved when it received the line carries
    # `server_verified`; a line is fixed once created, so the same approval still stands, whatever
    # else is wrong with the order.
    known = ctx.menu_item_ids
    unchecked = (
        stored is not None
        and SyncFlag.unknown_menu_item in stored.flags
        and known is not None
        and all(line.menu_item_id in known for line in merged.lines)
    )
    days = days_checked(merged, ctx)
    for line in merged.lines:
        if known is not None and line.menu_item_id not in known:
            continue
        had = seen.get(line.id)
        proven = (
            had is not None
            and had.price_approval is not None
            and had.price_approval.server_verified
            and had.price_approval == line.price_approval
            and had.price == line.price
        )
        # TODO: #2288 on the #517 re-check, check a held line's kind against its kind when rung.
        if (had is None or unchecked) and _off_menu(
            line, days, prices, price_approved(line, ctx, proven=proven)
        ):
            return True
    return False
