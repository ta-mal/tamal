"""TM-2111 (proposed, recommended default "tope-descuento", waiter loop r118): a manager's PIN for a
percent off the whole order allows the pesos the PIN sheet showed, never more.

A tablet puts those pesos on the discount (`Discount.cap`) and the money rules hold it there
(`tamal_contracts.money.discount_amount`), so a dish rung after the PIN never takes the discount
past what the manager saw: the server computes the order with the cap, and a device whose amounts
took more is stored and flagged `totals_mismatch`, never refused.

An older tablet sends no cap. Its percent then grows with every dish rung after the PIN, and the
manager's PIN covers only what the order was worth when it was typed. `grew_past_its_pin` tells:
the percent of the dishes that count now is more than the percent of the dishes that counted at
the discount's `at` (rung at or before it, not taken off or replaced by then; a dish whose own
discount changed after it counts as nothing then, since its old value is gone). The order is then
held `permission_missing` for a manager to look at, never refused. A person who holds
`pos.discount` gave it on their own name and may let it grow; a new PIN (a new `at`) covers the
dishes rung by then. Pure: no clock, no database.
"""

import datetime as dt
from collections.abc import Collection, Mapping
from uuid import UUID

from tamal_contracts.money import discount_amount, in_scope, line_gross, order_discount_base
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import DiscountKind, Order, OrderLine


def _counted_then(line: OrderLine, order: Order) -> bool:
    """Whether `line` counted at the instant of the order's discount."""
    assert order.discount is not None
    at = order.discount.at
    if line.created_at > at:
        return False
    if line.void is not None and line.void.at <= at:
        return False
    if line.superseded_by is not None:
        by = next((x for x in order.lines if x.id == line.superseded_by), None)
        if by is not None and by.created_at <= at:
            return False
    return True  # a void or a replacement after the PIN: it counted when the manager saw it


def grew_past_its_pin(order: Order, staff: Mapping[UUID, Collection[Permission]]) -> bool:
    """Whether the order's percent, resting on a manager's PIN and with no cap, takes more now
    than it did when the PIN was typed."""
    off = order.discount
    if off is None or off.kind is not DiscountKind.percent or off.cap is not None:
        return False
    if off.authorized_by is None or Permission.pos_discount in staff.get(off.by, ()):
        return False  # no PIN behind it (the permission check's business), or the giver's own
    # TODO: #2182 count the dishes a join brought as covered when that join was approved (#2001).
    # TM-2277: a percent for one group of lines ("Solo comida") counted only that group then.
    then = sum(
        _worth_then(x, off.at) for x in order.lines if _counted_then(x, order) and in_scope(x, off)
    )
    return discount_amount(order_discount_base(order), off) > discount_amount(then, off)


def _worth_then(line: OrderLine, at: dt.datetime) -> int:
    """What `line` added to the base at the PIN's instant `at`. A dish whose own discount changed
    after it (a courtesy taken off, say) had a value the order no longer tells: it counts as
    nothing then, so a removal that grows the bill's percent is held, never missed. Strict on
    purpose: a dish discount added after the PIN holds the order too (#2128)."""
    # TODO: #2128 compare with when the server received each fact, not device clocks alone.
    if line.changed_at.discount is not None and line.changed_at.discount > at:
        return 0
    gross = line_gross(line)
    return gross - discount_amount(gross, line.discount, qty=line.qty)
