"""The only memory the mock has: what POS devices pushed since it started, and what someone
changed of the menu, the location and the settings.

Enough for a client to develop its sync loop against: push a document, pull it back, see it
in the snapshot. A push is merged with the real rules (`tamal_pos_core`, the same engine the
backend uses; docs/tamal/03-api-contract.md section 5), so two devices that touch one order
get the conflicts and the flags they would get in production. A change to a menu item (a new
price, sold out), to the location (its receipt header) or to the settings is remembered too,
so a device sees it arrive in its next pull. Restart the mock to reset.

Every change gets the next number of one sequence, and a cursor is a place in it (contract
section 5.5): a pull answers what has a number after the cursor, in order, and the cursor of
the last thing it sent.
"""

import datetime as dt
from dataclasses import dataclass, replace
from typing import Literal
from uuid import UUID

from tamal_contracts.catalog import MenuItem
from tamal_contracts.identity import Location, TenantSettings
from tamal_contracts.pos import (
    CashMovement,
    DiscountKind,
    MethodTotal,
    Order,
    OrderStatus,
    PaymentMethod,
    PinSession,
    Shift,
    ShiftReport,
    ShiftStatus,
)
from tamal_contracts.sync import (
    Changes,
    PosSettings,
    PullChanges,
    PushRequest,
    PushResult,
    as_json,
)
from tamal_mock_api import demo
from tamal_pos_core import (
    UNCHECKED,
    PushContext,
    StoredDocuments,
    Unchecked,
    expected_cash_of,
    kitchen_voids,
    live_payments_of,
    merge_push,
    orders_of_open_shifts,
    standing_count,
    standing_float,
)

# What the demo restaurant knows. No business-date rule: the demo lives on a fixed day
# (`demo.TODAY`), so a real clock would move every order a developer pushes.
_CONTEXT = PushContext(
    location_id=demo.LOC,
    device_id=demo.DEVICE,
    proof_keys=UNCHECKED,
    menu_item_ids=frozenset(demo.ITEM),
    staff={person.id: frozenset(person.permissions) for person in demo.POS_STAFF},
)
_STAFF_NAMES = {person.id: person.display_name for person in demo.POS_STAFF}


@dataclass(frozen=True, slots=True)
class PullPage:
    changes: PullChanges
    cursor: str
    has_more: bool
    reset_required: bool = False


