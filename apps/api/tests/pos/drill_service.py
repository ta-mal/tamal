"""TM-177: the offline drill's service, written the way two devices write it (docs/tamal/
offline-drill.md has the script and the hand count).

One location, two paired devices: the register (`a`) and a second register (`b`). Four people:
Ana (cashier, on a), Beto (waiter, on a), Caro (cashier, on b) and Dani (manager, on both). Times
are minutes after 14:00 on 2026-12-03 (`push_rig.T0`).

- Minute -60, online: Beto opens four tables on a (S1 to S4) and a pushes them; both devices
  take a snapshot, so both hold S1 to S4.
- Minute -50: the network goes down (`OFF`). Each device opens its own drawer, sells 13 orders of
  its own (cash, card with tip, a kitchen void, a split check, a cancelled order) and works on
  the four shared tables without seeing what the other does. b pays a supplier 50.00 from its
  drawer and closes its shift.
- Minute 240: the network comes back (`BACK`). Each device's outbox holds three pushes, the
  service up to minute 100, 200 and 239; the test decides in which order they arrive.
- Then a, online again, takes the payments of the four shared tables and closes its shift.
"""

import datetime as dt
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID, uuid4

from push_rig import T0, ZERO, Rig, at
from route_rig import give_token, seal_pins, session
from sales_rig import edited

from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest, as_json

Doc = p.Order | p.Shift | p.CashMovement

OFF, BACK = -50, 240
TACO, PLATE = 5800, 11600
"""Prices with IVA: 50.00 + 8.00 and 100.00 + 16.00, so every amount and its tax are exact."""
CASH, CARD = p.PaymentMethod.cash, p.PaymentMethod.card
FLOAT_A, FLOAT_B = 100000, 50000
SUPPLIER = 5000
COUNTED_B = 161500
"""b counts 1,615.00: 5.00 short of the 1,620.00 it expects."""

KINDS = (
    "cash", "card", "cash", "kitchen_void", "cash", "split", "cash", "card", "cash", "cancelled",
    "cash", "cash", "cash",
)  # fmt: skip
"""Each device's own orders, one every 15 minutes from minute 5, each settled 10 minutes later:
8 of one plate paid cash; 2 of two tacos paid by card with a 10.00 tip; a plate and a taco the
kitchen got, the taco voided by Dani, paid cash; a plate and two tacos split by item, the plate's
check paid cash with a 10.00 tip and the tacos' by card; a taco taken back before it was sent and
the order cancelled."""


@dataclass(frozen=True)
class Push:
    name: str
    device: UUID
    sessions: tuple[p.PinSession, ...]
    shifts: tuple[p.Shift, ...] = ()
    orders: tuple[p.Order, ...] = ()
    cash: tuple[p.CashMovement, ...] = ()

    def request(self, location: UUID, sent: dt.datetime) -> PushRequest:
        return PushRequest(
            device_id=self.device,
            location_id=location,
            sent_at=sent,
            pin_sessions=as_json(self.sessions),
            shifts=as_json(self.shifts),
            orders=as_json(self.orders),
            cash_movements=as_json(self.cash),
        )


@dataclass
class Tablet:
    """A paired device: its token, the PIN sessions typed on it, and every version of every
    document it wrote, with the minute it wrote it."""

    id: UUID
    token: str
    sessions: list[p.PinSession] = field(default_factory=list)
    history: list[tuple[float, Doc]] = field(default_factory=list)

    def did(self, minute: float, *docs: Doc) -> None:
        self.history += [(minute, doc) for doc in docs]

    def outbox(self, name: str, since: float, until: float) -> Push:
        """A push of what changed in (since, until]: each document as it was at `until`. Every
        push carries the device's PIN sessions, so none depends on another one arriving."""
        latest: dict[UUID, Doc] = {}
        for minute, doc in sorted(self.history, key=lambda h: h[0]):
            if since < minute <= until:
                latest[doc.id] = doc
        docs = list(latest.values())
        return Push(
            name, self.id, tuple(self.sessions),
            shifts=tuple(d for d in docs if isinstance(d, p.Shift)),
            orders=tuple(d for d in docs if isinstance(d, p.Order)),
            cash=tuple(d for d in docs if isinstance(d, p.CashMovement)),
        )  # fmt: skip


@dataclass
class Service:
    rig: Rig
    a: Tablet
    b: Tablet
    ana: UUID
    beto: UUID
    caro: UUID
    dani: UUID
    shift_a: p.Shift
    shift_b: p.Shift
    shared: list[p.Order]
    """S1 to S4 as a pushed them before the network went down."""
    pushes: dict[str, Push] = field(default_factory=dict)
    """The offline outboxes: A1, A2, A3 and B1, B2, B3."""
    own: list[UUID] = field(default_factory=list)

    def tablet(self, device: UUID) -> Tablet:
        return self.a if device == self.a.id else self.b


