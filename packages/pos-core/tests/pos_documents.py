"""Documents for the merge tests: small builders, and a pretend device that edits an order
the way the app must (it adds facts, never rewrites them, and moves the clock of each fact it
changes).

Ids are numbers so a failing case reads easily: a base document uses ids below one billion,
and what device N creates starts at N billion.
"""

import datetime as dt
from collections.abc import Sequence
from decimal import Decimal as D
from typing import Any
from uuid import UUID

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_pos_core import UNCHECKED, PushContext
from tamal_pos_core.replaced import with_superseded

T0 = dt.datetime(2026, 12, 1, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
LOC, OTHER_LOC, SHIFT, TABLE, OTHER_TABLE = (UUID(int=n) for n in (1, 2, 3, 4, 5))
WAITER, CASHIER, MANAGER, STRANGER = (UUID(int=n) for n in (11, 12, 13, 14))
DEVICE0 = UUID(int=20)
"""The device of every builder below (`device=0`)."""
STAFF: dict[UUID, frozenset[Permission]] = {
    WAITER: ROLE_PERMISSIONS[Role.waiter],
    CASHIER: ROLE_PERMISSIONS[Role.cashier],
    MANAGER: ROLE_PERMISSIONS[Role.manager],
}
ITEMS = [UUID(int=100 + n) for n in range(10)]
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)

CTX = PushContext(location_id=LOC, device_id=DEVICE0, proof_keys=UNCHECKED)
"""Knows only the location and the device: no flag that needs the catalog, the staff, the
clock or the PIN proofs."""


def at(seconds: float) -> dt.datetime:
    return T0 + dt.timedelta(seconds=seconds)


def uid(kind: int, n: int, device: int = 0) -> UUID:
    return UUID(int=device * 1_000_000_000 + kind * 1_000_000 + n)


def check(
    n: int, part: tuple[int, int] | None = None, *, device: int = 0, **fields: Any
) -> p.Check:
    equal = p.EqualPart(part=part[0], parts=part[1]) if part else None
    base: dict[str, Any] = {
        "id": uid(1, n, device),
        "seq": n,
        "status": p.CheckStatus.open,
        "totals": ZERO,
        "equal_part": equal,
    }
    return p.Check(**(base | fields))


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
        price=price,
        tax_rate=D("0.16"),
        check_id=uid(1, check_n),
        created_at=at(t),
        created_by=by,
        device_id=UUID(int=20 + device),
        amounts=NONE,
    )


def void(
    t: float = 0,
    *,
    by: UUID = WAITER,
    authorized_by: UUID | None = None,
    was_prepared: bool = False,
) -> p.LineVoid:
    return p.LineVoid(
        at=at(t),
        by=by,
        authorized_by=authorized_by,
        reason_code="wrong_item",
        was_prepared=was_prepared,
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
    t: float = 0,
    *,
    by: UUID = MANAGER,
    authorized_by: UUID | None = None,
    device_id: UUID | None = None,
) -> p.PaymentReversal:
    """`device_id`: the device the server says it was made on (#1485); a push sets it."""
    return p.PaymentReversal(
        at=at(t), by=by, authorized_by=authorized_by, reason_code="wrong_method",
        device_id=device_id,
    )  # fmt: skip


def event(
    n: int,
    kind: str = "opened",
    *,
    t: float = 0,
    device: int = 0,
    by: UUID = WAITER,
    authorized_by: UUID | None = None,
    cycle: int | None = None,
) -> p.OrderEvent:
    """`cycle` (#1090): the cycle a `cancelled` event ends or a `reopened` one starts."""
    return p.OrderEvent(
        id=uid(7, n, device),
        kind=p.OrderEventKind(kind),
        at=at(t),
        by=by,
        authorized_by=authorized_by,
        device_id=UUID(int=20 + device),
        data={} if cycle is None else {"cycle": cycle},
    )


