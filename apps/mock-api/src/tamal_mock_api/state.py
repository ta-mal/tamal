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
from collections.abc import Iterable
from dataclasses import dataclass, replace
from decimal import Decimal
from typing import Literal
from uuid import UUID, uuid4

from tamal_contracts.catalog import MenuCategory, MenuItem, ModifierGroup, Station, Table
from tamal_contracts.finance import CardTerminal
from tamal_contracts.identity import Location, TenantSettings
from tamal_contracts.permissions import Permission, Role
from tamal_contracts.pos import (
    CashMovement,
    CashMovementKind,
    Order,
    OrderEvent,
    OrderEventKind,
    OrderStatus,
    PinSession,
    Shift,
    ShiftReport,
    ShiftStatus,
)
from tamal_contracts.sync import (
    CardTerminalRef,
    Changes,
    PosSettings,
    PullChanges,
    PushRequest,
    PushResult,
    as_json,
)
from tamal_mock_api import demo, demo_clock
from tamal_mock_api.inventory import SCOPE, InventoryState
from tamal_mock_api.roster import Roster
from tamal_pos_core import (
    UNCHECKED,
    MenuPrices,
    PushContext,
    StoredDocuments,
    Unchecked,
    business_date,
    left_receipts,
    left_shifts,
    merge_push,
    orders_of_open_shifts,
    orders_of_recent_days,
    payment_shifts,
)
from tamal_pos_core.availability import shown_available
from tamal_pos_core.joined_table import joined_tables_of
from tamal_pos_core.moved_sales import Receipts, StoredEnd
from tamal_pos_core.shift_report import shift_report
from tamal_pos_core.table_cash import covered_payments_of, is_cross_receipt, left_received_of
from tamal_pos_core.tip_payout import by_payment, is_tip_payout, payouts_of_orders

# What the demo restaurant knows. No business-date rule: the demo lives on a fixed day
# (`demo.TODAY`), so a real clock would move every order a developer pushes.
END_HISTORY_MAX = 32
"""Entries of an order's end history, as the database trigger keeps (20261211210000)."""

# #870: the location's system actor ("Pago con QR") and system device ("QR"), who make the facts
# of a QR payment (contract section 5.10). The actor is one of the location's staff in every
# merge, a device's push included (a pulled order carries its facts back), and holds only
# `pos.pay`.
QR_ACTOR = demo.uid("staff:qr-system")
QR_DEVICE = demo.uid("device:qr-system")


_FIRST = demo.MENU_ITEMS[0]
OFF_MENU_ITEM = MenuItem(
    id=demo.uid("menu:off-menu"),
    name="Fuera de menú",
    category_id=_FIRST.category_id,
    kind=_FIRST.kind,
    price=100,
    tax_rate=_FIRST.tax_rate,
    station_id=demo.KITCHEN,
    sort_order=9999,
    open_price=True,
    off_menu=True,
    version=1,
)
"""#1930 (proposed, "platillo-libre"): the one hidden item a dish not on the menu is rung as. The
mock adds it to the demo catalog here, not in `mermia_fixtures.demo`, which also seeds the real
database, where no item is marked `off_menu` yet (a follow-up)."""
_DEMO_ITEMS = [*demo.MENU_ITEMS, OFF_MENU_ITEM]


def shown_menu(items: Iterable[MenuItem]) -> list[MenuItem]:
    """#1728: the menu as read now: a dish whose mark "Por hoy" ended is for sale, as the API's
    documents read it (the stored mark stays, as the database keeps it)."""
    now = dt.datetime.now(dt.UTC)
    return [
        m.model_copy(update={"is_available": True, "sold_out": None})
        if not m.is_available
        and m.sold_out is not None
        and shown_available(False, m.sold_out.ends_at, now)
        else m
        for m in items
    ]


def _remake_cost_on(item: UUID, day: object) -> int | None:
    """#1597: a demo dish's recipe cost per portion (the demo lives on one day), or None."""
    return demo.dish_cost(demo.ITEM[item]).cost if item in demo.ITEM else None


