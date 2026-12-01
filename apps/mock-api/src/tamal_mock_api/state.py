"""The only memory the mock has: what POS devices pushed since it started, and the menu items
someone changed.

Enough for a client to develop its sync loop against: push a document, pull it back, see it
in the snapshot. A push is merged with the real rules (`tamal_pos_core`, the same engine the
backend uses; docs/tamal/03-api-contract.md section 5), so two devices that touch one order
get the conflicts and the flags they would get in production. A change to a menu item (a new
price, sold out) is remembered too, so a device sees it arrive in its next pull. Restart the
mock to reset.
"""

import datetime as dt
from dataclasses import replace
from uuid import UUID

from tamal_contracts.catalog import MenuItem
from tamal_contracts.pos import CashMovement, Order, OrderStatus, Shift, ShiftStatus
from tamal_contracts.sync import PushRequest, PushResult
from tamal_mock_api import demo
from tamal_pos_core import PushContext, StoredDocuments, merge_push

# What the demo restaurant knows. No business-date rule: the demo lives on a fixed day
# (`demo.TODAY`), so a real clock would move every order a developer pushes.
_CONTEXT = PushContext(
    location_id=demo.LOC,
    menu_item_ids=frozenset(demo.ITEM),
    staff={person.id: frozenset(person.permissions) for person in demo.POS_STAFF},
)


class PosState:
    def __init__(self) -> None:
        self.seq = 0
        self.orders: dict[UUID, tuple[int, Order]] = {}
        self.shifts: dict[UUID, tuple[int, Shift]] = {}
        self.cash: dict[UUID, tuple[int, CashMovement]] = {}
        self.menu: dict[UUID, tuple[int, MenuItem]] = {}
        # The demo documents go through the same merge, so what a device pulls is already in
        # the form the server keeps (lines by time, then id).
        seed = PushRequest(
            device_id=demo.DEVICE,
            location_id=demo.LOC,
            sent_at=demo.at(14),
            orders=demo.ORDERS,
            shifts=[demo.OPEN_SHIFT],
            cash_movements=demo.CASH_MOVEMENTS,
        )
        self.push(seed, received_at=None)
        # The demo is where every cursor starts: sequence 0.
        self.seq = 0
        self.orders = {key: (0, order) for key, (_, order) in self.orders.items()}
        self.shifts = {key: (0, shift) for key, (_, shift) in self.shifts.items()}
        self.cash = {key: (0, movement) for key, (_, movement) in self.cash.items()}

    def _next(self) -> int:
        self.seq += 1
        return self.seq

    def push(self, request: PushRequest, received_at: dt.datetime | None) -> list[PushResult]:
        """Merge a push into what the mock holds. Each changed document gets a new sequence
        number, which is what the pull's cursor counts."""
        stored = StoredDocuments(
            orders={key: order for key, (_, order) in self.orders.items()},
            shifts={key: shift for key, (_, shift) in self.shifts.items()},
            cash_movements={key: movement for key, (_, movement) in self.cash.items()},
        )
        merged = merge_push(request, stored, replace(_CONTEXT, received_at=received_at))
        for shift in merged.shifts:
            self.shifts[shift.id] = (self._next(), shift)
        for order in merged.orders:
            self.orders[order.id] = (self._next(), order)
        for movement in merged.cash_movements:
            self.cash[movement.id] = (self._next(), movement)
        return merged.results

    def change_menu_item(self, item: MenuItem) -> None:
        """Remember a changed menu item. It gets a sequence number, like a pushed document, so
        the pull sends it to every device whose cursor is before it."""
        self.menu[item.id] = (self._next(), item)

    def menu_items(self) -> list[MenuItem]:
        """The demo's menu, with the items that were changed since the mock started."""
        return [self.menu[m.id][1] if m.id in self.menu else m for m in demo.MENU_ITEMS]

    def menu_items_after(self, seq: int) -> list[MenuItem]:
        return [m for s, m in sorted(self.menu.values(), key=lambda x: x[0]) if s > seq]

    def open_orders(self) -> list[Order]:
        return [o for _, o in self.orders.values() if o.status is OrderStatus.open]

    def open_shifts(self) -> list[Shift]:
        return [s for _, s in self.shifts.values() if s.status is ShiftStatus.open]

    def orders_after(self, seq: int) -> list[Order]:
        return [o for s, o in sorted(self.orders.values(), key=lambda x: x[0]) if s > seq]

    def shifts_after(self, seq: int) -> list[Shift]:
        return [x for s, x in sorted(self.shifts.values(), key=lambda x: x[0]) if s > seq]

    def cash_after(self, seq: int) -> list[CashMovement]:
        return [x for s, x in sorted(self.cash.values(), key=lambda x: x[0]) if s > seq]


STATE = PosState()
