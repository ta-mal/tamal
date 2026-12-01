"""Documents for the merge tests: small builders, and a pretend device that edits an order
the way the app would (it adds facts, never removes them, and stamps `updated_at`).

Ids are numbers so a failing case reads easily: a base document uses ids below one billion,
and what device N creates starts at N billion.
"""

import datetime as dt
from collections.abc import Sequence
from decimal import Decimal as D
from typing import Any
from uuid import UUID

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_pos_core import PushContext

T0 = dt.datetime(2026, 12, 1, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
LOC, OTHER_LOC, SHIFT, TABLE, OTHER_TABLE = (UUID(int=n) for n in (1, 2, 3, 4, 5))
WAITER, CASHIER, MANAGER, STRANGER = (UUID(int=n) for n in (11, 12, 13, 14))
STAFF: dict[UUID, frozenset[Permission]] = {
    WAITER: ROLE_PERMISSIONS[Role.waiter],
    CASHIER: ROLE_PERMISSIONS[Role.cashier],
    MANAGER: ROLE_PERMISSIONS[Role.manager],
}
ITEMS = [UUID(int=100 + n) for n in range(10)]
ZERO = p.Totals(subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)

CTX = PushContext(location_id=LOC)
"""Knows only the location: no flag that needs the catalog, the staff or the clock."""


def at(seconds: float) -> dt.datetime:
    return T0 + dt.timedelta(seconds=seconds)


def uid(kind: int, n: int, device: int = 0) -> UUID:
    return UUID(int=device * 1_000_000_000 + kind * 1_000_000 + n)


def check(n: int, part: tuple[int, int] | None = None, *, device: int = 0) -> p.Check:
    equal = p.EqualPart(part=part[0], parts=part[1]) if part else None
    return p.Check(
        id=uid(1, n, device), seq=n, status=p.CheckStatus.open, totals=ZERO, equal_part=equal
    )


def line(
    n: int,
    price: int = 1000,
    qty: str = "1",
    *,
    check_n: int = 1,
    t: float = 0,
    device: int = 0,
    item: int = 0,
    by: UUID = WAITER,
) -> p.OrderLine:
    return p.OrderLine(
        id=uid(2, n, device),
        menu_item_id=ITEMS[item],
        name=f"Item {item}",
        qty=D(qty),
        unit_price=price,
        tax_rate=D("0.16"),
        check_id=uid(1, check_n),
        created_at=at(t),
        created_by=by,
        device_id=UUID(int=20 + device),
        amounts=NONE,
    )


def void(t: float = 0, *, by: UUID = WAITER, authorized_by: UUID | None = None) -> p.LineVoid:
    return p.LineVoid(
        at=at(t), by=by, authorized_by=authorized_by, reason_code="wrong_item", was_prepared=False
    )


def discount(
    percent: str = "10", *, t: float = 0, by: UUID = MANAGER, authorized_by: UUID | None = None
) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.percent,
        percent=D(percent),
        reason_code="promo",
        at=at(t),
        by=by,
        authorized_by=authorized_by,
    )


def payment(
    n: int,
    amount: int,
    *,
    check_n: int = 1,
    t: float = 0,
    device: int = 0,
    method: str = "card",
    tip: int = 0,
    shift_id: UUID = SHIFT,
) -> p.Payment:
    return p.Payment(
        id=uid(6, n, device),
        check_id=uid(1, check_n),
        shift_id=shift_id,
        method=p.PaymentMethod(method),
        amount=amount,
        tip=tip,
        created_at=at(t),
        created_by=CASHIER,
        device_id=UUID(int=20 + device),
    )


def reversal(
    t: float = 0, *, by: UUID = MANAGER, authorized_by: UUID | None = None
) -> p.PaymentReversal:
    return p.PaymentReversal(
        at=at(t), by=by, authorized_by=authorized_by, reason_code="wrong_method"
    )


def event(
    n: int,
    kind: str = "opened",
    *,
    t: float = 0,
    device: int = 0,
    by: UUID = WAITER,
    authorized_by: UUID | None = None,
) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(7, n, device),
        kind=p.OrderEventKind(kind),
        at=at(t),
        by=by,
        authorized_by=authorized_by,
        device_id=UUID(int=20 + device),
    )


def priced(order: p.Order) -> p.Order:
    """The document as a correct device holds it: lines in order, amounts computed."""
    lines = sorted(order.lines, key=lambda x: (x.created_at, x.id))
    return compute_order(order.model_copy(update={"lines": lines}))


def order(
    lines: Sequence[p.OrderLine] = (),
    *,
    checks: Sequence[p.Check] | None = None,
    payments: Sequence[p.Payment] = (),
    events: Sequence[p.OrderEvent] = (),
    t: float = 0,
    **header: Any,
) -> p.Order:
    fields: dict[str, Any] = {
        "id": uid(9, 1),
        "location_id": LOC,
        "business_date": T0.date(),
        "folio": "A-0001",
        "channel": p.OrderChannel.dine_in,
        "status": p.OrderStatus.open,
        "opened_at": T0,
        "opened_by": WAITER,
        "assigned_to": WAITER,
        "device_id": UUID(int=20),
        "updated_at": at(t),
        "checks": list(checks) if checks else [check(1)],
        "lines": list(lines),
        "payments": list(payments),
        "events": list(events),
        "totals": ZERO,
    }
    return priced(p.Order(**(fields | header)))