_CONTEXT = PushContext(
    location_id=demo.LOC,
    device_id=demo.DEVICE,
    proof_keys=UNCHECKED,
    menu_item_ids=frozenset(demo.ITEM) | {OFF_MENU_ITEM.id},
    remake_cost_on=_remake_cost_on,
    staff={
        **{person.id: frozenset(person.permissions) for person in demo.POS_STAFF},
        QR_ACTOR: frozenset({Permission.pos_pay}),
    },
)
_QR_NAME = {QR_ACTOR: "Pago con QR"}
_STAFF_NAMES = {person.id: person.display_name for person in demo.POS_STAFF} | _QR_NAME
"""The demo's names. A report names whoever Personal added too (`Roster.people`, #1764)."""


@dataclass(frozen=True, slots=True)
class _StaffMark:
    """#1764: a person of the team changed (the pull says what they are now)."""

    staff_id: UUID


@dataclass(frozen=True, slots=True)
class PullPage:
    changes: PullChanges
    cursor: str
    has_more: bool
    reset_required: bool = False


class PosState:
    def __init__(self) -> None:
        self.seq = 0
        # #1764: the team as Personal leaves it; each change takes a number of the sequence
        self.roster = Roster(self._next)
        self.orders: dict[UUID, tuple[int, Order]] = {}
        self.shifts: dict[UUID, tuple[int, Shift]] = {}
        self.cash: dict[UUID, tuple[int, CashMovement]] = {}
        self.menu: dict[UUID, tuple[int, MenuItem]] = {}
        self.new_categories: list[MenuCategory] = []
        self.changed_categories: dict[UUID, MenuCategory] = {}  # demo ones changed (#1236)
        # TM-1934: every category the menu editor made or changed, with the number of its last
        # change: the devices get it in their pull (the snapshot lists them all).
        self.category_marks: dict[UUID, tuple[int, MenuCategory]] = {}
        # TM-2116: per device, the station its Cocina screen shows and the mock's clock of its
        # last pull (`tamal_pos_core.station_screen`). Not a change: it bumps no sequence number.
        self.screens: dict[UUID, tuple[UUID, dt.datetime]] = {}
        # TM-2116: the demo stations whose "Recibe en pantalla" a manager changed, with the number
        # of that change: the devices get it in their pull. Only that setting is kept; a name or
        # kind is still echoed and forgotten, as the floor admin's specs expect (#159).
        self.station_marks: dict[UUID, tuple[int, Station]] = {}
        # #1244: the clock of the change that stands for each dish's `is_available` (a manager's
        # mark from a tablet, or the back office's PATCH at the mock's clock); none until set.
        self.availability_clock: dict[UUID, dt.datetime] = {}
        # #1923: demo tables whose hold or service a tablet changed, each with the number of its
        # last change, so the pull sends it to every device whose cursor is before it.
        self.tables_changed: dict[UUID, tuple[int, Table]] = {}
        # TM-158: modifier groups made or changed in the menu editor, by id (demo ones included
        # once changed), each with the number of its last change.
        self.groups: dict[UUID, tuple[int, ModifierGroup]] = {}
        self.pin_sessions: dict[UUID, PinSession] = {}
        # TM-2153: per device, its clock less the server's at its latest push and when the server
        # received it; and the person of the latest PIN session the server received from it.
        self.clocks: dict[UUID, tuple[dt.timedelta, dt.datetime]] = {}
        self.latest_pin_staff: dict[UUID, UUID] = {}
        # When the mock first stored each payment, order event and shift, and each shift's
        # close, by its own clock: a shift report lists the sales that moved after its count
        # (#383). The demo's own documents have none (stored from the start). One map per kind:
        # a device picks the ids.
        self.payments_received: dict[UUID, dt.datetime] = {}
        self.reversals_received: dict[UUID, dt.datetime] = {}  # #1334, by payment id
        self.events_received: dict[UUID, dt.datetime] = {}
        self.voids_received: dict[UUID, dt.datetime] = {}  # #1539 items 4 and 7, by line id
        self.sends_received: dict[UUID, dt.datetime] = {}  # #2049, by line id
        self.shifts_received: dict[UUID, dt.datetime] = {}
        self.closes_received: dict[UUID, dt.datetime] = {}
        # #466: when each order's `closed_at` or `cancelled_at` was first stored, by order id
        self.ends_received: dict[UUID, dt.datetime] = {}
        # #502: each order's status, `closed_at` and `cancelled_at` every time they changed once
        # it had an end, by order id, as the database's `pos_order.end_history` (#476)
        self.end_history: dict[UUID, list[StoredEnd]] = {}
        self.location: tuple[int, Location] = (0, demo.LOCATION)
        self.settings: tuple[int, TenantSettings] = (0, demo.SETTINGS)
        # #305: the unsaved-settings token's restaurant, until its first PATCH of the settings
        self.unsaved_settings_saved = False
        # #1452: the card terminals made through the finance API, after the demo's own (none).
        self.card_terminals: list[CardTerminal] = list(demo.CARD_TERMINALS)
        # TM-184: the storeroom, one per `X-Mock-Scope` (a browser test's own), None the shared one
        self.inventories: dict[str | None, InventoryState] = {}
        self.qr_pay_enabled = True  # #870: `PATCH /v1/locations/{id}/payment-account`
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
        if demo_clock.moves():
            # #1137: run by hand, the demo's open table was opened minutes ago, not on a fixed day.
            delta, days = demo_clock.shift_for(dt.datetime.now(dt.UTC), demo.OPEN_ORDER.opened_at)
            seed = PushRequest.model_validate(
                demo_clock.moved(seed.model_dump(mode="json"), delta, days)
            )
        self.push(
            seed, received_at=None, device_id=demo.DEVICE, proof_keys=UNCHECKED, check_prices=False
        )
        # The demo is where every cursor starts: sequence 0.
        self.seq = 0
        self.orders = {key: (0, order) for key, (_, order) in self.orders.items()}
        self.shifts = {key: (0, shift) for key, (_, shift) in self.shifts.items()}
        self.cash = {key: (0, movement) for key, (_, movement) in self.cash.items()}

    @property
    def inventory(self) -> InventoryState:
        """The storeroom of the caller's scope (`inventory.SCOPE`)."""
        scope = SCOPE.get()
        if scope not in self.inventories:
            self.inventories[scope] = InventoryState()
        return self.inventories[scope]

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
        check_prices: bool = True,
        scope: str | None = None,
    ) -> list[PushResult]:
        """Merge a push into what the mock holds. Each changed document gets the next number
        of the sequence: that is what puts it in every device's next pull, also the pull of
        the device that pushed it. With `proof_keys` (a paired device), who did what is
        checked against its PIN sessions; `UNCHECKED` (the demo device) checks nobody.
        `check_prices=False` only for the demo's own history, which predates #310 (its
        by-weight taco line has a fractional quantity). The facts the server makes itself
        (#870, contract section 5.10) come here too, as a push of the system device with
        `UNCHECKED`."""
        stored = StoredDocuments(
            orders={key: order for key, (_, order) in self.orders.items()},
            shifts={key: shift for key, (_, shift) in self.shifts.items()},
            cash_movements={key: movement for key, (_, movement) in self.cash.items()},
            pin_sessions=self.pin_sessions,
            payments_received=self.payments_received,  # #1334: bound a no-PIN undo
            reversals_received=self.reversals_received,
            # #1539 items 4 and 7: order a take-off against the fold and the carry
            voids_received=self.voids_received,
            events_received=self.events_received,
            sends_received=self.sends_received,  # #2049: bound a quick void
        )
        # #1250: a waiter holds `pos.pay` while the location lets its waiters collect
        collect = self.location[1].waiters_collect
        # #1764: the team as Personal left it (`roster.py`): a person given up is unknown here
        roles = {person.id: person.role for person in self.roster.members(scope)}
        staff = {
            who: held | ({Permission.pos_pay} if collect and roles[who] is Role.waiter else set())
            for who, held in self.roster.permissions(scope).items()
        } | {QR_ACTOR: frozenset({Permission.pos_pay})}
        context = replace(
            _CONTEXT,
            staff=staff,
            received_at=received_at,
            device_id=device_id,
            proof_keys=proof_keys,
            # TM-2264: who has a PIN here; in the mock every member's key opens, so the keys say
            pin_holders=frozenset(proof_keys) if isinstance(proof_keys, dict) else None,
            menu_prices=self.menu_prices() if check_prices else None,
            # TM-2129: a dish made in the menu editor is on the catalog, as on the real API: its
            # lines are checked against its price, never held `unknown_menu_item`
            menu_item_ids=frozenset(m.id for m in self.full_menu()),
            # #1626: a dish sent while it was agotado is stored and flagged `sold_out_sent`
            sold_out=self.sold_out(),
            sold_out_ends=self.sold_out_ends(),  # #1728: a mark "Por hoy" that ended
            # #1811: a dish moved with "Pasar a…" to a station the location has not is held
            # (archived ones count, as on the server)
            station_ids=frozenset(s.id for s in demo.STATIONS if s.location_id == demo.LOC),
            # #1496: a second receipt of a closed shift's cash is flagged `duplicate_hand_in`
            left_received=left_received_of(m for _, m in self.cash.values()),
            # #1511: a receipt of a payment another receipt covers is flagged `duplicate_hand_in`
            covered_payments=covered_payments_of(m for _, m in self.cash.values()),
            # #1591: a payout is checked against the tips it names, and against other payouts
            tip_payouts={m.id: m for _, m in self.cash.values() if is_tip_payout(m)},
            tip_orders=by_payment(order for _, order in self.orders.values()),
            # #1521: what a close left is read with other drawers' receipts of its cash
            cross_receipts={
                m.id: m
                for _, m in self.cash.values()
                if is_cross_receipt(m) or m.kind is CashMovementKind.correction
            },
            # #1689: a dish refund paid from a shift the mock does not hold is `sync_conflict`
            # (the merge adds every shift of the location it is given or merges)
            refund_shifts=frozenset(),
            # TM-1830: an order opened on a table another bill took in is `sync_conflict`
            joined_tables=joined_tables_of(order for _, order in self.orders.values()),
            # #879: the system device never pushes by itself: its "push" is the server's own
            # facts, which no device made (the real API calls `merge_server_facts`).
            server_made=device_id == QR_DEVICE,
            # TM-2153: a push from a device whose clock is off files its new orders and shifts on
            # the location's business day of the server's clock (`filed_at`), as the real API
            # does. The mock keeps every other device date as sent (its tests and the demo's
            # history date their documents by hand), so it gives the rule only to such a push.
            business_date_of=self.business_date_of
            if self.clock_off(request, received_at)
            else None,
        )
        merged = merge_push(request, stored, context)
        for session in merged.pin_sessions:
            self.pin_sessions[session.id] = session
            self.latest_pin_staff[device_id] = session.staff_id  # in receive order
        if received_at is not None:
            self.clocks[device_id] = (request.sent_at - received_at, received_at)
        for shift in merged.shifts:
            self.shifts[shift.id] = (self._next(), shift)
            if received_at is not None:
                self.shifts_received.setdefault(shift.id, received_at)
                if shift.close is not None:
                    self.closes_received.setdefault(shift.id, received_at)
        for order in merged.orders:
            previous = self.orders[order.id][1] if order.id in self.orders else None
            self.orders[order.id] = (self._next(), order)
            if received_at is not None:
                before = {x.id: x.reversal for x in previous.payments} if previous else {}
                for pay in order.payments:
                    self.payments_received.setdefault(pay.id, received_at)
                    if pay.reversal is None:
                        continue
                    # as the database's `pos_payment_stamp_reversal_received` trigger: a new
                    # receipt when the reversal the payment holds changes (#1560), not its stamp
                    held = before.get(pay.id)
                    if held is None or held.model_copy(update={"device_id": None}) != (
                        pay.reversal.model_copy(update={"device_id": None})
                    ):
                        self.reversals_received[pay.id] = received_at
                    else:
                        self.reversals_received.setdefault(pay.id, received_at)
                for event in order.events:
                    self.events_received.setdefault(event.id, received_at)
                # as the database's `pos_order_line_stamp_void_received` trigger: the receipt of
                # the void the line holds, a new one when another void replaces it
                held_voids = {x.id: x.void for x in previous.lines} if previous else {}
                for x in order.lines:
                    # as `pos_order_line_stamp_sent_received` (#2049): the first time it is
                    # stored sent, kept after that
                    if x.sent_at is not None:
                        self.sends_received.setdefault(x.id, received_at)
                    if x.void is None:
                        self.voids_received.pop(x.id, None)
                    elif held_voids.get(x.id) != x.void:
                        self.voids_received[x.id] = received_at
                    else:
                        self.voids_received.setdefault(x.id, received_at)
                self._stamp_end(order, previous, received_at)
        for movement in merged.cash_movements:
            self.cash[movement.id] = (self._next(), movement)
        return merged.results

    def _stamp_end(self, order: Order, previous: Order | None, received_at: dt.datetime) -> None:
        """What the database's `pos_order_stamp_end` trigger does on each write of an order
        (`20261211210000_pos_order_end_history.sql`), with the mock's clock: the first time the
        order has a `closed_at` or `cancelled_at` it gets its end receipt (#466); from then on
        each change of its status, `closed_at` or `cancelled_at` adds an entry to its history,
        at most `END_HISTORY_MAX` of them (#476, #502). A 33rd change empties it for good: the
        order is then read with its columns as they are now. An order that already had an end
        before the mock kept receipts gets no receipt and no history."""
        had_end = previous is not None and (
            previous.closed_at is not None or previous.cancelled_at is not None
        )
        receipt = self.ends_received.get(order.id)
        if (
            receipt is None
            and not had_end
            and (order.closed_at is not None or order.cancelled_at is not None)
        ):
            receipt = self.ends_received[order.id] = received_at
        if receipt is None:
            return
        kept = self.end_history.get(order.id, [])
        columns = (order.status, order.closed_at, order.cancelled_at)
        changed = previous is None or columns != (
            previous.status, previous.closed_at, previous.cancelled_at
        )  # fmt: skip
        if order.id in self.end_history and not changed:
            return
        if order.id not in self.end_history or (kept and changed):
            self.end_history[order.id] = (
                [] if len(kept) >= END_HISTORY_MAX else [*kept, StoredEnd(received_at, *columns)]
            )

    # What the back office changes -------------------------------------------------------------

    def change_menu_item(self, item: MenuItem) -> None:
        """Remember a changed menu item. It gets a sequence number, like a pushed document, so
        the pull sends it to every device whose cursor is before it."""
        self.menu[item.id] = (self._next(), item)

    def change_table(self, table: Table) -> None:
        """#1923: remember a table whose hold or service changed; devices get it in their pull."""
        self.tables_changed[table.id] = (self._next(), table)

    def tables(self) -> list[Table]:
        """#1923: the demo's tables, with their holds and service marks as tablets left them."""
        return [
            self.tables_changed[t.id][1] if t.id in self.tables_changed else t for t in demo.TABLES
        ]

    def categories(self) -> list[MenuCategory]:
        """The demo's categories, as changed, and the ones made in the menu editor."""
        return [
            *(self.changed_categories.get(m.id, m) for m in demo.CATEGORIES),
            *self.new_categories,
        ]

    def mark_category(self, category: MenuCategory) -> None:
        """TM-1934: a made or changed category goes to the devices with their next pull."""
        self.category_marks[category.id] = (self._next(), category)

    def change_category(self, category: MenuCategory) -> None:
        self.mark_category(category)
        made = [m.id for m in self.new_categories]
        if category.id in made:
            self.new_categories[made.index(category.id)] = category
        else:
            self.changed_categories[category.id] = category

    def target_of(self, item_id: UUID) -> tuple[Decimal, Literal["dish", "category", "restaurant"]]:
        """#1236: a dish's food-cost target from what the menu editor has set so far."""
        item = next((m for m in self.full_menu() if m.id == item_id), None)
        if item is not None and item.target_food_cost_pct is not None:
            return item.target_food_cost_pct, "dish"
        for category in self.categories():
            if (
                item is not None
                and category.id == item.category_id
                and category.target_food_cost_pct is not None
            ):
                return category.target_food_cost_pct, "category"
        return self.settings[1].target_food_cost_pct, "restaurant"

    def stations(self) -> list[Station]:
        """The demo's stations, with the "Recibe en pantalla" a manager set (TM-2116)."""
        return [self.station_marks.get(s.id, (0, s))[1] for s in demo.STATIONS]

    def keep_screen_setting(self, row: Station) -> None:
        """TM-2116: of a station's update, only `receives_on_screen` is kept and synced."""
        old = next((s for s in self.stations() if s.id == row.id), None)
        if old is None or old.receives_on_screen == row.receives_on_screen:
            return
        kept = old.model_copy(
            update={"receives_on_screen": row.receives_on_screen, "version": old.version + 1}
        )
        self.station_marks[row.id] = (self._next(), kept)

    def change_location(self, location: Location) -> None:
        self.location = (self._next(), location)

    def change_settings(self, settings: TenantSettings) -> None:
        self.settings = (self._next(), settings)

    def menu_items(self) -> list[MenuItem]:
        """The menu as a device gets it."""
        return demo.for_device(shown_menu(self.full_menu()))

    def full_menu(self) -> list[MenuItem]:
        """The demo's menu, with the items changed or created since the mock started."""
        demo_ids = {m.id for m in _DEMO_ITEMS}
        changed = [self.menu[m.id][1] if m.id in self.menu else m for m in _DEMO_ITEMS]
        created = [item for key, (_, item) in self.menu.items() if key not in demo_ids]
        return [*changed, *created]

    def change_group(self, group: ModifierGroup) -> None:
        """Remember a made, changed or archived modifier group; devices get it in their pull."""
        self.groups[group.id] = (self._next(), group)

    def modifier_groups(self) -> list[ModifierGroup]:
        """The demo's groups, with the ones changed or created since the mock started."""
        demo_ids = {g.id for g in demo.MODIFIER_GROUPS}
        changed = [self.groups[g.id][1] if g.id in self.groups else g for g in demo.MODIFIER_GROUPS]
        created = [g for key, (_, g) in self.groups.items() if key not in demo_ids]
        return [*changed, *created]

    def sold_out(self) -> dict[UUID, dt.datetime | None]:
        """#1626: the dishes marked agotado, each with the clock of the mark that stands (None:
        agotado in the demo from the start, with no mark)."""
        return {
            m.id: self.availability_clock.get(m.id) for m in self.full_menu() if not m.is_available
        }

    def sold_out_ends(self) -> dict[UUID, dt.datetime]:
        """#1728: of the dishes marked agotado, those whose mark "Por hoy" ends by itself."""
        return {
            m.id: m.sold_out.ends_at
            for m in self.full_menu()
            if not m.is_available and m.sold_out is not None and m.sold_out.ends_at is not None
        }

    def menu_prices(self) -> MenuPrices:
        """What `price_changed` compares a pushed line with (#310). The demo has one price per
        item for every day, the one the menu shows now, with its tax rate (#462)."""
        items = self.full_menu()
        prices = {m.id: m.price for m in items}
        rates = {m.id: m.tax_rate for m in items}
        groups = self.modifier_groups()
        return MenuPrices(
            price_on=lambda item, _day: prices.get(item),
            open_price=frozenset(m.id for m in items if m.open_price),
            # #1930: the dishes not on the menu, and the location's limit above which they need a
            # manager's PIN
            off_menu=frozenset(m.id for m in items if m.off_menu),
            off_menu_pin_above=self.location[1].off_menu_pin_above,
            by_weight=frozenset(m.id for m in items if m.sold_by_weight),
            min_price={m.id: m.min_price for m in items if m.min_price is not None},
            min_weight={m.id: m.min_weight_kg for m in items if m.min_weight_kg is not None},
            archived_options=frozenset(o.id for g in groups for o in g.options if not o.is_active),
            tax_rate_on=lambda item, _day: rates.get(item),
            option_deltas={o.id: o.price_delta for g in groups for o in g.options},
            option_groups={o.id: g.id for g in groups for o in g.options},
            group_max={g.id: g.max_select for g in groups},
            item_groups={m.id: frozenset(m.modifier_group_ids) for m in items},
            kinds={m.id: m.kind for m in items},  # TM-2277: "Solo comida" / "Solo bebidas"
        )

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
                # #870: the mock's location has pay at the table on, so the guest page works
                "qr_pay_enabled": self.qr_pay_enabled,
                "qr_system_actor_id": QR_ACTOR,
                "qr_system_device_id": QR_DEVICE,
                # #1399: the terminals the back office made (none in the demo)
                "card_terminals": [
                    CardTerminalRef(id=t.id, name=t.name, starts_on=t.starts_on, ends_on=t.ends_on)
                    for t in self.card_terminals
                ],
            }
        )

    def change_card_terminal(self, terminal: CardTerminal) -> None:
        self.save_card_terminal(terminal)

    def save_card_terminal(self, terminal: CardTerminal) -> CardTerminal:
        """#1452: keeps a terminal made or changed in finance, and marks the settings changed so
        a tablet that already paired learns of it in its next pull. A terminal that was never in
        use (made already ended) changes nothing a tablet sells with, so it marks nothing: a
        browser test can make one without making every tablet of the run pull its settings."""

        def in_use(t: CardTerminal) -> bool:
            return t.ends_on is None or t.ends_on >= demo.TODAY

        before = next((t for t in self.card_terminals if t.id == terminal.id), None)
        self.card_terminals = [t for t in self.card_terminals if t.id != terminal.id] + [terminal]
        if in_use(terminal) or (before is not None and in_use(before)):
            self.settings = (self._next(), self.settings[1])
        return terminal

    # What a device reads ----------------------------------------------------------------------

    def open_orders(self) -> list[Order]:
        return [o for _, o in self.orders.values() if o.status is OrderStatus.open]

    def discard_open_order(self, order_id: UUID, at: dt.datetime) -> Order | None:
        """Test housekeeping, not a device's push: cancels an order that is still open, so a
        browser test can take away what it left on the shared mock. The cancelled order gets a
        new number, so every tablet's next pull brings it and the floor stops listing it.
        Gives the cancelled order, or None when there is no such open order."""
        found = self.orders.get(order_id)
        if found is None or found[1].status is not OrderStatus.open:
            return None
        order = found[1]
        event = OrderEvent(
            id=uuid4(),
            kind=OrderEventKind.cancelled,
            at=at,
            by=order.assigned_to,
            device_id=order.device_id,
            data={"cycle": order.reopen_count},
        )
        cancelled = order.model_copy(
            update={
                "status": OrderStatus.cancelled,
                "cancelled_at": at,
                "updated_at": at,
                "events": [*order.events, event],
            }
        )
        self.orders[order_id] = (self._next(), cancelled)
        return cancelled

    def open_shifts(self) -> list[Shift]:
        return [s for _, s in self.shifts.values() if s.status is ShiftStatus.open]

    @staticmethod
    def clock_off(request: PushRequest, received_at: dt.datetime | None) -> bool:
        """TM-2153: the push's `sent_at` is further from the server's clock than the tolerance."""
        if received_at is None:
            return False
        return abs(request.sent_at - received_at) > _CONTEXT.clock_skew_tolerance

    def business_date_of(self, instant: dt.datetime) -> dt.date:
        """The location's business day of an instant (its time zone and cutoff)."""
        here = self.location[1]
        return business_date(instant, here.timezone, here.business_day_cutoff)

    def shift_orders(self, now: dt.datetime | None = None) -> list[Order]:
        """The orders that are no longer open and have a payment for an open shift, or in an
        open shift's drawer (taken into a closed shift of its register after its close), and
        (#1507, TM-1844) every one of the location's last 7 business days up to today at `now`,
        each once."""
        here = self.location[1]
        shifts = [s for _, s in self.shifts.values() if s.location_id == here.id]
        orders = [o for _, o in self.orders.values() if o.location_id == here.id]
        today = business_date(
            now or dt.datetime.now(dt.UTC), here.timezone, here.business_day_cutoff
        )
        held = {
            o.id: o
            for o in [
                *orders_of_open_shifts(orders, shifts, closed_weekdays=here.closed_weekdays),
                *orders_of_recent_days(orders, today),
            ]
        }
        return list(held.values())

    def payment_shifts(self, now: dt.datetime | None = None) -> list[Shift]:
        """The closed shifts the payments of the open orders and `shift_orders` name (#380)."""
        held = self.open_orders() + self.shift_orders(now)
        here = self.location[1]
        return payment_shifts(
            held,
            (s for _, s in self.shifts.values() if s.location_id == here.id),
            closed_weekdays=here.closed_weekdays,
        )

    def cash_of_open_shifts(self) -> list[CashMovement]:
        open_ids = {shift.id for shift in self.open_shifts()}
        return [m for _, m in self.cash.values() if m.shift_id in open_ids]

    def left_shifts(self, now: dt.datetime) -> list[Shift]:
        """#1487: the closed shifts whose close left a waiter's cash, as the server sends them
        (#1496: an older one too while some of it is still owed)."""
        here = self.location[1].id
        return left_shifts(
            (s for _, s in self.shifts.values() if s.location_id == here),
            (m for _, m in self.cash.values()),
            now=now,
        )

    def snapshot_cash(self, left: list[Shift], orders: Iterable[Order] = ()) -> list[CashMovement]:
        """The open shifts' movements and (#1487) every receipt that names one of `left`, and
        (#1511) one of the open shifts (another drawer received a waiter's cash of it), and
        (#1576) every payout of a waiter's card tips that names a payment of `orders` (the
        snapshot's)."""
        mine = self.cash_of_open_shifts()
        seen = {m.id for m in mine}
        named = [*left, *self.open_shifts()]
        every = [m for _, m in self.cash.values()]
        late = left_receipts(every, named)
        out = mine + [m for m in late if m.id not in seen]
        seen |= {m.id for m in late}
        return out + [m for m in payouts_of_orders(every, orders) if m.id not in seen]

    def pull(
        self,
        cursor: str,
        limit: int,
        *,
        verifier_key: bytes | None = None,
        scope: str | None = None,
    ) -> PullPage:
        """What changed after `cursor`, oldest first, at most `limit` things, and where that
        page ends. A cursor this server never gave out (it was restarted, or the cursor is
        not one of its own) cannot be trusted to miss nothing: the device starts again from a
        snapshot. #1764: with the device's `verifier_key`, the people of `scope`'s team that
        changed too, by id (a member with a verifier made for that device, anyone else
        deleted)."""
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
            *self.category_marks.values(),
            *self.station_marks.values(),
            *self.groups.values(),
            *self.tables_changed.values(),
            self.location,
            self.settings,
        ]
        if verifier_key is not None:
            changed += [(n, _StaffMark(who)) for who, n in self.roster.marks(scope).items()]
        changed = sorted((entry for entry in changed if entry[0] > after), key=lambda e: e[0])
        page, more = changed[:limit], len(changed) > limit
        sent = [value for _, value in page]
        location = next((x for x in sent if isinstance(x, Location)), None)
        changes = PullChanges(
            location=location,
            settings=self.pos_settings()
            if any(isinstance(x, TenantSettings) for x in sent)
            else None,
            menu_categories=Changes[MenuCategory](
                upserts=demo.for_device(x for x in sent if isinstance(x, MenuCategory))
            ),
            menu_items=Changes[MenuItem](
                upserts=demo.for_device(shown_menu(x for x in sent if isinstance(x, MenuItem)))
            ),
            modifier_groups=Changes[ModifierGroup](
                upserts=[x for x in sent if isinstance(x, ModifierGroup)]
            ),
            stations=Changes[Station](upserts=[x for x in sent if isinstance(x, Station)]),
            tables=Changes[Table](upserts=[x for x in sent if isinstance(x, Table)]),
            orders=[x for x in sent if isinstance(x, Order)],
            shifts=[x for x in sent if isinstance(x, Shift)],
            cash_movements=[x for x in sent if isinstance(x, CashMovement)],
        )
        if verifier_key is not None:
            people = [x.staff_id for x in sent if isinstance(x, _StaffMark)]
            changes = changes.model_copy(
                update={"staff": self.roster.changes(people, verifier_key, scope)}
            )
        # The cursor is the number of the last thing sent, never "now": what a later page
        # holds is still after it.
        end = page[-1][0] if page else after
        return PullPage(changes, cursor=str(end if more else self.seq), has_more=more)

    # What the back office reads ---------------------------------------------------------------

    def shift_report(self, shift_id: UUID) -> ShiftReport:
        """The report of a shift, worked out by the real server's sum
        (`tamal_pos_core.shift_report`) from every document the mock holds now: since v0.9 a
        sale counts in the shift of its closing payment, and a payment into no shift the mock
        knows is listed as a stray (#358, #292); since v0.10 the sale is decided when the order
        first ends and a closed shift lists what changed after its close (#377 to #379); since
        v0.17 the sales that moved after its count, by when the mock first stored each fact
        (#383); since v0.19 a register's next drawer is counted in the location's open days
        (#410)."""
        return shift_report(
            self.shifts[shift_id][1],
            [order for _, order in self.orders.values()],
            [movement for _, movement in self.cash.values()],
            location_name=self.location[1].name,
            names=self.roster.names() | _QR_NAME,
            shifts=[shift for _, shift in self.shifts.values()],
            receipts=Receipts(
                payments=self.payments_received,
                events=self.events_received,
                shifts=self.shifts_received,
                closes=self.closes_received,
                ends=self.ends_received,
                end_columns=self.end_history,
                reversals=self.reversals_received,  # #1560
            ),
            closed_weekdays=self.location[1].closed_weekdays,
            # #1632: tips owed to waiters where they collect (every payout is in the movements)
            waiters_collect=self.location[1].waiters_collect,
            # #1930: the dishes not on the menu the corte lists apart
            off_menu=[m.id for m in self.full_menu() if m.off_menu],
        )


STATE = PosState()