def priced(order: p.Order) -> p.Order:
    """The document as a correct device holds it: no check that the split dropped and nothing
    points at, equal parts numbered by `seq`, lines in order, amounts computed."""
    used = {x.check_id for x in order.lines} | {x.check_id for x in order.payments}
    used |= {c for x in order.lines for c in x.share_check_ids}
    checks = sorted((c for c in order.checks if c.in_split or c.id in used), key=lambda c: c.seq)
    equal = order.split_mode is p.SplitMode.equal
    checks = [
        c.model_copy(
            update={"equal_part": p.EqualPart(part=n, parts=len(checks)) if equal else None}
        )
        for n, c in enumerate(checks, 1)
    ]
    lines = with_superseded(sorted(order.lines, key=lambda x: (x.created_at, x.id)))
    return compute_order(order.model_copy(update={"lines": lines, "checks": checks}))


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
    return priced(p.Order.model_validate(fields | header))


# Which clock of `Order.changed_at` a field belongs to.
_ORDER_CLOCK = {
    "table_id": "table",
    "table_label": "table",
    "guests": "guests",
    "assigned_to": "assigned_to",
    "note": "note",
    "name": "name",
    "channel": "channel",
    "discount": "discount",
    "pickup_at": "pickup",
    "split_mode": "split",
    "checks": "split",
}
_LINE_CLOCK = {
    "check_id": "check",
    "share_check_ids": "check",
    "discount": "discount",
    "held": "hold",  # #1714
    # #1838: the kitchen's words of an unsent line, changed in place
    "note": "note",
    "allergy": "note",
    "seat": "note",
    "modifiers": "note",
}


def _moved(clocks: Any, names: set[str], t: float) -> Any:
    """Move the clocks of the facts a device changes at second `t`: to its own clock, or just
    past the clock the fact already had when its own is behind."""
    update = {}
    for name in names:
        before: dt.datetime | None = getattr(clocks, name)
        tick = dt.timedelta(microseconds=1)
        update[name] = at(t) if before is None else max(at(t), before + tick)
    return clocks.model_copy(update=update)


def edit(document: p.Order, t: float, *, forget_clocks: bool = False, **changes: Any) -> p.Order:
    """A device changes its copy at second `t`. It moves the clock of every fact it changes
    (unless it is a broken client that forgets), and `updated_at`; amounts are recomputed."""
    facts = set() if forget_clocks else {_ORDER_CLOCK[k] for k in changes if k in _ORDER_CLOCK}
    clocks = _moved(document.changed_at, facts, t)
    update = {**changes, "changed_at": clocks, "updated_at": at(t)}
    return priced(document.model_copy(update=update))


