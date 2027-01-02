"""What the server knows when a push arrives.

The merge itself needs only the stored document and the pushed one. The flags need more: the
catalog, the staff, the clock. The caller loads that and hands it over here, so the engine
stays free of any database. Leave a field empty and the checks that need it are skipped,
except who is pushing: the token's device and the PIN proof keys have no default, so a caller
that forgets them cannot turn the identity checks off by accident.
"""

import datetime as dt
from collections.abc import Callable, Collection, Mapping
from dataclasses import dataclass, field
from decimal import Decimal
from enum import Enum
from typing import Final, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from tamal_contracts.catalog import OFF_MENU_PIN_ABOVE, MenuItemKind
from tamal_contracts.permissions import Permission
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift

DEFAULT_CLOCK_SKEW_TOLERANCE = dt.timedelta(minutes=5)
# How long after a PIN was typed the server still takes that person's work on that device as
# theirs. The app locks after minutes without a tap; this only has to be longer than any
# stretch a person works without the app locking, and short enough that a PIN typed in the
# morning says nothing about the evening.
DEFAULT_PIN_SESSION_MAX = dt.timedelta(hours=12)


class Unchecked(Enum):
    """PIN proofs are not checked: for the development mock's demo device and for tests whose
    subject is not identity. The real push endpoint always passes the proof keys."""

    pin_proofs = "pin_proofs"


UNCHECKED: Final = Unchecked.pin_proofs


@dataclass(frozen=True, slots=True)
class MenuPrices:
    """What `price_changed` compares a line with (#310). Prices with IVA, in centavos."""

    price_on: Callable[[UUID, dt.date], int | None]
    """The menu price of an item at the location on a business date. None: it has none."""

    open_price: Collection[UUID] = frozenset()
    """Items marked "precio abierto": a line of one at any price is fine."""

    off_menu: Collection[UUID] = frozenset()
    """#1930 (proposed): the catalog's off-menu items (`MenuItem.off_menu`, "Fuera de menú"): a
    line of one is checked as an open price, and above `off_menu_pin_above` needs a manager's
    proven approval. Its price is never compared with a menu price."""

    off_menu_pin_above: int = OFF_MENU_PIN_ABOVE
    """#1930 (proposed): the location's limit (`Location.off_menu_pin_above`), centavos a unit,
    with IVA, up to which any waiter rings an off-menu line."""

    by_weight: Collection[UUID] = frozenset()
    """Items marked "sold by weight" (#462): priced per kilo, so a line of one may have any
    quantity; its price per kilo is still checked."""

    min_price: Mapping[UUID, int] = field(default_factory=dict)
    """#750 (proposed): an open-price item's own floor, in centavos (per kilo when sold by
    weight): a line of it under this is held, on top of the 1 peso floor
    (`prices.OPEN_PRICE_FLOOR`). An item not here has none set."""

    min_weight: Mapping[UUID, Decimal] = field(default_factory=dict)
    """#477 (proposed): the least, in kilos, a line of an item sold by weight may weigh. An item
    not here has none set: the 1 g floor (`prices.MIN_WEIGHT_KG`) is all."""

    min_weight_on: Callable[[UUID, dt.date], Decimal | None] | None = None
    """#501 (proposed): the minimum of an item on a business date, as the owner had set it that
    day (None: none set). When given it replaces `min_weight`: a line is held only under the
    lowest minimum of the days it is checked on (`prices.days_checked`), so a plate rung before
    the owner raised the minimum is not held when it arrives late; since #512 (proposed) only up
    to `prices.LATE_MIN_WEIGHT_DAYS` days late, older than that the day received's."""

    option_deltas: Mapping[UUID, int] = field(default_factory=dict)
    """Each modifier option's `price_delta` in the catalog. An option not here has none."""

    option_groups: Mapping[UUID, UUID] = field(default_factory=dict)
    """Each modifier option's group in the catalog."""

    group_max: Mapping[UUID, int] = field(default_factory=dict)
    """Each of those groups' `max_select`. A group not here allows 1."""

    item_groups: Mapping[UUID, Collection[UUID]] = field(default_factory=dict)
    """The modifier groups each item offers (active ones, as the snapshot lists them)."""

    archived_options: Collection[UUID] = frozenset()
    """Options the catalog has archived (#462): a new line with one is off the menu."""

    tax_rate_on: Callable[[UUID, dt.date], Decimal | None] | None = None
    """The tax rate of an item at the location on a business date, as the snapshot gives it
    (#462): a new line at another one is off the menu. None: the rate is not checked."""

    kinds: Mapping[UUID, MenuItemKind] = field(default_factory=dict)
    """TM-2277 ("descuento-grupo"): each item's kind in the catalog. A new line that says
    another kind (`OrderLine.kind`) is off the menu. An item not here: its kind is not checked."""