def payment(
    check: UUID, shift: p.Shift, method: p.PaymentMethod, amount: int, by: UUID, minute: float,
    tip: int = 0,
) -> p.Payment:  # fmt: skip
    return p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=method, amount=amount, tip=tip,
        reference="4242" if method is CARD else None, created_at=at(minute), created_by=by,
        device_id=shift.device_id,
    )  # fmt: skip


def closed(order: p.Order, minute: float, *payments: p.Payment) -> p.Order:
    return edited(
        order,
        payments=[*order.payments, *payments],
        status=p.OrderStatus.closed,
        closed_at=at(minute),
        updated_at=at(minute),
    )


def a_check(check: UUID, seq: int) -> p.Check:
    return p.Check(id=check, seq=seq, status=p.CheckStatus.open, totals=ZERO)


def opened(rig: Rig, device: UUID, by: UUID, minute: float, *prices: int, **header: Any) -> p.Order:
    check = uuid4()
    lines = [rig.line(device, check, by, price=price, t=minute) for price in prices]
    return rig.order(device, by, lines, check=check, t=minute, opened_at=at(minute), **header)


def shift_of(rig: Rig, device: UUID, cashier: UUID, opening_float: int) -> p.Shift:
    return p.Shift(
        id=uuid4(), location_id=rig.here, device_id=device, business_date=T0.date(),
        opened_at=at(-45), opened_by=cashier, opening_float=opening_float,
        status=p.ShiftStatus.open, updated_at=at(-45),
    )  # fmt: skip


def closed_shift(shift: p.Shift, minute: float, counted: int, expected: int) -> p.Shift:
    close = p.ShiftClose(
        at=at(minute), by=shift.opened_by, counted_cash=counted, expected_cash=expected,
        difference=counted - expected,
    )  # fmt: skip
    return shift.model_copy(
        update={"status": p.ShiftStatus.closed, "close": close, "updated_at": at(minute)}
    )


def own_service(svc: Service, tab: Tablet, opener: UUID, payer: UUID, shift: p.Shift) -> None:
    """The 13 orders of `KINDS` on `tab`, opened by `opener`, paid by `payer` into `shift`."""
    rig = svc.rig
    for k, kind in enumerate(KINDS):
        t = 5 + 15 * k
        if kind == "split":
            one, two = uuid4(), uuid4()
            lines = [rig.line(tab.id, one, opener, price=PLATE, t=t)] + [
                rig.line(tab.id, two, opener, price=TACO, t=t) for _ in range(2)
            ]
            order = rig.order(
                tab.id, opener, lines, t=t, opened_at=at(t), split_mode=p.SplitMode.by_item,
                checks=[a_check(one, 1), a_check(two, 2)],
            )  # fmt: skip
            final = closed(
                order, t + 10,
                payment(one, shift, CASH, PLATE, payer, t + 8, tip=1000),
                payment(two, shift, CARD, 2 * TACO, payer, t + 9),
            )  # fmt: skip
        elif kind == "kitchen_void":
            order = opened(rig, tab.id, opener, t, PLATE, TACO)
            void = p.LineVoid(
                at=at(t + 5), by=svc.dani, reason_code="cliente_cambio", was_prepared=True
            )
            kitchen = [  # both lines sent; the taco voided
                x.model_copy(
                    update={"sent_at": at(t + 1), "void": void if x.price == TACO else None}
                )
                for x in order.lines
            ]
            sent = edited(order, lines=kitchen)
            final = closed(
                sent, t + 10, payment(order.checks[0].id, shift, CASH, PLATE, payer, t + 9)
            )
        elif kind == "cancelled":
            order = opened(rig, tab.id, opener, t, TACO)
            back = p.LineVoid(
                at=at(t + 3), by=opener, reason_code="cliente_se_fue", was_prepared=False
            )
            event = p.OrderEvent(
                id=uuid4(), kind=p.OrderEventKind.cancelled, at=at(t + 4), by=opener,
                device_id=tab.id,
            )  # fmt: skip
            final = edited(
                order, lines=[order.lines[0].model_copy(update={"void": back})],
                status=p.OrderStatus.cancelled, cancelled_at=at(t + 4), events=[event],
                updated_at=at(t + 4),
            )  # fmt: skip
        else:
            card = kind == "card"
            order = opened(rig, tab.id, opener, t, *((TACO, TACO) if card else (PLATE,)))
            pay = payment(
                order.checks[0].id, shift, CARD if card else CASH, PLATE, payer, t + 9,
                tip=1000 if card else 0,
            )  # fmt: skip
            final = closed(order, t + 10, pay)
        tab.did(t, order)
        tab.did(t + 10, final)
        svc.own.append(order.id)