def edit(document: p.Order, t: float, **changes: Any) -> p.Order:
    """A device changes its copy at second `t`: `updated_at` moves and amounts are recomputed."""
    return priced(document.model_copy(update={**changes, "updated_at": at(t)}))


def with_line(document: p.Order, line_id: UUID, **changes: Any) -> list[p.OrderLine]:
    return [x.model_copy(update=changes) if x.id == line_id else x for x in document.lines]


def with_payment(document: p.Order, payment_id: UUID, **changes: Any) -> list[p.Payment]:
    return [x.model_copy(update=changes) if x.id == payment_id else x for x in document.payments]


def shift(n: int = 1, *, t: float = 0, close: p.ShiftClose | None = None, **fields: Any) -> p.Shift:
    base: dict[str, Any] = {
        "id": uid(8, n),
        "location_id": LOC,
        "device_id": UUID(int=20),
        "business_date": T0.date(),
        "opened_at": T0,
        "opened_by": CASHIER,
        "opening_float": 150000,
        "status": p.ShiftStatus.open if close is None else p.ShiftStatus.closed,
        "close": close,
        "updated_at": at(t),
    }
    return p.Shift(**(base | fields))


def shift_close(t: float = 0, counted: int = 150000, *, by: UUID = CASHIER) -> p.ShiftClose:
    return p.ShiftClose(at=at(t), by=by, counted_cash=counted, expected_cash=counted, difference=0)


def cash(
    n: int, amount: int = 5000, *, shift_id: UUID | None = None, t: float = 0, **fields: Any
) -> p.CashMovement:
    base: dict[str, Any] = {
        "id": uid(5, n),
        "shift_id": shift_id or uid(8, 1),
        "kind": p.CashMovementKind.cash_out,
        "amount": amount,
        "reason_code": "supplies",
        "created_at": at(t),
        "created_by": CASHIER,
        "device_id": UUID(int=20),
    }
    return p.CashMovement(**(base | fields))


# A pretend device ----------------------------------------------------------------------------

Op = tuple[str, int, int]
"""What to do, and two numbers that pick what to do it to."""

OPS = (
    "line",
    "line",
    "send",
    "void",
    "line_discount",
    "order_discount",
    "move",
    "pay",
    "reverse",
    "event",
    "header",
    "split",
    "split",
    "pay",
    "close",
    "cancel",
    "reopen",
)
_QTYS = ("1", "2", "3", "0.5", "0.333", "1.275")
_RATES = ("0.16", "0.16", "0.08", "0")
_METHODS = ("cash", "card", "transfer")


def _owns(device: int, fact_id: UUID) -> bool:
    """Splits the facts between two devices, so each one can be told to leave the other's
    set-once fields alone: its own facts, and half of the base document's."""
    creator, n = divmod(fact_id.int, 1_000_000_000)
    return creator == device if creator else n % 2 == device % 2


def _some_discount(a: int, b: int, t: float) -> p.Discount | None:
    if a % 4 == 0:
        return None
    if a % 4 == 1:
        return discount(str(1 + b % 100), t=t)
    kind = p.DiscountKind.amount if a % 4 == 2 else p.DiscountKind.courtesy
    amount = 1 + b * 7 % 3000 if a % 4 == 2 else None
    return p.Discount(kind=kind, amount=amount, reason_code="promo", at=at(t), by=MANAGER)


def _resplit(doc: p.Order, device: int, a: int, n: int) -> dict[str, Any]:
    checks = sorted(doc.checks, key=lambda c: c.seq)
    if a % 3 == 0:  # one more check, split by item
        more = p.Check(
            id=uid(1, 1000 + n, device),
            seq=max(c.seq for c in checks) + 1,
            status=p.CheckStatus.open,
            totals=ZERO,
        )
        checks = [c.model_copy(update={"equal_part": None}) for c in [*checks, more]]
        return {"checks": checks, "split_mode": p.SplitMode.by_item}
    if a % 3 == 1 and len(checks) > 1:  # equal parts over the checks it has
        parts = len(checks)
        checks = [
            c.model_copy(update={"equal_part": p.EqualPart(part=i, parts=parts)})
            for i, c in enumerate(checks, 1)
        ]
        return {"checks": checks, "split_mode": p.SplitMode.equal}
    # Back to as few checks as it can: a device never removes a check it knows was paid.
    paid = {x.check_id for x in doc.payments}
    kept = [c for i, c in enumerate(checks) if i == 0 or c.id in paid]
    kept = [c.model_copy(update={"equal_part": None}) for c in kept]
    kept_ids = {c.id for c in kept}
    lines = [
        x if x.check_id in kept_ids else x.model_copy(update={"check_id": kept[0].id})
        for x in doc.lines
    ]
    mode = p.SplitMode.none if len(kept) == 1 else p.SplitMode.by_item
    return {"checks": kept, "lines": lines, "split_mode": mode}