@dataclass(frozen=True, slots=True, kw_only=True)
class PushContext:
    location_id: UUID
    """The location of the device's token. A document of another location is rejected."""

    received_at: dt.datetime | None = None
    """The server's clock. None: `clock_skew` is never raised."""

    payments_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: when the server first stored each payment it holds, by its own clock (the stored
    row's `created_at`). `StoredDocuments.payments_received` fills it in. Used only to bound a
    no-PIN "Deshacer cobro" (`undo_charge.unvouched_undos`). A payment with no entry is being
    stored by this push."""

    reversals_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: the same for each payment's reversal, by payment id (`reversal_received_at`)."""

    voids_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: when the server stored the void each held line holds, by line id
    (`pos_order_line.void_received_at`, the database's clock, never a device's). Filled in only
    for a push that may carry a take-off (`fold_receipts.receipts_needed`); a line with no entry
    has no receipt (being stored by this push, or voided before the receipts were kept)."""

    events_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: the same for each held order event, by event id (the row's
    `created_at`). `fold_receipts.received_first` orders a take-off against a fold by them."""

    sends_received: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#2049: when the server first stored each held line as sent, by line id
    (`pos_order_line.sent_received_at`, the database's clock, never a device's). Used only to
    bound a quick void (`quick_void.quick_void_lines`), with `voids_received` and
    `events_received` of the same lines and events. A line with no entry was not stored sent
    before this push: no quick void of it is exempt."""

    sent_at: dt.datetime | None = None
    """`PushRequest.sent_at`, the device's clock. `merge_push` fills it in."""

    signed_price_at: Mapping[UUID, dt.datetime] = field(default_factory=dict)
    """#1023: a far-off price approval's instant as the device wrote it, by line id, for the
    order being merged (`merge_order` sets it): the proof signs it, the document holds the
    calendar's edge. Used only for an approval held at an edge."""

    clock_skew_tolerance: dt.timedelta = DEFAULT_CLOCK_SKEW_TOLERANCE

    menu_item_ids: Collection[UUID] | None = None
    """The items of the catalog. None: `unknown_menu_item` is never raised."""

    menu_prices: MenuPrices | None = None
    """The menu's prices. None: `price_changed` is never raised."""

    sold_out: Mapping[UUID, dt.datetime | None] | None = None
    """#1626 (proposed): the dishes the location holds agotado as the push arrives (of those the
    push names), each with the instant it was marked (`availability_changed_at`; None: marked
    before that instant was kept). None: `sold_out_sent` is never raised."""

    sold_out_ends: Mapping[UUID, dt.datetime] | None = None
    """#1728 (proposed): of the dishes in `sold_out`, those whose mark "Por hoy" ends by itself,
    with the instant (the start of the next business day): a dish sent from then on was for sale
    again. None, or a dish not in it: the mark holds until someone puts it back."""

    remake_cost_on: Callable[[UUID, dt.date], int | None] | None = None
    """#1597 (proposed): a dish's recipe cost per portion (per kilo when sold by weight) at the
    location on a business date, in centavos; None: it has none. What a new `line_remade` event
    costs (`remakes.with_waste_costs`). None: every new remake is stored with no cost."""

    staff: Mapping[UUID, Collection[Permission]] | None = None
    """Every known staff member and what they may do. None: `unknown_staff` and
    `permission_missing` are never raised."""

    table_cash_staff: Collection[UUID] | None = None
    """#1449 (proposed): the people whose cash at the table (`Payment.at_table`) is theirs to hand
    over: the waiters of a location whose waiters collect (`Location.waiters_collect`); empty
    when it does not. A new payment marked `at_table` by anyone else is stored as plain drawer
    cash (the safe side: a shortage shows). None: not checked. #1485: deactivated waiters of the
    location are in it too, so the cash a waiter took before she was deactivated, synced after,
    is still hers to hand over."""

    former_staff: Collection[UUID] = ()
    """#1485, #1487 (proposed): the location's deactivated staff with a POS role. Only a waiter's
    cash names them after they leave (a receipt's `from_staff_id`, a close's `hand_ins_left`):
    those are not `unknown_staff`. Never a permission: everything else checks `staff`."""

    left_received: Mapping[tuple[UUID, UUID], int] = field(default_factory=dict)
    """#1496 (proposed): by (closed shift, waiter), what the receipts the server already holds of
    the cash that closed shift left with her received (`CashMovement.from_shift_id`,
    `from_staff_id`; their corrections applied, never below 0: `table_cash.left_received_of`;
    #1527: never a held receipt or correction, `table_cash.left_stands`). A
    new receipt of a pair here that takes the total above what the close left with her
    (`ShiftClose.hand_ins_left` of the shift in `left_closes`, else `closed_shifts`; 0 when it is
    in neither) is stored and flagged `duplicate_hand_in`. `merge_push` adds each new receipt of
    the push."""

    covered_payments: Mapping[UUID, UUID] = field(default_factory=dict)
    """#1511 (proposed): by payment id, a receipt the server already holds that covers it
    (`CashMovement.covers_payment_ids`, in any shift of the location): a new receipt that covers
    one of them is stored and flagged `duplicate_hand_in` (two drawers count that cash).
    `merge_push` adds each new receipt of the push. #1591: receipts only (`cash_in`); payouts
    are matched against payouts (`tip_payouts`)."""

    tip_payouts: Mapping[UUID, CashMovement] = field(default_factory=dict)
    """#1591 (proposed): by id, the payouts of card tips (`tip_payout`) the server already holds
    that name a payment the push's payouts name, with their flags: a new payout that pays a tip
    one of them pays is `duplicate_hand_in` (`tip_payout.paid_twice`). `merge_push` adds each
    new payout of the push."""

    tip_orders: Mapping[UUID, Order] = field(default_factory=dict)
    """#1591 (proposed): by payment id, the order of this location the server holds with that
    payment, for the payments the push's payouts name: whose tip each is (`tip_payout.pays`).
    A payment in neither this nor `tips_elsewhere` is not on the server yet: nothing is told
    of it. `merge_push` adds the push's own orders."""

    tips_unread: frozenset[UUID] = frozenset()
    """#1591 (security review): the payments the push's payouts name that the caller did not
    read, past its limits: a payout naming one is flagged `tip_amount_mismatch` (it cannot be
    checked), so a flood of made-up ids never hides a real one."""

    tips_elsewhere: frozenset[UUID] = frozenset()
    """#1591: the payments the push's payouts name that the server holds in another location of
    the tenant: no tip of theirs is paid from this drawer (`tip_not_theirs`)."""

    cross_receipts: Mapping[UUID, CashMovement] = field(default_factory=dict)
    """#1521 (proposed): by id, the receipts the server already holds of a waiter's cash charged
    into a shift the push's cash names (`CashMovement.from_shift_id` with `covers_payment_ids`,
    `table_cash.is_cross_receipt`) and the corrections that point at them, with their flags.
    What a close of that shift left with her is read with them (`left_cash.left_by_close`): a
    receipt of that cash above it, or such a receipt that takes it below what was already
    received, is `duplicate_hand_in`. `merge_push` adds the push's own as it merges them."""

    corrected: Mapping[UUID, CashMovement] = field(default_factory=dict)
    """#1524: the stored movements the push's corrections point at (`corrects_id`), by id, as the
    server holds them (with their flags): a correction of a receipt of another open shift's cash
    (`table_cash.is_cross_receipt`) that names a shift the server holds closed is a manager's.
    #1760: and, when a target is itself a correction, the movements its chain points at in turn
    (the real API loads `CHAIN_HOPS` links), so a correction of a payout through a chain is
    flagged `tip_amount_mismatch`. `merge_push` also looks among the stored and pushed
    movements it is given."""

    refused_cash: frozenset[UUID] = frozenset()
    """#1524: the push's cash movements the server refuses before writing (another location's,
    out of range). A correction pointing at one has no target the server holds, so it is a
    manager's, though the merge read the refused copy earlier in the push (security review)."""

    left_closes: Mapping[UUID, Shift] = field(default_factory=dict)
    """#1496: the closed shifts held once this push's shifts are merged, by id: what a receipt's
    closed shift left, even when that shift was closed in the same push (an offline device that
    closed it, opened the next and received the cash). `merge_push` sets it before the cash; the
    late-cash checks keep `closed_shifts`, the shifts closed before the push."""

    table_ids: Collection[UUID] | None = None
    """TM-850: every table of the location, archived ones too. An order on a table not here is
    stored and held `sync_conflict`. None: tables are not checked."""

    station_ids: Collection[UUID] | None = None
    """#1811: every station of the location, archived ones too (as `table_ids`: flags are worked
    out again on every push, so a move made before its station was archived holds nothing
    later). A dish moved with "Pasar a…" (`kitchen_moved`) to a station not here (another
    location's, unknown or not in its canonical spelling) is stored and the order held
    `sync_conflict`. None: not checked."""
    joined_tables: Mapping[UUID, tuple[UUID, dt.datetime]] | None = None
    """TM-1830 (proposed): the tables of the location another table's bill took in while that bill
    is still open, by table id: the bill that holds it and the instant of the join (the joined
    bill's `cancelled_at`; the earliest when two bills took the table). An open order opened on
    such a table after that instant, other than the holding bill, is stored and flagged
    `sync_conflict` (`joined_table.on_joined_table`). None: not checked."""

    business_date_of: Callable[[dt.datetime], dt.date] | None = None
    """The location's business date for an instant (see `business_date`). None: the device's
    business date is kept as sent."""

    closed_shifts: Mapping[UUID, Shift] = field(default_factory=dict)
    """Shifts that were closed on the server before this push, by id. `merge_push` adds the
    closed ones among the stored shifts it is given."""

    refund_shifts: Collection[UUID] | None = None
    """#1689 (proposed): shifts of the location the server holds, among those the dish refunds
    of the push's orders (and of their stored copies) name. `merge_push` adds the stored shifts
    it is given and the shifts the push merges. A readable refund naming a shift not here flags
    its order `sync_conflict` (`dish_refund.unknown_refund_shift`). None: not checked."""

    device_id: UUID
    """The device of the token, never the one the push names. A push or a PIN session of
    another device is rejected `wrong_device`."""

    proof_keys: Mapping[UUID, bytes] | Literal[Unchecked.pin_proofs]
    """For the device that is pushing: each person's proof key (`tamal_contracts.pin.proof_key`
    of that device's verifier key and that person's pin key). `UNCHECKED`: nobody's identity
    is checked and `identity_unverified` is never raised."""

    pin_holders: Collection[UUID] | None = None
    """TM-2264: the location's active people with a PIN as the server's records hold them,
    whether or not their key opens (a key that does not open leaves the person out of
    `proof_keys`, never out of here). Read only to decide that a closer allowing her own recount
    is the only one here with a PIN who may reopen (`recount_pin.alone_at_location`). None: not
    known, and such a recount is refused."""

    pin_sessions: Collection[PinSession] = ()
    """The PIN sessions of the pushing device that the server holds with a good proof.
    `merge_push` adds the ones the push itself brings."""

    pin_session_max: dt.timedelta = DEFAULT_PIN_SESSION_MAX

    server_made: bool = False
    """#879: the facts being merged are the server's own (`server_facts.merge_server_facts` sets
    it), not a device's push: a `qr` payment, a `qr_checkout_*` event or a reversal of a `qr`
    payment that is new is then no device's doing and raises no `permission_missing`."""

    def __post_init__(self) -> None:
        # The types already say so; this catches a caller that passes None past them.
        if not isinstance(self.device_id, UUID):
            raise TypeError("PushContext.device_id must be the token's device id")
        if not isinstance(self.proof_keys, Mapping) and self.proof_keys is not UNCHECKED:
            raise TypeError("PushContext.proof_keys must be the proof keys or UNCHECKED")


def business_date(at: dt.datetime, timezone: str, cutoff: dt.time) -> dt.date:
    """The business date of an instant: before the cutoff, a sale belongs to the day before."""
    local = at.astimezone(ZoneInfo(timezone))
    day = local.date()
    return day - dt.timedelta(days=1) if local.time() < cutoff else day