def added(order: p.Order, line: p.OrderLine, minute: float, **update: Any) -> p.Order:
    return edited(order, lines=[*order.lines, line], updated_at=at(minute), **update)


def handed(order: p.Order, device: UUID, minute: float, by: UUID, to: UUID) -> p.OrderEvent:
    """#1602: the `waiter_changed` the app writes when the table goes from its holder to `to`."""
    return p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.waiter_changed, at=at(minute), by=by, device_id=device,
        data={"from": str(order.assigned_to), "to": str(to)},
    )  # fmt: skip


def clocks(order: p.Order, minute: float, *facts: str) -> p.OrderChangedAt:
    return order.changed_at.model_copy(update=dict.fromkeys(facts, at(minute)))


def shared_work(svc: Service, seen_a: dict[UUID, p.Order], seen_b: dict[UUID, p.Order]) -> None:
    """What each device does offline to S1 to S4, from its own copy (`seen_*`, the snapshot)."""
    rig, a, b, beto, caro = svc.rig, svc.a, svc.b, svc.beto, svc.caro
    s1, s2, s3, s4 = (o.id for o in svc.shared)

    # S1: a adds a plate and moves the table, then sets 4 guests, then 5; b writes a note and
    # takes the taco back before it was sent. Total: the plate. S1 is in all of a's pushes, so
    # each one that arrives after a later one is an old copy.
    o = seen_a[s1]
    plate = rig.line(a.id, o.checks[0].id, beto, price=PLATE, t=30)
    s1_a = added(o, plate, 30, table_label="Terraza 2", changed_at=clocks(o, 30, "table"))
    a.did(30, s1_a)
    for minute, guests in ((150, 4), (210, 5)):
        s1_a = edited(
            s1_a, guests=guests, changed_at=clocks(s1_a, minute, "guests"), updated_at=at(minute)
        )
        a.did(minute, s1_a)
    o = seen_b[s1]
    back = p.LineVoid(at=at(36), by=caro, reason_code="error_captura", was_prepared=False)
    b.did(36, edited(
        o, note="sin cebolla", lines=[o.lines[0].model_copy(update={"void": back})],
        changed_at=clocks(o, 35, "note"), updated_at=at(36),
    ))  # fmt: skip

    # S2: both give the table to someone else (b later: Caro keeps it) and each adds a taco;
    # later b writes a note, then changes it. Total: a plate and two tacos. S2 is in all of b's
    # pushes.
    # #1602: each with its hand-over, as the app writes it (a's by the holder, b's by Caro
    # taking it): the earlier counts for the tips, so S2 is flagged `hand_over_unverified`
    o = seen_a[s2]
    taco = rig.line(a.id, o.checks[0].id, beto, price=TACO, t=41)
    give = handed(o, a.id, 40, o.assigned_to, svc.ana)
    a.did(41, added(o, taco, 41, assigned_to=svc.ana, changed_at=clocks(o, 40, "assigned_to"),
                    events=[*o.events, give]))  # fmt: skip
    o = seen_b[s2]
    taco = rig.line(b.id, o.checks[0].id, caro, price=TACO, t=46)
    take = handed(o, b.id, 45, caro, caro)
    s2_b = added(o, taco, 46, assigned_to=caro, changed_at=clocks(o, 45, "assigned_to"),
                 events=[*o.events, take])  # fmt: skip
    b.did(46, s2_b)
    for minute, note in ((160, "cumpleaños"), (220, "cumpleaños, sin picante")):
        s2_b = edited(
            s2_b, note=note, changed_at=clocks(s2_b, minute, "note"), updated_at=at(minute)
        )
        b.did(minute, s2_b)

    # S3: a splits the taco onto a second check and takes it in cash; b, which never saw the
    # split, adds a taco to the first check. Total: a plate and two tacos, 58.00 paid.
    o = seen_a[s3]
    one, two = o.checks[0].id, uuid4()
    moved = p.LineChangedAt(check=at(50))
    split = edited(
        o, split_mode=p.SplitMode.by_item, checks=[o.checks[0], a_check(two, 2)],
        lines=[
            x.model_copy(update={"check_id": two, "changed_at": moved}) if x.price == TACO else x
            for x in o.lines
        ],
        changed_at=clocks(o, 50, "split"), updated_at=at(50),
    )  # fmt: skip
    taken = payment(two, svc.shift_a, CASH, TACO, svc.ana, 55)
    a.did(55, edited(split, payments=[taken], updated_at=at(55)))
    o = seen_b[s3]
    b.did(52, added(o, rig.line(b.id, one, caro, price=TACO, t=52), 52))

    # S4: both change the quantity of the unsent taco, each with a line that replaces it: a to
    # two, b (later) to three. Total: three tacos; the other two lines count for nothing.
    for tab, seen, by, qty, t in ((a, seen_a, beto, "2", 60), (b, seen_b, caro, "3", 65)):
        o = seen[s4]
        again = rig.line(tab.id, o.checks[0].id, by, price=TACO, qty=qty, t=t)
        tab.did(t, added(o, again.model_copy(update={"replaces_line_id": o.lines[0].id}), t))