def with_line(
    document: p.Order, line_id: UUID, *, t: float | None = None, **changes: Any
) -> list[p.OrderLine]:
    """The lines with one of them changed. With `t`, the clocks of what changed move too."""

    def changed(one: p.OrderLine) -> p.OrderLine:
        facts = {_LINE_CLOCK[k] for k in changes if k in _LINE_CLOCK} if t is not None else set()
        clocks = _moved(one.changed_at, facts, t or 0)
        return one.model_copy(update={**changes, "changed_at": clocks})

    return [changed(x) if x.id == line_id else x for x in document.lines]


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
    rows: list[p.DenominationCount] = []
    left = counted
    for denomination in (100000, 50000, 20000, 10000, 5000, 2000, 1000, 500, 200, 100, 50, 1):
        if left >= denomination:
            rows.append(p.DenominationCount(denomination=denomination, count=left // denomination))
            left %= denomination
    rows = rows or [p.DenominationCount(denomination=100, count=0)]  # a counted, empty drawer
    return p.ShiftClose(
        at=at(t), by=by, counted=rows, counted_cash=counted, expected_cash=counted, difference=0
    )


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


# People with PINs, and the device they type them on ---------------------------------------

VERIFIER_KEY = bytes(range(32))
"""What device 0 got when it was paired, and keeps in its protected store."""
PINS = {WAITER: "1234", CASHIER: "654321", MANAGER: "4321"}
_PIN_KEYS = {
    who: pin.pin_key(digits, who.bytes, pin.MIN_ITERATIONS) for who, digits in PINS.items()
}
PROOF_KEYS = {who: pin.proof_key(VERIFIER_KEY, key) for who, key in _PIN_KEYS.items()}
"""What the server works out for device 0 from each person's PIN and the device's key."""


def pin_session(
    n: int, who: UUID = WAITER, *, t: float = 0, device_id: UUID = DEVICE0
) -> p.PinSession:
    """What a device writes when `who` types their PIN on it at second `t`."""
    session_id = uid(4, n)
    message = pin.session_message(session_id, who, device_id, at(t))
    return p.PinSession(
        id=session_id,
        staff_id=who,
        device_id=device_id,
        started_at=at(t),
        proof=pin.prove(PROOF_KEYS[who], message),
    )


def authorization(
    who: UUID,
    subject: str,
    subject_id: UUID,
    *,
    t: float = 0,
    device_id: UUID = DEVICE0,
    price: int | None = None,
    allowed: p.Discount | None = None,
    movement: p.CashMovement | None = None,
    v1: bool = False,
    event_kind: str | None = None,
    order_id: UUID | None = None,
    cycle: int = 0,
) -> str:
    """The proof that `who` typed their PIN to allow this one thing at second `t`; a
    `line_price` proof also signs the `price` (#791), a `tip` proof the tip (`price`, #858), a
    discount proof the kind and value of `allowed` (#847), a `cash_movement` one the kind and
    amount of `movement` (#1030); `v1` makes the old cash movement proof that signs neither."""
    if subject in ("line_discount", "order_discount"):
        assert allowed is not None
        message = pin.discount_authorization_message(
            who,
            device_id,
            subject,
            subject_id,
            at(t),
            allowed.kind.value,
            percent=allowed.percent,
            amount=allowed.amount,
            qty=allowed.qty,
            reason_code=allowed.reason_code,
            note=allowed.note,
        )
    elif subject == "event" and not v1:
        assert event_kind is not None and order_id is not None
        message = pin.event_authorization_message(
            who, device_id, subject_id, at(t), event_kind, order_id, cycle
        )
    elif subject == "event":
        # The old proof (`v1`), signing neither the kind nor the order.
        message = "\n".join(
            [
                "tamal/pin-authorization/v1",
                str(who),
                str(device_id),
                subject,
                str(subject_id),
                str(pin.instant_ms(at(t))),
            ]
        ).encode("ascii")
    elif subject == "cash_movement" and not v1:
        assert movement is not None
        message = pin.cash_movement_authorization_message(
            who,
            device_id,
            subject_id,
            at(t),
            movement.kind.value,
            movement.amount,
            shift_id=movement.shift_id,
            created_by=movement.created_by,
            reason_code=movement.reason_code,
            corrects_id=movement.corrects_id,
            expense_category_id=movement.expense_category_id,
            note=movement.note,
        )
    elif subject == "cash_movement":
        message = "\n".join(
            [
                "tamal/pin-authorization/v1",
                str(who),
                str(device_id),
                subject,
                str(subject_id),
                str(pin.instant_ms(at(t))),
            ]
        ).encode("ascii")
    elif subject == "tip":
        assert price is not None
        message = pin.tip_authorization_message(who, device_id, subject_id, at(t), price)
    elif subject == "line_price":
        assert price is not None
        message = pin.price_authorization_message(who, device_id, subject_id, at(t), price)
    else:
        message = pin.authorization_message(who, device_id, subject, subject_id, at(t))
    return pin.prove(PROOF_KEYS[who], message)


def refund_authorization(
    who: UUID, refund: p.OrderEvent, order_id: UUID, *, device_id: UUID = DEVICE0, **signed: Any
) -> str:
    """#1689: the proof `who`'s PIN makes for the dish refund `refund` (its `data` and
    `reason_code`), at its `at`, on `order_id`; `signed` swaps what the proof signs (`amount`,
    `items`, `cycle`, ...) for another value, as a proof made for another refund."""
    data = p.DishRefundData.model_validate(refund.data)
    parts: dict[str, Any] = {
        "order_id": order_id,
        "cycle": data.cycle,
        "payment_id": data.payment_id,
        "shift_id": data.shift_id,
        "items": [(item.line_id, item.qty) for item in data.items],
        "amount": data.amount,
        "tip": data.tip,
        "reason_code": refund.reason_code,
        "whole_bill_id": data.whole_bill_id,
    } | signed
    message = pin.dish_refund_authorization_message(who, device_id, refund.id, refund.at, **parts)
    return pin.prove(PROOF_KEYS[who], message)


# A pretend device ----------------------------------------------------------------------------

Op = tuple[str, int, int]
"""What to do, and two numbers that pick what to do it to."""

OPS = (
    "line",
    "line",
    "replace",
    "replace",
    "send",
    "void",
    "line_discount",
    "order_discount",
    "hold",
    "words",
    "move",
    "move",
    "pay",
    "pay",
    "reverse",
    "event",
    "table",
    "guests",
    "waiter",
    "note",
    "channel",
    "split",
    "split",
    "close",
    "cancel",
    "reopen",
    "merge",
)
_QTYS = ("1", "2", "3", "0.5", "0.333", "1.275")
_RATES = ("0.16", "0.16", "0.08", "0")
_METHODS = ("cash", "card", "transfer")
_CHANNELS = (p.OrderChannel.dine_in, p.OrderChannel.takeout, p.OrderChannel.counter)


def _some_discount(a: int, b: int, t: float) -> p.Discount | None:
    if a % 4 == 0:
        return None
    if a % 4 == 1:
        return discount(str(1 + b % 100), t=t)
    kind = p.DiscountKind.amount if a % 4 == 2 else p.DiscountKind.courtesy
    amount = 1 + b * 7 % 3000 if a % 4 == 2 else None
    return p.Discount(kind=kind, amount=amount, reason_code="promo", at=at(t), by=MANAGER)


def _resplit(doc: p.Order, device: int, a: int, n: int, t: float) -> dict[str, Any]:
    checks = sorted(doc.checks, key=lambda c: c.seq)
    if a % 3 == 0:  # one more check, split by item
        more = check(1, device=device, id=uid(1, 1000 + n, device), seq=checks[-1].seq + 1)
        return {"checks": [*checks, more], "split_mode": p.SplitMode.by_item}
    if a % 3 == 1 and len(checks) > 1:  # equal parts over every check it has
        checks = [c.model_copy(update={"in_split": True}) for c in checks]
        return {"checks": checks, "split_mode": p.SplitMode.equal}
    # Back to as few checks as it can: a device never drops a check it knows was paid.
    paid = {x.check_id for x in doc.payments}
    kept = [c for i, c in enumerate(checks) if i == 0 or c.id in paid]
    kept = [c.model_copy(update={"in_split": True}) for c in kept]
    kept_ids = {c.id for c in kept}
    lines = doc.lines
    for one in doc.lines:
        if one.check_id not in kept_ids:
            moved = doc.model_copy(update={"lines": lines})
            lines = with_line(moved, one.id, t=t, check_id=kept[0].id)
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


def act(document: p.Order, device: int, ops: Sequence[Op], *, start: float) -> p.Order:
    """What device `device` holds after doing `ops` to its copy, one every two seconds from
    `start`. It does anything the app allows, with no regard for what other devices do."""
    doc = document
    for n, (name, a, b) in enumerate(ops, int(start) + 1):  # also numbers what it creates
        t = start + 2 * (n - int(start))
        changes: dict[str, Any] = {}
        some_line = doc.lines[a % len(doc.lines)] if doc.lines else None
        some_check = doc.checks[b % len(doc.checks)].id
        if name == "line":
            new = line(n, 100 + a * 37 % 20000, _QTYS[b % 6], t=t, device=device, item=a % 10)
            new = new.model_copy(update={"check_id": some_check, "tax_rate": D(_RATES[a % 4])})
            changes = {"lines": [*doc.lines, new]}
        elif name == "replace" and some_line is not None:
            # Another quantity for a line nobody sent or voided: a new line that names it.
            if some_line.sent_at is None and some_line.void is None:
                new = line(n, some_line.price, _QTYS[b % 6], t=t, device=device)
                new = new.model_copy(
                    update={
                        "check_id": some_line.check_id,
                        "tax_rate": some_line.tax_rate,
                        "menu_item_id": some_line.menu_item_id,
                        "replaces_line_id": some_line.id,
                    }
                )
                changes = {"lines": [*doc.lines, new]}
        elif name == "send" and some_line is not None and some_line.sent_at is None:
            changes = {"lines": with_line(doc, some_line.id, sent_at=at(t))}
        elif name == "void" and some_line is not None and some_line.void is None:
            fact = void(t, by=MANAGER, was_prepared=b % 2 == 0)
            changes = {"lines": with_line(doc, some_line.id, void=fact)}
        elif name == "line_discount" and some_line is not None:
            changes = {"lines": with_line(doc, some_line.id, t=t, discount=_some_discount(b, a, t))}
        elif name == "order_discount":
            changes = {"discount": _some_discount(a, b, t)}
        elif name == "hold" and some_line is not None and some_line.sent_at is None:
            # #1714: hold a dish nobody sent, or let it go ("En espera").
            changes = {"lines": with_line(doc, some_line.id, t=t, held=b % 2 == 0)}
        elif name == "words" and some_line is not None and some_line.sent_at is None:
            # #1838: the note, the seat and a free option of a dish nobody sent, in place.
            free = p.LineModifier(
                group_id=uid(5, 0), option_id=uid(5, 1 + b % 3), name="Sin cebolla", price_delta=0
            )
            changes = {
                "lines": with_line(
                    doc,
                    some_line.id,
                    t=t,
                    note=("Con vela", None, "Sin sal")[a % 3],
                    seat=(None, 1, 2)[b % 3],
                    modifiers=[m for m in some_line.modifiers if m.price_delta != 0]
                    + ([free] if a % 2 == 0 else []),
                )
            }
        elif name == "move" and some_line is not None:
            changes = {"lines": with_line(doc, some_line.id, t=t, check_id=some_check)}
        elif name == "pay":
            pay = payment(n, 1 + a * 91 % 5000, t=t, device=device, method=_METHODS[b % 3])
            changes = {"payments": [*doc.payments, pay.model_copy(update={"check_id": some_check})]}
        elif name == "reverse":
            live = [x for x in doc.payments if x.reversal is None]
            if live:
                changes = {
                    "payments": with_payment(doc, live[a % len(live)].id, reversal=reversal(t))
                }
        elif name == "event":
            changes = {"events": [*doc.events, event(n, "precheck_printed", t=t, device=device)]}
        elif name == "table":
            changes = {
                "table_id": (None, TABLE, OTHER_TABLE)[a % 3],
                "table_label": (None, "4", "5")[a % 3],
            }
        elif name == "guests":
            changes = {"guests": 1 + b % 6}
        elif name == "waiter":
            changes = {"assigned_to": (WAITER, CASHIER)[b % 2]}
        elif name == "note":
            changes = {"note": ("Sin prisa", None, "Cumpleaños")[a % 3]}
        elif name == "channel":
            changes = {"channel": _CHANNELS[a % 3]}
        elif name == "split":
            changes = _resplit(doc, device, a, n, t)
        elif name == "close" and doc.status is p.OrderStatus.open:
            changes = _settle_and_close(doc, device, t, n)
        elif name == "cancel" and doc.status is p.OrderStatus.open:
            cancelled = event(n, "cancelled", t=t, device=device, by=MANAGER)
            changes = {
                "status": p.OrderStatus.cancelled,
                "cancelled_at": at(t),
                "events": [*doc.events, cancelled],
            }
        elif name == "merge" and doc.merged_into_order_id is None:
            # A table merge as the app makes it (#612, section 5.3 rule 17): every live line
            # voided, not prepared, at the instant of the `merged_out` event. Another device's
            # prepared void at that same instant is a merge's void too.
            gone = void(t, by=WAITER)
            lines = [
                x.model_copy(update={"void": gone}) if x.void is None else x for x in doc.lines
            ]
            out = event(n, "merged_out", t=t, device=device)
            changes = {
                "lines": lines,
                "merged_into_order_id": uid(9, 500 + a % 2),
                "events": [*doc.events, out],
            }
        elif name == "reopen" and doc.status is not p.OrderStatus.open:
            reopened = event(n, "reopened", t=t, device=device, by=MANAGER)
            changes = {
                "status": p.OrderStatus.open,
                "reopen_count": doc.reopen_count + 1,
                "events": [*doc.events, reopened],
            }
        if changes:
            doc = edit(doc, t, **changes)
    return doc