class PosState:
    def __init__(self) -> None:
        self.seq = 0
        self.orders: dict[UUID, tuple[int, Order]] = {}
        self.shifts: dict[UUID, tuple[int, Shift]] = {}
        self.cash: dict[UUID, tuple[int, CashMovement]] = {}
        self.menu: dict[UUID, tuple[int, MenuItem]] = {}
        self.pin_sessions: dict[UUID, PinSession] = {}
        self.location: tuple[int, Location] = (0, demo.LOCATION)
        self.settings: tuple[int, TenantSettings] = (0, demo.SETTINGS)
        # The demo documents go through the same merge, so what a device pulls is already in
        # the form the server keeps (lines by time, then id).
        seed = PushRequest(
            device_id=demo.DEVICE,
            location_id=demo.LOC,
            sent_at=demo.at(14),
            orders=as_json(demo.ORDERS),
            shifts=as_json([demo.OPEN_SHIFT]),
            cash_movements=as_json(demo.CASH_MOVEMENTS),
        )
        self.push(seed, received_at=None, device_id=demo.DEVICE, proof_keys=UNCHECKED)
        # The demo is where every cursor starts: sequence 0.
        self.seq = 0
        self.orders = {key: (0, order) for key, (_, order) in self.orders.items()}
        self.shifts = {key: (0, shift) for key, (_, shift) in self.shifts.items()}
        self.cash = {key: (0, movement) for key, (_, movement) in self.cash.items()}

    def _next(self) -> int:
        self.seq += 1
        return self.seq

    # What devices push ------------------------------------------------------------------------

    def push(
        self,
        request: PushRequest,
        received_at: dt.datetime | None,
        *,
        device_id: UUID,
        proof_keys: dict[UUID, bytes] | Literal[Unchecked.pin_proofs],
    ) -> list[PushResult]:
        """Merge a push into what the mock holds. Each changed document gets the next number
        of the sequence: that is what puts it in every device's next pull, also the pull of
        the device that pushed it. With `proof_keys` (a paired device), who did what is
        checked against its PIN sessions; `UNCHECKED` (the demo device) checks nobody."""
        stored = StoredDocuments(
            orders={key: order for key, (_, order) in self.orders.items()},
            shifts={key: shift for key, (_, shift) in self.shifts.items()},
            cash_movements={key: movement for key, (_, movement) in self.cash.items()},
            pin_sessions=self.pin_sessions,
        )
        context = replace(
            _CONTEXT, received_at=received_at, device_id=device_id, proof_keys=proof_keys
        )
        merged = merge_push(request, stored, context)
        for session in merged.pin_sessions:
            self.pin_sessions[session.id] = session
        for shift in merged.shifts:
            self.shifts[shift.id] = (self._next(), shift)
        for order in merged.orders:
            self.orders[order.id] = (self._next(), order)
        for movement in merged.cash_movements:
            self.cash[movement.id] = (self._next(), movement)
        return merged.results

    # What the back office changes -------------------------------------------------------------

    def change_menu_item(self, item: MenuItem) -> None:
        """Remember a changed menu item. It gets a sequence number, like a pushed document, so
        the pull sends it to every device whose cursor is before it."""
        self.menu[item.id] = (self._next(), item)

    def change_location(self, location: Location) -> None:
        self.location = (self._next(), location)

    def change_settings(self, settings: TenantSettings) -> None:
        self.settings = (self._next(), settings)

    def menu_items(self) -> list[MenuItem]:
        """The demo's menu, with the items that were changed since the mock started."""
        return [self.menu[m.id][1] if m.id in self.menu else m for m in demo.MENU_ITEMS]

    def pos_settings(self) -> PosSettings:
        """The slice of the settings a device sells with."""
        settings = self.settings[1]
        return demo.POS_SETTINGS.model_copy(
            update={
                "default_tax_rate": settings.default_tax_rate,
                "tip_presets_pct": settings.tip_presets_pct,
                "void_reasons": settings.void_reasons,
                "discount_reasons": settings.discount_reasons,
                "cash_movement_reasons": settings.cash_movement_reasons,
                "waste_reasons": settings.waste_reasons,
            }
        )

    # What a device reads ----------------------------------------------------------------------

    def open_orders(self) -> list[Order]:
        return [o for _, o in self.orders.values() if o.status is OrderStatus.open]

    def open_shifts(self) -> list[Shift]:
        return [s for _, s in self.shifts.values() if s.status is ShiftStatus.open]

    def shift_orders(self) -> list[Order]:
        """The orders that are no longer open and have a payment for an open shift."""
        return orders_of_open_shifts((o for _, o in self.orders.values()), self.open_shifts())

    def cash_of_open_shifts(self) -> list[CashMovement]:
        open_ids = {shift.id for shift in self.open_shifts()}
        return [m for _, m in self.cash.values() if m.shift_id in open_ids]

    def pull(self, cursor: str, limit: int) -> PullPage:
        """What changed after `cursor`, oldest first, at most `limit` things, and where that
        page ends. A cursor this server never gave out (it was restarted, or the cursor is
        not one of its own) cannot be trusted to miss nothing: the device starts again from a
        snapshot."""
        if not cursor.isdigit() or int(cursor) > self.seq:
            return PullPage(
                PullChanges(), cursor=str(self.seq), has_more=False, reset_required=True
            )
        after = int(cursor)
        changed: list[tuple[int, object]] = [
            *self.orders.values(),
            *self.shifts.values(),
            *self.cash.values(),
            *self.menu.values(),
            self.location,
            self.settings,
        ]
        changed = sorted((entry for entry in changed if entry[0] > after), key=lambda e: e[0])
        page, more = changed[:limit], len(changed) > limit
        sent = [value for _, value in page]
        location = next((x for x in sent if isinstance(x, Location)), None)
        changes = PullChanges(
            location=location,
            settings=self.pos_settings()
            if any(isinstance(x, TenantSettings) for x in sent)
            else None,
            menu_items=Changes[MenuItem](upserts=[x for x in sent if isinstance(x, MenuItem)]),
            orders=[x for x in sent if isinstance(x, Order)],
            shifts=[x for x in sent if isinstance(x, Shift)],
            cash_movements=[x for x in sent if isinstance(x, CashMovement)],
        )
        # The cursor is the number of the last thing sent, never "now": what a later page
        # holds is still after it.
        end = page[-1][0] if page else after
        return PullPage(changes, cursor=str(end if more else self.seq), has_more=more)

    # What the back office reads ---------------------------------------------------------------

    def shift_report(self, shift_id: UUID) -> ShiftReport:
        """The report of a shift, worked out from the documents the mock holds now."""
        shift = self.shifts[shift_id][1]
        orders = [order for _, order in self.orders.values()]
        payments = live_payments_of(shift, orders)
        movements = sorted(
            (m for _, m in self.cash.values() if m.shift_id == shift_id),
            key=lambda m: (m.created_at, m.id),
        )
        # The sales of a shift are the orders it was paid for. The mock counts nothing else.
        sold = [o for o in orders if any(pay.shift_id == shift_id for pay in o.payments)]
        closed = [o for o in sold if o.status is OrderStatus.closed]
        voids_count, voids_amount = kitchen_voids(sold)
        courtesies = sum(
            line.amounts.discount
            for o in closed
            for line in o.lines
            if line.void is None
            and line.discount is not None
            and line.discount.kind is DiscountKind.courtesy
        )
        by_method = [
            MethodTotal(
                method=method,
                count=len(mine),
                amount=sum(pay.amount for pay in mine),
                tips=sum(pay.tip for pay in mine),
            )
            for method in PaymentMethod
            if (mine := [pay for pay in payments if pay.method is method])
        ]
        expected = expected_cash_of(shift, orders, movements)
        counted = standing_count(shift)  # since v0.8: a resolution or a recount may stand
        people = {shift.opened_by, *(m.created_by for m in movements)}
        people |= {m.authorized_by for m in movements if m.authorized_by is not None}
        if shift.close is not None:
            people.add(shift.close.by)
        return ShiftReport(
            shift=shift,
            location_name=self.location[1].name,
            cashier_name=_STAFF_NAMES.get(shift.opened_by, "?"),
            staff_names={who: _STAFF_NAMES[who] for who in people if who in _STAFF_NAMES},
            orders_closed=len(closed),
            orders_cancelled=sum(1 for o in sold if o.status is OrderStatus.cancelled),
            orders_reopened=sum(1 for o in sold if o.reopen_count > 0),
            net_sales=sum(o.totals.total for o in closed),
            tax=sum(o.totals.tax for o in closed),
            tips=sum(pay.tip for pay in payments),
            discounts=sum(o.totals.discount for o in closed),
            courtesies=courtesies,
            voids_count=voids_count,
            voids_amount=voids_amount,
            by_method=by_method,
            cash_movements=movements,
            opening_float=standing_float(shift),
            expected_cash=expected,
            counted_cash=counted,
            difference=None if counted is None else counted - expected,
        )


STATE = PosState()