SHARED_TOTALS = (PLATE, PLATE + 2 * TACO, PLATE + 2 * TACO, 3 * TACO)
"""S1 to S4 once both devices' work is merged, by hand (the comments of `shared_work`)."""
EXPECTED_A = FLOAT_A + 10 * PLATE + 1000 + PLATE + TACO + 3 * TACO
"""a's drawer: the float, the cash of its own orders (8 plates, the kitchen-void plate, the
split's plate) and the split's 10.00 cash tip, then S1's plate, S3's taco and S4's three tacos.
1,000.00 + 1,160.00 + 10.00 + 348.00 = 2,518.00."""
EXPECTED_B = FLOAT_B + 10 * PLATE + 1000 - SUPPLIER
"""b's drawer: 500.00 + 1,160.00 + 10.00 - 50.00 = 1,620.00."""


def start(rig: Rig) -> Service:
    """The people, the two devices with their tokens and PIN sessions, and S1 to S4."""
    ana, beto, caro, dani = (rig.person(r) for r in ("cashier", "waiter", "cashier", "manager"))
    seal_pins(rig)
    a, b = (Tablet(d, give_token(rig, d)) for d in (rig.device(), rig.device()))
    a.sessions = [session(rig, a.id, who, at(-61)) for who in (ana, beto, dani)]
    b.sessions = [session(rig, b.id, who, at(-61)) for who in (caro, dani)]
    shared = [
        opened(rig, a.id, beto, -60, *prices)
        for prices in ((TACO,), (PLATE,), (PLATE, TACO), (TACO,))
    ]
    return Service(
        rig=rig, a=a, b=b, ana=ana, beto=beto, caro=caro, dani=dani,
        shift_a=shift_of(rig, a.id, ana, FLOAT_A), shift_b=shift_of(rig, b.id, caro, FLOAT_B),
        shared=shared,
    )  # fmt: skip


def online_push(svc: Service) -> Push:
    """A0: S1 to S4, pushed before the network went down."""
    return Push("A0", svc.a.id, tuple(svc.a.sessions), orders=tuple(svc.shared))


def offline(svc: Service, seen_a: dict[UUID, p.Order], seen_b: dict[UUID, p.Order]) -> None:
    """Everything both devices do while the network is down, and the pushes it leaves."""
    a, b = svc.a, svc.b
    a.did(-45, svc.shift_a)
    b.did(-45, svc.shift_b)
    own_service(svc, a, svc.beto, svc.ana, svc.shift_a)
    own_service(svc, b, svc.caro, svc.caro, svc.shift_b)
    shared_work(svc, seen_a, seen_b)
    b.did(100, p.CashMovement(
        id=uuid4(), shift_id=svc.shift_b.id, kind=p.CashMovementKind.cash_out, amount=SUPPLIER,
        reason_code="proveedor", created_at=at(100), created_by=svc.caro, device_id=b.id,
    ))  # fmt: skip
    b.did(230, closed_shift(svc.shift_b, 230, COUNTED_B, EXPECTED_B))
    for tab, letter in ((a, "A"), (b, "B")):
        for n, (since, until) in enumerate(((OFF, 100), (100, 200), (200, BACK - 1)), 1):
            svc.pushes[f"{letter}{n}"] = tab.outbox(f"{letter}{n}", since, until)


def settle(svc: Service, held: dict[UUID, p.Order]) -> tuple[Push, Push]:
    """Back online, a (after a pull: `held`) takes S1 to S4's payments, then closes its shift."""
    s1, s2, s3, s4 = (held[o.id] for o in svc.shared)
    ana, shift = svc.ana, svc.shift_a
    first = svc.shared[2].checks[0].id
    paid = (
        closed(s1, 251, payment(s1.checks[0].id, shift, CASH, PLATE, ana, 250)),
        closed(s2, 253, payment(s2.checks[0].id, shift, CARD, PLATE + 2 * TACO, ana, 252)),
        closed(s3, 255, payment(first, shift, CARD, PLATE + TACO, ana, 254)),
        closed(s4, 257, payment(s4.checks[0].id, shift, CASH, 3 * TACO, ana, 256)),
    )
    sessions = tuple(svc.a.sessions)
    return (
        Push("A4", svc.a.id, sessions, orders=paid),
        Push("A5", svc.a.id, sessions, shifts=(closed_shift(shift, 270, EXPECTED_A, EXPECTED_A),)),
    )