def _settle_and_close(doc: p.Order, device: int, t: float, n: int) -> dict[str, Any]:
    """Pay what each check owes, then close: a device only closes an order that is paid."""
    payments = list(doc.payments)
    for i, one in enumerate(doc.checks):
        if one.totals.due > 0:
            pay = payment(1000 + n * 100 + i, one.totals.due, t=t, device=device)
            payments.append(pay.model_copy(update={"check_id": one.id}))
    paid = priced(doc.model_copy(update={"payments": payments}))
    if paid.totals.due != 0:
        return {}
    closed = event(n, "closed", t=t, device=device, by=CASHIER)
    return {
        "payments": payments,
        "status": p.OrderStatus.closed,
        "closed_at": at(t),
        "events": [*doc.events, closed],
    }


def act(
    document: p.Order,
    device: int,
    ops: Sequence[Op],
    *,
    start: float,
    polite: bool = False,
) -> p.Order:
    """What device `device` holds after doing `ops` to its copy, one every two seconds from
    `start`. A polite device leaves the other device's set-once fields alone, and only device
    1 closes, cancels or reopens: that removes the conflicts the contract settles by arrival."""
    doc = document
    for n, (name, a, b) in enumerate(ops, int(start) + 1):  # also numbers what it creates
        t = start + 2 * (n - int(start))
        mine = [x for x in doc.lines if not polite or _owns(device, x.id)]
        changes: dict[str, Any] = {}
        if name == "line":
            new = line(n, 100 + a * 37 % 20000, _QTYS[b % 6], t=t, device=device, item=a % 10)
            to = doc.checks[b % len(doc.checks)].id
            new = new.model_copy(update={"check_id": to, "tax_rate": D(_RATES[a % 4])})
            changes = {"lines": [*doc.lines, new]}
        elif name == "send" and mine:
            target = mine[a % len(mine)]
            if target.sent_at is None:
                changes = {"lines": with_line(doc, target.id, sent_at=at(t))}
        elif name == "void" and mine:
            target = mine[a % len(mine)]
            if target.void is None:
                changes = {"lines": with_line(doc, target.id, void=void(t, by=MANAGER))}
        elif name == "line_discount" and doc.lines:
            target = doc.lines[a % len(doc.lines)]
            changes = {"lines": with_line(doc, target.id, discount=_some_discount(b, a, t))}
        elif name == "order_discount":
            changes = {"discount": _some_discount(a, b, t)}
        elif name == "move" and doc.lines:
            target = doc.lines[a % len(doc.lines)]
            to = doc.checks[b % len(doc.checks)].id
            changes = {"lines": with_line(doc, target.id, check_id=to)}
        elif name == "pay":
            pay = payment(n, 1 + a * 91 % 5000, t=t, device=device, method=_METHODS[b % 3])
            to = doc.checks[b % len(doc.checks)].id
            changes = {"payments": [*doc.payments, pay.model_copy(update={"check_id": to})]}
        elif name == "reverse":
            live = [
                x
                for x in doc.payments
                if x.reversal is None and (not polite or _owns(device, x.id))
            ]
            if live:
                changes = {
                    "payments": with_payment(doc, live[a % len(live)].id, reversal=reversal(t))
                }
        elif name == "event":
            changes = {"events": [*doc.events, event(n, "precheck_printed", t=t, device=device)]}
        elif name == "header":
            changes = {
                "table_id": (None, TABLE, OTHER_TABLE)[a % 3],
                "table_label": (None, "4", "5")[a % 3],
                "guests": 1 + b % 6,
                "assigned_to": (WAITER, CASHIER)[b % 2],
                "note": ("Sin prisa", None)[a % 2],
            }
        elif name == "split":
            changes = _resplit(doc, device, a, n)
        elif polite and device != 1:
            pass  # the three below change the status
        elif name == "close" and doc.status is p.OrderStatus.open:
            changes = _settle_and_close(doc, device, t, n)
        elif name == "cancel" and doc.status is p.OrderStatus.open:
            cancelled = event(n, "cancelled", t=t, device=device, by=MANAGER)
            changes = {
                "status": p.OrderStatus.cancelled,
                "cancelled_at": at(t),
                "events": [*doc.events, cancelled],
            }
        elif name == "reopen" and doc.status is not p.OrderStatus.open:
            reopened = event(n, "reopened", t=t, device=device, by=MANAGER)
            changes = {
                "status": p.OrderStatus.open,
                "reopen_count": doc.reopen_count + 1,
                "closed_at": None,
                "cancelled_at": None,
                "events": [*doc.events, reopened],
            }
        if changes:
            doc = edit(doc, t, **changes)
    return doc
