"""The documents a POS device writes: orders, checks, payments, cash shifts.

A device owns nothing exclusively: two devices can touch the same order, and a device can be
offline for hours. So these documents are built to be merged (docs/tamal/03-api-contract.md
section 5), and the merge gives the same order whatever the order of arrival:
- Lines, payments, events and cash movements are added by id and never removed. What they
  are never changes.
- A void, a reversal or a correction is a new fact attached to the old one, not a deletion.
  When two devices attach one to the same thing, the earlier one stands.
- Every fact that can change after creation (the table, a discount, the check of a line, the
  split) has its own clock in `changed_at`: the last change of that fact wins, alone.
- Every fact says who did it (`by`), who authorized it (`authorized_by`) and when.
Amounts and check statuses are computed by the rules in `tamal_contracts.money`, on the device
and again on the server.
"""

import datetime as dt
from enum import StrEnum
from typing import Annotated, Final, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, JsonValue, field_validator, model_validator

from tamal_contracts.catalog import Allergen, MenuItemKind
from tamal_contracts.common import (
    MAX_CENTS,
    MAX_COUNT,
    NOT_BLANK,
    Cents,
    Code,
    Count,
    CountOrZero,
    Model,
    Name,
    NonNegativeCents,
    Pct,
    PositiveCents,
    Qty,
    Rate,
    Text,
)
from tamal_contracts.common import NoteText as Note

# What shows that the person in `authorized_by` typed their PIN for this one thing, on the
# device that wrote it (`tamal_contracts.pin.authorization_message`): an HMAC-SHA-256, in
# base64. The server checks it when the document arrives. Never blank; null when there is no
# authorizer. One spelling only (v0.30.1, #626): the 43rd letter's 2 spare bits are zero, as an
# encoder writes them, so no two strings are the same proof. The database's checks take the same
# one spelling since #655 (migration 20261214210000_pos_proof_one_spelling.sql).
Proof = Annotated[
    str,
    Field(
        min_length=44,
        max_length=44,
        pattern=r"^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$",
        description="HMAC-SHA-256 in base64: proof that a PIN was typed.",
    ),
]

# #1618: the most checks one dish can be shared by (the tablet splits a bill in 20 at most).
MAX_SHARE_CHECKS = 20

KITCHEN_LEAD_MINUTES = 15
"""Since v0.160.0 (#1649, proposed, recommended default "para-cuando"): how long before a take-out's
pickup its dishes reach the kitchen (`Order.pickup_due_at` less this). The one place it is set:
the tablet reads the same number (`apps/app/src/local/pickup.ts`, held to it by the vectors)."""

COVERS_MAX = 500
"""Since v0.93.0 (#1475): the most payments one waiter's receipt names
(`CashMovement.covers_payment_ids`); a device that holds more writes several receipts."""


OrderName = Annotated[
    str,
    Field(
        min_length=1,
        max_length=40,
        pattern=NOT_BLANK,
        description="Not empty and not only spaces; up to 40 characters.",
    ),
]


class OrderChannel(StrEnum):
    dine_in = "dine_in"
    takeout = "takeout"
    counter = "counter"  # quick sale with no table (bakery, bar)
    delivery = "delivery"


class OrderStatus(StrEnum):
    open = "open"
    closed = "closed"  # fully paid
    cancelled = "cancelled"


class SplitMode(StrEnum):
    none = "none"  # one check
    by_item = "by_item"  # each line belongs to a check
    equal = "equal"  # the order total is divided in N equal checks
    # Since v0.75.0 (#1289, proposed): a line with a seat belongs to its `check_id`; a line with
    # no seat is shared by all the checks of the split (its total, tax and discount divided
    # evenly, the extra centavo to the first checks).
    by_seat = "by_seat"


class DiscountKind(StrEnum):
    percent = "percent"
    amount = "amount"
    courtesy = "courtesy"  # free: a 100 % discount with a mandatory reason


class DiscountScope(StrEnum):
    """TM-2277 ("descuento-grupo"): which lines a percent off the whole order covers. A line's
    group is its `OrderLine.kind`: `drink` is a drink, any other kind is food."""

    food = "food"  # "Solo comida"
    drinks = "drinks"  # "Solo bebidas"


class PaymentMethod(StrEnum):
    cash = "cash"
    card = "card"  # charged on the bank's terminal; we record it
    transfer = "transfer"
    voucher = "voucher"
    other = "other"
    # Since v0.47.0 (#870, proposed): paid by the guest on the provider's hosted page (pay at the
    # table, contract section 9). Only the server makes one (section 5.10). Not cash.
    # TODO: #871 add `qr` to the database's `app.payment_method`, and the two QR event kinds to
    # `app.order_event_kind`, before any location turns QR on.
    qr = "qr"


class CheckStatus(StrEnum):
    open = "open"
    paid = "paid"


class FiscalStatus(StrEnum):
    none = "none"
    requested = "requested"
    stamped = "stamped"
    in_global = "in_global"


class Discount(Model):
    """On one line or on the whole order. Per-check discounts are line discounts on its lines."""

    kind: DiscountKind
    percent: Pct | None = Field(
        default=None, description="Only for kind = percent. 0 < percent <= 100."
    )
    amount: PositiveCents | None = Field(default=None, description="Only for kind = amount.")
    qty: Count | None = Field(
        default=None,
        description='Since v0.181.0 (#1744, proposed, recommended default "cortesia-por-plato"): '
        "only for kind = courtesy on a line: how many of the line's units it makes free (1 of 2 "
        "Gringas sent back cold). Null (or left out, from an older device): all of them, as "
        "before. It takes `qty` units' even share of the line's gross (money rule 4: "
        "`split_evenly`, the first units take the leftover centavo); a line with no more units "
        "than that, or whose quantity is not a whole number, is made free whole. A tablet "
        "never puts it on a line sold by weight. It means nothing on the order's discount. The "
        "manager's proof signs it (section 5.7).",
    )
    cap: NonNegativeCents | None = Field(
        default=None,
        description='Since TM-2111 (proposed, recommended default "tope-descuento", waiter loop '
        "r118): only for kind = percent: the most it takes off, in centavos (section 4 rule 5). A "
        "tablet sets it when a manager's PIN allows a percent off the whole order: the pesos the "
        "PIN sheet showed, the percent of the dishes that counted then. Dishes added later never "
        "take it past the cap; a new PIN gives a new cap. Null (or left out, from an older "
        "device): no cap, as before. The manager's proof signs it (section 5.7).",
    )
    scope: DiscountScope | None = Field(
        default=None,
        description='Since TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155): only '
        'for kind = percent on the order: the lines it covers, "Solo comida" (`food`: lines whose '
        '`kind` is set and is not `drink`) or "Solo bebidas" (`drinks`: lines whose `kind` is '
        "`drink`). The percent comes off those lines alone, rounded once, and is shared over "
        "them alone (section 4 rule 5); a cap holds it as usual. Null (or left out, from an "
        "older device): every line, as before. A line's discount never carries one. The "
        "manager's proof signs it (section 5.7).",
    )
    reason_code: Code
    note: Note | None = None
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    authorization_proof: Proof | None = None

    @model_validator(mode="after")
    def _value_matches_kind(self) -> Self:
        if self.kind is DiscountKind.percent:
            if self.percent is None or self.amount is not None:
                raise ValueError("a percent discount needs `percent` and no `amount`")
            if not 0 < self.percent <= 100:
                raise ValueError("percent must be above 0 and at most 100")
        elif self.kind is DiscountKind.amount:
            if self.amount is None or self.percent is not None:
                raise ValueError("an amount discount needs `amount` and no `percent`")
        elif self.percent is not None or self.amount is not None:
            raise ValueError("a courtesy carries neither `percent` nor `amount`")
        if self.qty is not None and self.kind is not DiscountKind.courtesy:
            raise ValueError("only a courtesy carries `qty`")
        if self.cap is not None and self.kind is not DiscountKind.percent:
            raise ValueError("only a percent carries a cap")
        if self.scope is not None and self.kind is not DiscountKind.percent:
            raise ValueError("only a percent carries a scope")
        return self


class LineModifier(Model):
    """A chosen option, copied onto the line so the sale survives later menu edits."""

    group_id: UUID
    option_id: UUID
    name: Text
    price_delta: Cents = 0
    qty: Count = Field(default=1, description="How many times the option was taken.")
    station_id: UUID | None = Field(
        default=None,
        description="Since v0.171.0 (#1725, proposed, recommended default "
        '"combo-por-estacion"): the station this part of the dish goes to, copied from '
        "`ModifierOption.station_id` when the line was sold, only when it is another than the "
        "station the line goes to on that device (its own when the device knows it, else the "
        "first kitchen station). Null: the part goes with the line, as before. Each station a "
        "line's options name gets its own `sent` event naming the line, and its ticket shows "
        "the line's name with only those options (the line's own station shows the rest). A "
        "`kitchen_ready` or `line_remade` whose `data.station_id` is one of these stations is "
        "about that part only; one with any other station is about the line's own part. The "
        "line is ready once every part is (`tamal_pos_core.kitchen_ready_lines`). Part of what "
        "the line is: fixed. The price, IVA and money of the line do not change.",
    )


class LineVoid(Model):
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    authorization_proof: Proof | None = None
    reason_code: Code
    note: Note | None = None
    was_prepared: bool = Field(
        description="True: the kitchen already made it, so inventory counts it as waste. "
        "Since v0.28.3 (#612): always false for a void a table merge makes (dated exactly at "
        "the order's `merged_out` event); the server stores it so whatever was sent."
    )
    quick: bool = Field(
        default=False,
        description='Since TM-2049 (#2049, proposed, recommended default "anulacion-rapida"): '
        "the waiter who sent the dish took it back seconds after Enviar, before the kitchen or "
        'bar started it, with no manager\'s PIN and no "¿Ya se preparó?" (`was_prepared` '
        "false, `authorized_by` null). The device's word: the server exempts it from "
        "`pos.void` only when its own rule holds (section 5.1 rule 2h, "
        "`tamal_pos_core.quick_void`); otherwise it is stored and flagged `permission_missing`, "
        "never refused. Part of the void: set once with it. False (or absent, an older "
        "device): an ordinary void.",
    )


class LinePriceApproval(Model):
    """Since v0.38.0 (#750, proposed): a manager allowed this line's open price under the dish's
    floor (`MenuItem.min_price`, or the 1 peso floor). The manager typed their PIN on the device
    for this one line and price (`tamal_contracts.pin.price_authorization_message`, message
    version v2 since v0.39.0, #791, proposed: the line's id, `at` and the line's `price`); the
    server checks the proof like a void's. Set once with the line
    and fixed like its price. `by` is the line's `created_by`.

    Since #1930 (proposed): also a manager's allowance of a dish not on the menu
    (`MenuItem.off_menu`) above `Location.off_menu_pin_above` a unit, with the same message."""

    at: AwareDatetime
    authorized_by: UUID
    authorization_proof: Proof
    server_verified: bool = Field(
        default=False,
        description="Since v0.42.0 (#796, proposed): the server checked this approval's proof "
        "(and that its person may discount) when it first received the line. The server's, like "
        "`flags`: a device never sets it, and what a push brings is ignored. Set once with the "
        "line; it lets another device's later push check the line again without checking a "
        "proof made with the first device's key.",
    )


class LineAmounts(Model):
    gross: NonNegativeCents = Field(description="qty x (unit price + modifiers), with IVA.")
    discount: NonNegativeCents = Field(description="Line discount + its share of the order's.")
    net: NonNegativeCents = Field(description="gross - discount, with IVA. 0 when voided.")
    tax: NonNegativeCents = Field(description="The IVA inside `net`.")


class LineChangedAt(Model):
    """The clocks of a line: when each fact that can change was last changed, by the clock of
    the device that changed it. Empty means "as created". The later change wins, fact by fact."""

    check: AwareDatetime | None = Field(default=None, description="Clock of `check_id`.")
    discount: AwareDatetime | None = Field(
        default=None, description="Clock of `discount`. Set it too when removing the discount."
    )
    hold: AwareDatetime | None = Field(
        default=None,
        description="Since v0.166.0 (#1714): clock of `held`. Set it too when releasing the hold.",
    )


class LineAllergy(Model):
    """Since v0.109.0 (#1547, proposed): the guest who eats this dish has an allergy, marked with
    the note sheet's "Alergia" chips. Part of what the line is: set once with the line and fixed
    like its note (a dish nobody sent yet is changed by a line that replaces it; a sent one is
    voided and ordered again). The kitchen ticket and the Cocina screen show it apart from the
    note. Neither field set reads as `other`: an allergy, which one in the note."""

    allergens: list[Allergen] = Field(
        default=[],
        max_length=len(Allergen),
        description="The allergens of the fixed list it is about (the dish's own, picked by the "
        "waiter), once each, in `Allergen` order.",
    )
    other: bool = Field(
        default=False,
        description='"Otra": an allergy the list does not have; the line\'s `note` says which. '
        'Since v0.222.0 (#1775, proposed): the kitchen bar names it with the note ("ALERGIA: '
        'FRESA"), and the note is not repeated under it.',
    )

    @field_validator("allergens")
    @classmethod
    def _once_in_order(cls, value: list[Allergen]) -> list[Allergen]:
        chosen = set(value)
        return [a for a in Allergen if a in chosen]


class OrderLine(Model):
    """One thing sold. What it is (item, quantity, price, modifiers, note, seat) never changes
    after creation. To change a line nobody sent yet, add another that names it
    (`replaces_line_id`); to change one a station received, void it and add another."""

    id: UUID
    menu_item_id: UUID
    name: Text = Field(description="The item's name when it was sold.")
    kind: MenuItemKind | None = Field(
        default=None,
        description='Since TM-2277 ("descuento-grupo"): the item\'s kind when it was sold '
        "(`MenuItem.kind`), which puts the line in a group for a percent off the whole order "
        "(`Discount.scope`: `drink` is a drink, any other kind is food). Null (or left out, "
        "from an older device): in neither group. Set once; the server checks it against the "
        "menu when it first receives the line, like its price (`price_changed`).",
    )
    short_name: str | None = Field(
        default=None,
        max_length=24,
        pattern=NOT_BLANK,
        description="The item's short name when it was sold (`MenuItem.short_name`): what a "
        "kitchen ticket prints. None: the ticket prints `name`.",
    )
    qty: Qty = Field(description="Above 0. Decimal for items sold by weight.")
    sold_by_weight: bool | None = Field(
        default=None,
        description="Since v0.36.0 (#760, proposed): whether the item was sold by weight when "
        "the line was created (`MenuItem.sold_by_weight`): true, `qty` is kilos, also a whole "
        "number the server wrote back as '2'; false, a count. Set once on the device and fixed "
        "like the name and price. Absent or null (a line from before v0.36.0): unknown, read "
        "it as a weight when the menu says the item is sold by weight, else as a count.",
    )
    price: NonNegativeCents = Field(description="With IVA, without modifiers.")
    price_approval: LinePriceApproval | None = Field(
        default=None,
        description="Since v0.38.0 (#750, proposed): the manager's approval of an open price "
        "under the dish's floor. Set once with the line. A line under the floor with a proven "
        "approval is stored without `price_changed`; without one (or with one the server cannot "
        "prove: `identity_unverified`) it is held as before. Never refuses the sale.",
    )
    tax_rate: Rate
    modifiers: list[LineModifier] = []
    note: Note | None = None
    allergy: LineAllergy | None = Field(
        default=None,
        description="Since v0.109.0 (#1547, proposed): the dish is for a guest with an allergy. "
        "Set once with the line and fixed like the note. Absent or null: none marked (an older "
        "device cannot mark one; its note may still say it).",
    )
    seat: Count | None = None
    check_id: UUID
    share_check_ids: list[UUID] = Field(
        default=[],
        max_length=MAX_SHARE_CHECKS,
        description="Since v0.131.0 (#1618, proposed): the checks that share this dish in equal "
        "parts (a botana two guests split), 2 to 20, `check_id` among them; each pays its part of "
        "the dish's total, IVA and discount, the checks taken by `seq` and the first taking the "
        "leftover centavos (money rule 9). Since v0.163.0 (#1695, proposed): the dishes that "
        "exactly the same checks share are one pool, divided once (seats grouped by 'Juntar "
        "cuentas' pay equal parts to the centavo). Empty: the dish is on `check_id` alone. Read "
        "in every "
        "split but an equal one (where every check shares everything). Part of the line's "
        "`check` fact: it changes with `check_id`, under the clock `changed_at.check`. Each id "
        "once; the server keeps them in id order.",
    )
    station_id: UUID | None = None
    created_at: AwareDatetime
    created_by: UUID
    device_id: UUID
    sent_at: AwareDatetime | None = Field(
        default=None, description="When it was sent to its station. The earliest one stands."
    )
    held: bool = Field(
        default=False,
        description='Since v0.166.0 (#1714, proposed, recommended default "en-espera"): the '
        'waiter holds this dish back to send it later ("En espera": the main course after the '
        "starters). It can change: it has its own clock, `changed_at.hold`, the later change "
        "wins. It means something only while the line is unsent and counts (not voided, not "
        "superseded): once `sent_at` is set it holds nothing (`tamal_pos_core.line_hold`). The "
        "kitchen never sees a held dish until it is sent. A device's plain Enviar leaves it out; "
        '"Enviar en espera" sends it. False (or absent, from an older device): not held.',
    )
    round_id: UUID | None = Field(
        default=None,
        description="Since v0.64.0 (#1261, proposed): the round this line went out in. The "
        'device makes one id per "Enviar" and stamps it, with `sent_at`, on every line that '
        "tap sends (every station). Set once and travels with `sent_at`: the earliest `sent_at` "
        'stands, and its round id with it (the same instant: the smaller id). "Repetir" and '
        "the round headers group by it. Absent or null (a line from before, or sent by an older "
        "device): the app groups it by the time of `sent_at`, as before.",
    )
    void: LineVoid | None = Field(default=None, description="The earliest one stands.")
    replaces_line_id: UUID | None = Field(
        default=None,
        description="The line this one was made to replace (another quantity, other options): "
        "how a line that was not sent yet is changed. Part of what the line is: fixed.",
    )
    superseded_by: UUID | None = Field(
        default=None,
        description="Computed, like the amounts: the line that counts in this one's place, "
        "when lines replaced one another. A superseded line counts for nothing, like a "
        "voided one, and is not sent to a station.",
    )
    discount: Discount | None = None
    changed_at: LineChangedAt = LineChangedAt()
    amounts: LineAmounts

    @model_validator(mode="after")
    def _positive_qty(self) -> Self:
        if self.qty <= 0:
            raise ValueError("qty must be above 0; to remove a line, void it")
        return self

    @model_validator(mode="after")
    def _no_group_on_a_dish(self) -> Self:
        # TM-2277: a group of lines ("Solo comida") is for the order's discount alone, as the
        # tablet's rules refuse it on a dish.
        if self.discount is not None and self.discount.scope is not None:
            raise ValueError("a line's discount carries no scope")
        return self

    @field_validator("share_check_ids")
    @classmethod
    def _shares_in_id_order(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("a check shares a dish once")
        return sorted(value)

    @model_validator(mode="after")
    def _shared_by_two_or_more(self) -> Self:
        # #1618: one check is no share, and the dish's own check is one of those that share it.
        if self.share_check_ids and (
            len(self.share_check_ids) < 2 or self.check_id not in self.share_check_ids
        ):
            raise ValueError("a shared dish has two or more checks, its `check_id` among them")
        return self

    @model_validator(mode="after")
    def _unit_is_an_amount(self) -> Self:
        # What one unit costs is centavos too. Bounded, qty x unit stays far inside the digits
        # the money rules compute with, whatever the quantity.
        unit = self.price + sum(m.price_delta * m.qty for m in self.modifiers)
        if abs(unit) > MAX_CENTS:
            raise ValueError("price plus the modifiers must stay within 2^53 - 1 centavos")
        return self


class Totals(Model):
    gross: NonNegativeCents = Field(
        description="total + discount: what it would cost with no discount, with IVA. The "
        "sum of the gross of its lines that are not voided."
    )
    subtotal: NonNegativeCents = Field(description="total - tax: the amount without IVA.")
    discount: NonNegativeCents
    tax: NonNegativeCents
    total: NonNegativeCents = Field(description="What the customer owes, with IVA, without tip.")
    tip: NonNegativeCents = Field(
        description="Sum of the tips of its payments, at most 2^53 - 1 (#972). Not a sale."
    )
    paid: NonNegativeCents = Field(
        description="Sum of its payments, without tips, at most 2^53 - 1 (#972)."
    )
    due: Cents = Field(description="total - paid.")


class EqualPart(Model):
    part: Count
    parts: int = Field(strict=True, ge=2, le=MAX_COUNT)

    @model_validator(mode="after")
    def _part_in_range(self) -> Self:
        if self.part > self.parts:
            raise ValueError("part cannot be above parts")
        return self


class Check(Model):
    """One bill. Every order has at least one. The checks of an order and their numbers are
    one fact, the split: it changes whole, with the clock `Order.changed_at.split`."""

    id: UUID
    seq: Count = Field(description="1, 2, 3... as printed: 'Cuenta 2'. Unique in the order.")
    label: Text | None = Field(default=None, description="Fixed when the check is created.")
    equal_part: EqualPart | None = Field(
        default=None,
        description="Only when the order is split equal: its position by `seq`, and how many "
        "checks the order has.",
    )
    in_split: bool = Field(
        default=True,
        description="False: the split of the order no longer includes this check, but a line, "
        "a payment or an invoice still points at it, so it stays until nothing does. Set by "
        "the server; send it back as it came.",
    )
    status: CheckStatus = Field(
        description="Computed like the amounts: paid when it has a payment and nothing is due."
    )
    fiscal_status: FiscalStatus = Field(
        default=FiscalStatus.none,
        description="Only moves forward: none, requested, in_global, stamped.",
    )
    totals: Totals


class PaymentReversal(Model):
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    authorization_proof: Proof | None = None
    reason_code: Code
    note: Note | None = None
    device_id: UUID | None = Field(
        default=None,
        description="Since v0.93.0 (#1485, proposed): the device the reversal was made on. Set "
        "by the server: a reversal it does not hold yet gets the device whose push brought it, "
        "whatever was sent. Part of the reversal, so set once with it. Since #1824 (proposed) it "
        "no longer decides where a waiter's cash at the table (`Payment.at_table`) "
        "went back from: one no receipt covers went back from her hand, one received from the "
        "drawer that received it (section 5.5). Null: a reversal from before v0.93.0. Since "
        "v0.108.0 (#1560, proposed): once "
        "the server holds a reversal, its stamp (a null one too) stays even when a later push "
        "brings a different reversal of the payment with an earlier `at` that replaces it; "
        "such a reversal from another device than the stamped one (any, for a null stamp; "
        "since #1829, any, its own included, when either is a `change_method` "
        "reversal) flags the order `totals_mismatch`.",
    )


class TipApproval(Model):
    """Since v0.46.0 (#858, proposed): a manager allowed this payment's big tip (the live tips
    of its check over `tamal_contracts.money.BIG_TIP_PCT` percent of the check's total). The
    manager typed their PIN on the device for this payment and tip
    (`tamal_contracts.pin.tip_authorization_message`, at the payment's `created_at`); the server
    checks the proof like a void's, and the person needs `pos.discount`. Set once with the
    payment. The server never refuses a payment for it: without a valid one it stores it and
    flags `permission_missing` or `identity_unverified`."""

    authorized_by: UUID
    authorization_proof: Proof


class Payment(Model):
    """Money received for one check. Never edited: a mistake is fixed with a reversal."""

    id: UUID
    check_id: UUID
    shift_id: UUID
    method: PaymentMethod
    amount: PositiveCents = Field(description="Applied to the check. Does not include the tip.")
    tip: NonNegativeCents = 0
    tip_approval: TipApproval | None = Field(
        default=None, description="Since v0.46.0 (#858): a manager's PIN for a big tip."
    )
    tendered: PositiveCents | None = Field(
        default=None, description="Cash handed over (amount + tip + change)."
    )
    change: NonNegativeCents | None = None
    reference: str | None = Field(
        default=None,
        max_length=40,
        pattern=NOT_BLANK,
        description="Card last digits, transfer ref.",
    )
    terminal_id: UUID | None = Field(
        default=None,
        description="Since v0.78.0 (#1399, proposed): the card terminal the cashier said was "
        "used (`PosSettings.card_terminals`). Only for a card payment, and only asked when the "
        "branch has two or more terminals in use that day. Never refuses a sale: an unknown or "
        "ended terminal is stored and the payment is counted as if it had none.",
    )
    at_table: bool = Field(
        default=False,
        description="Since v0.89.0 (#1449, proposed): a waiter took this cash at the table "
        "(`Location.waiters_collect`). It belongs to the shift's cashier only once the waiter "
        "hands it over: until a `cash_in` with `from_staff_id` receives it, it is in no "
        "`expected_cash` and no shortage (section 5.5). Set once, by the device; only for cash. "
        "The server keeps it only on a payment of a waiter of a location whose waiters "
        "collect, else stores the payment as plain drawer cash.",
    )
    replaces_payment_id: UUID | None = Field(
        default=None,
        description="Since #1829 (proposed, recommended default "
        '"cambiar-forma-de-pago"): this payment replaces that one in a "Cambiar forma de pago" '
        "on a closed bill, which is never reopened. The tablet writes both facts: the replaced "
        "payment's `reversal` (`reason_code` `change_method`, a manager in `authorized_by` with "
        "the PIN proof; its `at` is when it changed) and this payment, of the same check, "
        "`amount`, `tip` and `shift_id`, another method, `created_at` the replaced payment's "
        "own (to the millisecond: the guest paid then) and `created_by` the reversal's `by`. "
        "Such a whole change is no payment reversed while the order stood closed "
        "(`sync_conflict`); anything short of it still is (section 5.19). Set once with the "
        "payment. Null: a payment that replaces none.",
    )
    created_at: AwareDatetime
    created_by: UUID
    device_id: UUID
    reversal: PaymentReversal | None = Field(default=None, description="The earliest one stands.")

    @model_validator(mode="after")
    def _cash_adds_up(self) -> Self:
        if self.tendered is not None:
            change = self.change or 0
            if self.tendered != self.amount + self.tip + change:
                raise ValueError("tendered must equal amount + tip + change")
        return self


class OrderEventKind(StrEnum):
    opened = "opened"
    sent = "sent"
    # `data`: `from_table_id`, `from_table_label`, `to_table_id`, `to_table_label`. Since v0.158.0
    # (#1693, proposed): an order with no table moved to one (a bar tab seated) has no `from_*`
    # table and `data.from_channel` (the channel it had); every move to a table writes `channel`
    # `dine_in` with a new `changed_at.channel`. "Deshacer" of a seat has no `to_*` table and
    # `data.to_channel`. Its `by` needs `pos.sell`, no authorizer.
    table_changed = "table_changed"
    waiter_changed = "waiter_changed"
    split_changed = "split_changed"
    # Since v0.59.0 (#1271, proposed): both events' `data.automatic: true` marks a join the
    # tablet's own rule made; with the conditions of section 5.1 rule 2d it needs no manager's PIN.
    # another order was merged into this one. Since v0.81.0 (#1440, proposed): `data.copy_of`
    # lists `{copy, dish, line}`, what each copy is (client rule 17); stored as sent. Since
    # v0.82.0 (#1445, proposed) each entry also has `at`, when the version was born (rule 10).
    # Since v0.101.0 (#1447, proposed) one with `line_count` 0 and `data.carried_take_offs` moved
    # no dish: it carries take-offs that raced a fold (section 5.1 rule 2f).
    merged_in = "merged_in"
    merged_out = "merged_out"  # this order was merged into another and is now empty
    precheck_printed = "precheck_printed"
    # Since v0.241.0 (#1854, proposed, recommended default "cerrar-en-cero"): "Cerrar cuenta ·
    # $0.00" closes a bill its discounts or courtesies leave at $0.00 with no payment (open, a
    # line that counts, total 0, nothing due, no payment standing: `tamal_pos_core.zero_close`,
    # vectors `close_at_zero.json`). Its `closed` event's `data` is `{line_ids}`: the canonical
    # ids of the lines that counted when it closed. Its `by` needs `pos.pay` (stored and flagged
    # `permission_missing` without it). A bill stored closed with no payment standing that holds
    # a line that counts named by no such event (a dish another tablet added meanwhile), or whose
    # such events name more different lists than its reopenings plus one (once per cycle, never
    # a "Deshacer cobro"), is
    # `sync_conflict`.
    closed = "closed"
    receipt_printed = "receipt_printed"
    # What happened to a ticket on its way to paper. `data` says which one (section 5.6).
    print_failed = "print_failed"  # a ticket did not come out
    print_rerouted = "print_rerouted"  # it was printed on another printer than its own
    reprinted = "reprinted"  # a copy was printed on request
    # Since v0.57.0 (#1090, proposed): `data` is `{cycle}`, a whole number: the `reopen_count`
    # a reopening starts, or the one a cancel ends. The manager's PIN proof signs it (5.7).
    reopened = "reopened"
    # Since #1922 (proposed, "liberar-mesa"): a cancel the tablet made to free a table
    # whose bill came to nothing adds `released: true` to `data` (no `authorized_by`); one that
    # stands over a line another device added is flagged `sync_conflict` (5.2,
    # `tamal_pos_core.release`).
    cancelled = "cancelled"
    # Since v0.50.0 (#847, proposed): a person took a discount or courtesy off a dish or the
    # order. `by` and `at` say who and when (`at` is the removal's own clock, `changed_at`);
    # `data` is `{line_id, kind, percent, amount, reason_code}` of what was taken off: `line_id`
    # is the line's (left out: the order's), `percent` or `amount` only the one the discount had.
    # Since v0.181.0 (#1744): `qty` too, for a courtesy on some of the line's units.
    # A device writes it; the server stores it like any event.
    discount_removed = "discount_removed"
    # Since v0.47.0 (#870, proposed): a guest's QR checkout of a check started and ended. Only the
    # server writes them; `data` is `tamal_contracts.qr_pay.QrCheckoutStartedData` and
    # `QrCheckoutEndedData` (contract section 9).
    qr_checkout_started = "qr_checkout_started"
    qr_checkout_ended = "qr_checkout_ended"
    # Since v0.74.0 (TM-1407, proposed): a kitchen or bar screen marked dishes of a sent ticket
    # as ready ("Listo"). `data` is `{station_id, line_ids}`. Added like any event (union by id);
    # the Cocina screens of the location hide the lines it names. Since v0.80.0 (TM-1441,
    # proposed) its `by` needs `pos.kitchen`: stored and flagged `permission_missing` without.
    # Since v0.129.0 (#1597, proposed) `data.remake_ids` may list `line_remade` events of the
    # order: "Listo" on a REHACER ticket names the remake there, with `line_ids` empty.
    # Since v0.164.0 (#1712, proposed, recommended default): a cook marks one dish of a ticket
    # done with one tap; that `kitchen_ready` names only its line. The ticket leaves Cocina once
    # every dish of it is named by a counted one; the last dish's tap names what is left.
    kitchen_ready = "kitchen_ready"
    # Since v0.103.0 (#1543, proposed): a waiter tapped "Lista para servir" on a table's tile and
    # the dishes went to the table. `data` is `{line_ids}`. Added like any event (union by id); a
    # line is served from the earliest such event that names it (`tamal_pos_core.served_at`), and
    # nothing un-serves it. Its `by` needs `pos.sell`: stored and flagged `permission_missing`.
    # Since v0.149.0 (#1685, proposed): an optional `data.remake_ids` names the `line_remade`
    # events of the order whose REHACER it served (the REHACER still standing of a dish a remake
    # replaced). For the remake rule (`tamal_pos_core.replacements`) a counted `served` finishes
    # what it served like a counted `kitchen_ready`: each remake it names, and the first ticket
    # of each dish in `line_ids` it names no remake of; so a later remake is a dish of its own.
    served = "served"
    # Since v0.109.0 (#1547, proposed): a Cocina screen tapped "Revisado" on a ticket with a dish
    # marked "Alergia": the kitchen saw the allergy. `data` is `{station_id, line_ids}` (the
    # ticket's dishes with an allergy). Added like any event (union by id); a line is checked from
    # the earliest such event that names it (`tamal_pos_core.allergy_checked_at`) and nothing
    # un-checks it; the waiter's order shows "Revisado por cocina". Its `by` needs `pos.kitchen`,
    # like "Listo": stored and flagged `permission_missing` without it, never refused.
    # Since v0.222.0 (#1775, proposed): on an order with a table allergy (`table_allergy`) every
    # live dish of the ticket is named, and `data.table_allergy_ids` lists the `table_allergy`
    # events the cook saw. A line of such an order is checked only by an event whose
    # `table_allergy_ids` holds every `table_allergy` of the order, so a mark added after the
    # "Revisado" (on any device, in any order of arrival) reads unchecked again.
    allergy_checked = "allergy_checked"
    # Since v0.121.0 (#1580, proposed): a manager vouched for an event the server marked
    # `unproven` (an honest "Listo" that arrived late, say). `data` is `{event_id, cycle}`: the
    # marked event of this order, and the order's `reopen_count`, which the manager's PIN proof
    # signs like a cancel's (section 5.7). Its `authorized_by` needs `pos.void`, with the proof,
    # every time. Added like any event (union by id); the marked event keeps its mark, and a
    # `kitchen_ready`, `allergy_checked` or `served` so vouched counts again. A vouch the server
    # could not prove, or whose `authorized_by` lacks `pos.void` (or is missing), is stored,
    # flagged and marked `unproven` itself, so it vouches for nothing.
    event_vouched = "event_vouched"
    # Since v0.129.0 (#1597, proposed): "Rehacer" on a sent dish: the kitchen makes it again and
    # the bill does not change. `data` is `{line_id, station_id}`: the order's sent line remade
    # (the whole line) and the station whose ticket says REHACER; `note` is what changes ("Sin
    # cebolla"), `reason_code` an optional quick reason (`REMAKE_REASONS`). No manager's PIN: its
    # `by` needs `pos.sell` (stored and flagged `permission_missing` without it) and is proven
    # like any event (`unproven`, section 5.7). Added like any event (union by id); each one is a
    # remake. The corte counts it (`ShiftReport.remakes_count`) at the dish's recipe cost the
    # server wrote when it first stored it (`OrderEvent.waste_cost`). A Cocina screen shows it as
    # its own ticket, cleared by a `kitchen_ready` whose `data.remake_ids` names it.
    # Since v0.148.0 (#1673, proposed, recommended default): it replaces its dish's first ticket
    # while no counted `kitchen_ready` names the dish (struck on Cocina, not cooked). An optional
    # `data.replaces` names an earlier `line_remade` of the same dish (the newest REHACER the
    # device saw): then it replaces that REHACER instead, while no counted `kitchen_ready` names
    # it in `remake_ids`. Only a remake that counts (`unproven` unless vouched) replaces; a
    # pointer at anything else, or in a loop, replaces nothing. Nothing is rewritten and no clock
    # decides (`tamal_pos_core.replacements`, vectors `remake_replaces.json`); the corte counts
    # every remake once either way.
    line_remade = "line_remade"
    # Since v0.138.0 (#1658, proposed, recommended default): "Volver a cocina" on a ticket of
    # Cocina's "Listas": a "Listo" taken back. `data` is `{station_id, event_ids}`: the station
    # and the `kitchen_ready` events of the order it takes back (each id in its canonical form).
    # Added like any event (union by id); the "Listo" it names is never rewritten, it only stops
    # counting (`tamal_pos_core.kitchen_ready_lines`), so the ticket is back on Cocina and the
    # floor no longer reads it ready. A later "Listo" is a new event and counts. Its `by` needs
    # `pos.kitchen`, like "Listo": stored and flagged `permission_missing` without it, never
    # refused; it counts by "Listo"'s rule (`unproven` and the staff list): a marked one counts
    # once a counted `event_vouched` names it, though no screen offers that vouch yet (#1663).
    # Since v0.164.0 (#1712, proposed, recommended default): an optional `data.line_ids` takes
    # back only those dishes (each id in its canonical form) of the "Listo" events it names; the
    # rest of each, and its `remake_ids`, still count. Left out or null: the whole "Listo", as
    # before; not a list, or naming none of its lines: nothing. Each recall only subtracts, so
    # two screens taking back different dishes both stay back, in any order of arrival.
    kitchen_recalled = "kitchen_recalled"
    # Since v0.151.0 (#1679, proposed, recommended default "devolver-platillo"): "Devolver un
    # platillo" on a closed bill: dishes given back to the guest after paying, the money returned
    # on the payment's own method (a card on its terminal, cash from the drawer). `data` is
    # `DishRefundData`. The bill stays closed and its payments are never rewritten: the refund is
    # its own fact, added by id. Its `authorized_by` (a manager's PIN, proven like a cancel's with
    # `data.cycle`, section 5.7) needs `pos.void`, every time. The server never refuses one: a
    # refund that gives back more than is left on its payment or of its dishes, or whose `amount`
    # is not the rule's (`tamal_pos_core.dish_refund`), is stored and flags the order
    # `sync_conflict`. The kitchen's cost stays (no void); the corte lists it
    # (`ShiftReport.dish_refunds`).
    # Since v0.165.0 (#1689, proposed): the manager's proof signs the refund's money too
    # (`tamal_contracts.pin.dish_refund_authorization_message`: the payment, the drawer, the
    # dishes and their quantities, the amount, the tip and the reason), so a proof made for a
    # small refund never passes for a bigger one; a proof that does not check (the v3 event
    # message of an older tablet included) marks the event `unproven`, flags the order
    # `identity_unverified` and its corte row `unverified`. A refund whose `data.shift_id` is not
    # a shift of the order's location the server holds (or the push brings) flags the order
    # `sync_conflict`, worked out again on every push of it.
    dish_refunded = "dish_refunded"
    # Since v0.160.0 (#1649, proposed): "Mandar ya" on a take-out held for later (`pickup_at`):
    # its sent dishes go to the kitchen now, before the fire time. `data` is `{}`. No manager's
    # PIN: its `by` needs `pos.sell` (stored and flagged `permission_missing` without it). Added
    # like any event (union by id); the order is fired from the earliest one, and nothing holds it
    # again.
    kitchen_fired = "kitchen_fired"
    # Since v0.203.0 (#1810, proposed, recommended default "corregir-cambio", waiter loop r46):
    # "Corregir cambio" on a cash payment: the change the guest really got. `data` is
    # `ChangeFixData`. The payment is never rewritten: the correction is its own fact, added by
    # id. Per payment the one that counts is the latest by (`at`, id) of those that count
    # (`tamal_pos_core.change_fix`); it moves the payment's drawer by the payment's `change` less
    # `data.change_given`, and the corte lists it ("Cambio corregido"). With no `authorized_by`
    # its `by` must be the person who took the payment, holding `pos.cash_movement`, and the
    # server must not hold the payment's shift closed when the correction first arrives (the
    # server's clock, never the tablet's); otherwise an `authorized_by` holding `pos.reopen`
    # (a manager's PIN, proven like any event's, section 5.7). One that fails is stored, marked
    # `unproven`, counts in no drawer and flags the order `permission_missing`; never refused.
    change_corrected = "change_corrected"
    # Since v0.222.0 (#1775, proposed, recommended default, waiter loop r39): "Alergia en la mesa"
    # from the order's header: a guest of the table has an allergy, so every dish of the order,
    # sent or to be sent, shows it on the kitchen and bar tickets. `data` is `{allergens}` (codes
    # of `Allergen`; a code a newer device wrote is kept as written); `note` is what "Otra" is, as
    # typed (comma-separated parts). No manager's PIN: its `by` needs `pos.sell` (stored and
    # flagged `permission_missing` without it, never refused). Added like any event (union by id);
    # the table's allergy is every such event of the order put together
    # (`tamal_pos_core.table_allergy`), each one counting (flagged or `unproven` included: a mark
    # only adds caution), and nothing takes one off. Joining a bill into another carries its marks
    # onto the one that stays (a new event naming the same allergens and words).
    table_allergy = "table_allergy"
    # Since #1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"):
    # "Entregar" on a take-out paid before pickup: the bag went to the guest. `data` is `{}`. No
    # manager's PIN: its `by` needs `pos.sell` (stored and flagged `permission_missing` without
    # it, never refused). Added like any event (union by id) on the closed order, which is never
    # reopened for it; the order is handed over from the earliest one (set once) and nothing takes
    # it back (`tamal_pos_core.handed_out`): until then a closed take-out waits on Mesas
    # ("Para llevar"). Also since #1817: the `opened` event of a take-out made by "+ Agregar"
    # on such an order may carry `data.add_on_of`, that order's id in canonical form: a bill of
    # its own, paid on its own, that goes out with it. Stored as sent; only the tablet reads it.
    picked_up = "picked_up"
    # Since #1811 (contract note TM-1811, approved by ERMO 2026-12-27, "pasar-a-estacion",
    # waiter loop r47):
    # "Pasar a…" on a dish of a Cocina ticket: the dish goes to another station's screen and
    # printer (a drink whose menu slip said Cocina goes to Barra). `data` is
    # `{line_id, from_station_id, to_station_id}`, each id in its canonical form. Added like any
    # event (union by id); the line is never rewritten. The dish is at the `to_station_id` of its
    # latest move that counts (its own clock, `at` to the millisecond; the higher event id breaks
    # a tie), else where it was sent. A move counts by "Listo"'s rule (`unproven` and the staff
    # list), only for a sent line with no part at another station, and not once the dish was
    # ready where it was at the move's instant (a counted, not recalled `kitchen_ready` naming
    # it, dated at or before the move). Once moved, only a "Listo" of the station the dish is at
    # marks it ready (`tamal_pos_core.line_stations`, vectors `kitchen_moves.json`). Its `by`
    # needs `pos.kitchen` (else `permission_missing`), and a `to_station_id` that is not one of
    # the order's location's stations (archived ones count) flags the order `sync_conflict`;
    # never refused.
    kitchen_moved = "kitchen_moved"
    # Since TM-1994 (#1994, proposed, recommended default "fuga-gerente", waiter loop r98): "Se
    # fue sin pagar": the guest left and the rest of the bill was never paid. The device closes
    # the order (status `closed`, `closed_at`, a `closed` event) and adds this event at the same
    # instant. `data` is `{cycle, amount}`: the order's `reopen_count` and what the bill still
    # owed on that device (its `totals.due`, whole centavos above 0); the manager's PIN proof
    # signs both (`tamal_contracts.pin.walkout_authorization_message`, section 5.7). `note` is
    # optional. Its `authorized_by` needs `pos.void`, with the
    # proof, every time (`tamal_pos_core.event_proofs.MANAGER_EVENTS`); its `by` needs `pos.sell`.
    # Added like any event (union by id); nothing is rewritten and the server never refuses one.
    # The payments taken stay collected. The walkout amount is what the closed bill still owes
    # (`totals.due`), up to the signed `data.amount`, while a counted walkout of its current
    # cycle stands
    # (`tamal_pos_core.walkout`): it is no sale (the corte's `net_sales`, the day's sales and a
    # waiter's sales leave it out), the dishes stay cooked (no void, no waste), and the corte
    # lists it (`ShiftReport.walkout_items`). Nothing is charged to the waiter: the waiter is
    # named for the manager's information only. One the server marks `unproven` (no proof that
    # checks, no `authorized_by` with `pos.void`) counts for nothing until vouched: the bill
    # reads as closed with money due (`sync_conflict`). A closed bill whose `due` differs from
    # its walkout's `data.amount` (a dish or a payment added after it) is `sync_conflict` too.
    walked_out = "walked_out"


REMAKE_REASONS = ("cliente", "mal_hecho", "accidente")
"""Since v0.129.0 (#1597, proposed): the quick reasons the app offers for a remake
(`OrderEvent.reason_code` of a `line_remade`): the guest asked for it another way, it came out
wrong, it was dropped. Another code is stored as sent and printed as it is."""

CHANGE_EXTRAS_REASON: Final = "cambio_extras"
"""Since #1831 (proposed, recommended default "cambiar-extras"): the reason code of the
void "Cambiar extras" writes on a sent dish, next to the line of the same dish and quantity with
the new extras (section 5.21; `tamal_pos_core.voided_qty.change_of` finds that line by its facts,
not by this code). The corte lists such a void only when the price went down."""

REFUND_REASONS = ("no_llego", "calidad", "cobro_de_mas", "otro")
"""Since v0.151.0 (#1679, proposed): the reasons the app offers for a dish refund
(`OrderEvent.reason_code` of a `dish_refunded`): it never came to the table, a quality problem,
it was charged too much, another reason. Another code is stored as sent and printed as it is."""

DISH_REFUND_ITEMS_MAX = 50
"""#1679: the most dishes one refund names."""


class RefundItem(Model):
    """One dish of a refund: the line and how much of it."""

    line_id: UUID
    qty: Qty = Field(
        gt=0,
        description="Above 0: whole units of a line sold by the unit; the whole line's `qty` "
        "for one sold by weight or with a fractional quantity.",
    )


class DishRefundData(Model):
    """Since v0.151.0 (#1679, proposed): the `data` of a `dish_refunded` event."""

    payment_id: UUID = Field(description="The order's payment the money goes back on.")
    shift_id: UUID = Field(
        description="The drawer the refund is paid from: the shift open on the refunding "
        "register, as a payment names its shift (one dated after that shift's close moves to "
        "the register's next drawer, `shifts.drawer_of`'s rule)."
    )
    items: list[RefundItem] = Field(min_length=1, max_length=DISH_REFUND_ITEMS_MAX)
    amount: NonNegativeCents = Field(
        description="The dishes' price with their IVA, less their share of every discount, as "
        "the device worked it out (`tamal_pos_core.dish_refund.refund_amount`): each line's "
        "`amounts.net` shared by unit with the leftover centavos to its first units "
        "(`money.split_evenly`), in the order of the line's refunds by (`at`, id). What the "
        "cashier gave back: the corte counts this one; one the rule does not give is flagged."
    )
    tip: NonNegativeCents = Field(
        default=0,
        description="The payment's tip given back too: 0 (the default, the tip stays) or all "
        "of it. A tip a standing payout already paid stays paid (#1592's rule).",
    )
    cycle: CountOrZero = Field(
        description="The order's `reopen_count` when it was made; the manager's proof signs it."
    )
    whole_bill_id: UUID | None = Field(
        default=None,
        description='Since v0.211.0 (#1851, proposed, "devolver-toda"): the "Devolver toda la '
        'cuenta" this refund is part of. One such refund writes one `dish_refunded` per payment '
        "with money left, all with this id, the same `items` (every dish left) and the same "
        "`at`; each gives back its own payment's part (`amount`) and its whole tip. The rule "
        "reads them as one refund (`tamal_pos_core.dish_refund.work_out`): the dishes are taken "
        "once, their worth is the sum of the parts' `amount`, and if one part is over they all "
        "are. The manager's proof of each part signs it. Null: a refund of its own.",
    )


class ChangeFixData(Model):
    """Since v0.203.0 (#1810, proposed): the `data` of a `change_corrected` event."""

    payment_id: UUID = Field(description="The order's cash payment whose change is corrected.")
    shift_id: UUID = Field(
        description="The drawer the change came out of: the payment's own `shift_id`. A "
        "correction naming another shift counts in no drawer (#1772's rule)."
    )
    change_given: NonNegativeCents = Field(
        description="The change the guest really got. The drawer holds the payment's `change` "
        "(0 when none) less this more than the payment says: $55.00 due and $5.00 given is "
        "$50.00 more in the drawer; $65.00 given is $10.00 less."
    )
    cycle: CountOrZero = Field(
        description="The order's `reopen_count` when it was made; a manager's proof signs it "
        "(`tamal_contracts.pin.change_fix_authorization_message`, with the payment, the shift "
        "and `change_given`)."
    )


class OrderEvent(Model):
    """The trail of an order. Append-only."""

    id: UUID
    kind: OrderEventKind
    at: AwareDatetime
    by: UUID
    authorized_by: UUID | None = None
    authorization_proof: Proof | None = None
    device_id: UUID
    reason_code: Code | None = None
    note: Note | None = None
    data: dict[str, JsonValue] = {}
    unproven: bool = Field(
        default=False,
        description="Since v0.117.0 (#1575, proposed): the server could not prove this event's "
        "person when it first received it: no PIN session of `by` on the device that pushed it "
        "(or no proof of its `authorized_by`; section 5.7). The server's, like `flags`: a device "
        "never sets it, and what a push brings is ignored. Set once with the event, never "
        "changed. A Cocina screen, the waiter's order and the floor's tile count no "
        "`kitchen_ready` or `allergy_checked` marked so: a modified tablet cannot pass a forged "
        "cook's id for the kitchen's. False on an event the device made and the server has not "
        "answered yet. Since v0.121.0 (#1580, proposed): a `served` marked so does not count "
        "either; any of the three counts again once an `event_vouched` of the order that is not "
        "marked names it; and an `event_vouched` whose `authorized_by` is missing or lacked "
        "`pos.void` when it arrived is marked too. Since v0.127.0 (#1602, proposed): so is a "
        "`waiter_changed` whose `by` is neither its `data.from` nor its `data.to`, when neither "
        "`by` nor `authorized_by` held `pos.reopen` as it arrived, or whose `at` is later than "
        "the server's clock as it arrived, past the clock skew tolerance; a marked hand-over "
        "counts toward who held the order (whose card tips are whose) only once an "
        "`event_vouched` of the order that is not marked names it. Since v0.165.0 (#1689, "
        "proposed): so is a `dish_refunded` whose `authorized_by` is missing or lacked `pos.void` "
        "when it arrived; a marked refund still counts as given (the money went) and its corte "
        "row says `unverified`.",
    )
    waste_cost: NonNegativeCents | None = Field(
        default=None,
        description="Since v0.129.0 (#1597, proposed): on a `line_remade`, what the dish thrown "
        "away cost: the remade line's dish at its recipe cost per portion (per kilo when sold by "
        "weight) on the order's business date, times the line's quantity, rounded once. The "
        "server's, like `unproven`: set once when the server first stores the event, never "
        "changed, and what a push brings is ignored. Null: the dish has no recipe cost, the "
        "event is no remake, or the server has not answered yet.",
    )


class SyncFlag(StrEnum):
    """Something a manager should look at. A flag never blocks a sale that already happened."""

    totals_mismatch = "totals_mismatch"  # device and server computed different amounts
    unknown_menu_item = "unknown_menu_item"
    unknown_staff = "unknown_staff"
    permission_missing = "permission_missing"  # done without the permission or an authorizer
    business_date_adjusted = "business_date_adjusted"
    shift_closed = "shift_closed"  # cash a closed shift's count could not have had
    clock_skew = "clock_skew"  # the device clock is far from the server's
    duplicate_folio = "duplicate_folio"  # another order of the location has this folio that day
    sync_conflict = "sync_conflict"  # devices disagreed: the merged order or shift needs a person
    identity_unverified = "identity_unverified"  # no proof that the person typed their PIN
    # Since v0.16 (#310): a line arrived at another price than the menu's on the order's business
    # date (or a fractional qty, or an option off the catalog). An `open_price` item skips the
    # price and quantity check only: under 1 peso (#746) or under its own `min_price` (#750),
    # another tax rate or an option off the
    # catalog still raises it. It stays and holds the sale until a person clears it.
    price_changed = "price_changed"
    # Since v0.45 (#862): a payment's `reference` held a card number or a CLABE (digits split by
    # spaces, dashes or neighbouring numbers included). The server stored the reference with those
    # digits masked (`*`, the last four may stay). It does not hold the sale.
    reference_redacted = "reference_redacted"
    # Since v0.52.0 (#903): a device made a `qr` payment, a `qr_checkout_*` event or a reversal of a
    # `qr` payment (only the server may, section 5.10). Set by the server, never read from a push,
    # and it stays with the order: while it is there the order is also `permission_missing`.
    device_qr_fact = "device_qr_fact"
    # Since v0.92.0 (#1474, proposed): a new payment the device marked `at_table` was stored as
    # plain drawer cash (not cash, or not taken by a waiter of a location whose waiters collect).
    # It tells the device its copy differs; the next pull brings the server's. Holds nothing.
    table_cash_cleared = "table_cash_cleared"
    # Since v0.95.0 (#1496, proposed): a receipt of the cash a closed shift left with a waiter
    # (`CashMovement.from_shift_id`) took what the receipts of that closed shift and waiter the
    # server held (or earlier in the same push) received above what the close left with her
    # (`ShiftClose.hand_ins_left`; nothing for a waiter it does not list or a closed shift of
    # another location): most often two drawers counting the same cash. It is stored and
    # counted; the drawer without the cash corrects its receipt. Set when it arrives, kept.
    # Holds nothing. Since v0.96.0 (#1502, proposed) a write-off of that cash
    # (`CashMovementKind.write_off`) counts as accounted for alongside the receipts: a write-off
    # after a receipt of the same cash, or a receipt after a write-off, is flagged the same way.
    duplicate_hand_in = "duplicate_hand_in"
    # Since v0.123.0 (#1591, proposed): three marks on a `tip_payout` (the drawer paying a waiter
    # her card tips), each set when it arrives and kept; none holds or refuses it (its cash
    # left). `tip_not_theirs`: it names a payment the server holds that is not a card tip of the
    # waiter it pays (another waiter's, another location's, not a card payment, no tip; since
    # v0.161.0, #1708, a transfer, voucher or `other` payment counts as a card one); that
    # tip stays owed to its own waiter whatever the flag (`CashMovement.covers_payment_ids`).
    # `tip_amount_mismatch`: its amount is below the tips of the payments it names that the
    # server holds, or, holding them all, is not their sum. `tip_paid_self`: the person who wrote
    # it is the waiter it pays, and no manager (`pos.reopen`) authorized it. A payout that
    # arrives before the server holds its payments gets neither of the first two; the tip it
    # names is still paid only to its own waiter. A second payout of a tip another standing
    # payout names (one not flagged `tip_not_theirs`) is `duplicate_hand_in`, whoever holds the
    # table now. Since v0.176.0, #1758 (proposed, "pago-sin-corregir"): `tip_amount_mismatch` also
    # marks a `correction` whose target the server holds is a payout (or such a correction); a
    # payout is never corrected, so any correction of one, flagged or not, is in no drawer.
    # Since v0.185.0, #1760 (proposed, "corrige-su-cajon"): through a whole chain of the
    # corrections the server holds as it arrives; and a correction counts in its drawer only when
    # its chain reaches a movement of that drawer other than a payout (money rule 14).
    tip_not_theirs = "tip_not_theirs"
    tip_amount_mismatch = "tip_amount_mismatch"
    tip_paid_self = "tip_paid_self"
    # Since v0.127.0 (#1602, proposed): the order has a table hand-over (`waiter_changed`) the
    # server does not count toward who held it: marked `unproven` (no PIN session of its maker, or
    # a maker who was neither its `from`, its `to` nor a manager) and not vouched for, or whose
    # `from` did not hold the order by the hand-overs counted before it (two tablets handing it
    # on at once, a forged one); or its `assigned_to` is not who the counted hand-overs leave
    # holding it (a reassign with no hand-over). Worked out from the document on every push, so it
    # goes when a manager's `event_vouched` makes the history whole. Holds nothing and refuses
    # nothing: card tips follow the counted hand-overs only (`CashMovement.covers_payment_ids`).
    hand_over_unverified = "hand_over_unverified"
    # Since v0.134.0 (#1626, proposed): a line reached the kitchen (`sent_at`) at or after the
    # instant the location marked its dish agotado (`menu_item_location.availability_changed_at`;
    # any send when the mark has no instant), as the server first learned it was sent: a tablet
    # offline, or one whose menu had not caught up. Stored as sent, never refused; it stays (a
    # dish that comes back does not clear it) and holds nothing. Shown to the kitchen (Cocina)
    # and managers, never to the waiter.
    sold_out_sent = "sold_out_sent"
    # Since #2170 (proposed, recommended default, waiter loop r134): a line held "En espera"
    # (`OrderLine.held`) that a closed bill did not settle. Either it was sent (`sent_at`) while
    # the order was closed: at or after a `closed` event (or `closed_at`) with no `reopened` event
    # between the two (an older tablet's close; the kitchen may cook for a table that left); or
    # the order is closed with it still on the bill, unsent (not voided, not superseded): the
    # guests paid for a dish nobody makes. A closed bill never sends a held dish (Cobrar asks
    # first: "Enviar y cobrar" or "Quitar y cobrar"). Stored as pushed, never refused; worked out
    # from the document on every push and holds nothing: a manager looks.
    held_on_closed_bill = "held_on_closed_bill"


class OrderChangedAt(Model):
    """The clocks of an order: when each fact that can change was last changed, by the clock
    of the device that changed it. Empty means "as created". The later change wins, fact by
    fact, so a device that never saw a change of table cannot undo it by changing the note."""

    table: AwareDatetime | None = Field(
        default=None, description="Clock of `table_id` and `table_label`."
    )
    guests: AwareDatetime | None = Field(default=None, description="Clock of `guests`.")
    assigned_to: AwareDatetime | None = Field(default=None, description="Clock of `assigned_to`.")
    note: AwareDatetime | None = Field(default=None, description="Clock of `note`.")
    name: AwareDatetime | None = Field(
        default=None, description="Clock of `name`. Set it too when clearing the name."
    )
    channel: AwareDatetime | None = Field(default=None, description="Clock of `channel`.")
    discount: AwareDatetime | None = Field(
        default=None, description="Clock of `discount`. Set it too when removing the discount."
    )
    pickup: AwareDatetime | None = Field(
        default=None,
        description="Since v0.160.0 (#1649): clock of `pickup_at`. Set it too when going back to "
        '"Ahora".',
    )
    split: AwareDatetime | None = Field(
        default=None,
        description="Clock of the split: `split_mode`, which checks are `in_split` and their "
        "`seq`.",
    )


class Order(Model):
    id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str = Field(
        min_length=1,
        max_length=20,
        pattern=NOT_BLANK,
        description="Human number, issued by the device: its prefix + a counter ('A-0042').",
    )
    channel: OrderChannel
    table_id: UUID | None = None
    table_label: Text | None = None
    guests: Count | None = None
    status: OrderStatus
    split_mode: SplitMode = SplitMode.none
    reopen_count: CountOrZero = 0
    opened_at: AwareDatetime
    opened_by: UUID
    assigned_to: UUID = Field(description="The waiter the order belongs to now.")
    device_id: UUID = Field(description="The device that opened it.")
    closed_at: AwareDatetime | None = Field(
        default=None, description="Required when closed. A reopened order may keep it."
    )
    cancelled_at: AwareDatetime | None = Field(default=None, description="Required when cancelled.")
    merged_into_order_id: UUID | None = None
    note: Note | None = None
    name: OrderName | None = Field(
        default=None,
        description="Since v0.60.0 (#1246): the optional name a waiter gives an order with no "
        "table (takeout, bar, 'Sin mesa'), up to 40 characters of free text typed by staff. Shown "
        "on the order's card, header, bill and kitchen ticket. It can change: it has its own "
        "clock, `changed_at.name`.",
    )
    pickup_at: AwareDatetime | None = Field(
        default=None,
        description='Since v0.160.0 (#1649, proposed, recommended default "para-cuando"): when '
        "the guest comes for a take-out ('¿Para cuándo?'), by the clock of the device that set "
        "it. Null: now (the dishes go to the kitchen when sent, as before). It can change: it "
        "has its own clock, `changed_at.pickup`. While it is set on a take-out (only a take-out "
        "is ever held), the sent dishes are held from "
        "the kitchen until `pickup_due_at` less `KITCHEN_LEAD_MINUTES` on the server's clock, "
        "or a `kitchen_fired` event (`tamal_pos_core.pickup.held_from_kitchen`).",
    )
    pickup_due_at: AwareDatetime | None = Field(
        default=None,
        description="Since v0.160.0 (#1649): the server's, ignored on push. `pickup_at` put on "
        "the server's clock: moved by how far the clock of the device whose push brought that "
        "`pickup_at` was from the server's at that push (`PushRequest.sent_at` against the "
        "receive time), worked out once when the server first holds that change and kept while "
        "it stands. Null: no `pickup_at`, or the server has not answered for it yet (a device "
        "that changes `pickup_at` writes null here): the dishes stay held until it has.",
    )
    discount: Discount | None = None
    changed_at: OrderChangedAt = OrderChangedAt()
    lines: list[OrderLine] = []
    checks: list[Check] = Field(min_length=1)
    payments: list[Payment] = []
    events: list[OrderEvent] = []
    totals: Totals
    updated_at: AwareDatetime = Field(
        description="Device clock at the last local change of anything in the order. It decides "
        "nothing in a merge: the clocks in `changed_at` do."
    )
    flags: list[SyncFlag] = Field(default=[], description="Set by the server; ignored on push.")

    @model_validator(mode="after")
    def _status_has_its_instant(self) -> Self:
        if self.status is OrderStatus.closed and self.closed_at is None:
            raise ValueError("a closed order needs `closed_at`")
        if self.status is OrderStatus.cancelled and self.cancelled_at is None:
            raise ValueError("a cancelled order needs `cancelled_at`")
        return self

    @model_validator(mode="after")
    def _references_are_local(self) -> Self:
        check_ids = {c.id for c in self.checks}
        if len(check_ids) != len(self.checks):
            raise ValueError("duplicate check id")
        if len({c.seq for c in self.checks}) != len(self.checks):
            raise ValueError("duplicate check seq")
        in_split = sum(1 for c in self.checks if c.in_split)
        if in_split == 0:
            raise ValueError("at least one check must be `in_split`")
        if self.split_mode is SplitMode.equal and in_split < 2:
            raise ValueError("an equal split needs at least two checks")
        if self.split_mode is SplitMode.by_seat and in_split < 2:
            raise ValueError("a by_seat split needs at least two checks in the split")
        for line in self.lines:
            if line.check_id not in check_ids or not check_ids.issuperset(line.share_check_ids):
                raise ValueError(f"line {line.id} points at a check that is not in the order")
        for payment in self.payments:
            if payment.check_id not in check_ids:
                raise ValueError(f"payment {payment.id} points at a check that is not in the order")
        if self.split_mode is SplitMode.equal:
            if any(c.equal_part is None for c in self.checks):
                raise ValueError("every check of an equal split needs `equal_part`")
            # The money rules divide by the number of checks, in `seq` order (money rule 10),
            # and the merge numbers them the same way.
            n = len(self.checks)
            ordered = sorted(self.checks, key=lambda c: c.seq)
            numbering = [(c.equal_part.part, c.equal_part.parts) for c in ordered if c.equal_part]
            if numbering != [(i, n) for i in range(1, n + 1)]:
                raise ValueError(
                    "an equal split in N parts has N checks numbered 1..N of N in `seq` order"
                )
        elif any(c.equal_part is not None for c in self.checks):
            raise ValueError("`equal_part` is only for split_mode = equal")
        return self


class OrderSummary(Model):
    """One row of the back-office order list."""

    id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str
    channel: OrderChannel
    table_label: str | None = None
    status: OrderStatus
    assigned_to: UUID
    opened_at: AwareDatetime
    closed_at: AwareDatetime | None = None
    total: NonNegativeCents
    tip: NonNegativeCents
    voided_lines: int
    has_discount: bool
    reopen_count: int
    flags: list[SyncFlag] = []


# Cash shifts ---------------------------------------------------------------------------------


class ShiftStatus(StrEnum):
    open = "open"
    closed = "closed"


class PinSession(Model):
    """A person entered with their PIN on a device. The device writes one each time, also
    with no network, and pushes it like any document: it is how the server can tell, when the
    work arrives, that the person in `by` was really at that device. Append-only."""

    id: UUID
    staff_id: UUID
    device_id: UUID
    started_at: AwareDatetime = Field(description="When the PIN was typed, by the device's clock.")
    proof: Proof = Field(
        description="Made at the moment the PIN is typed "
        "(`tamal_contracts.pin.session_message`). The device keeps neither the PIN nor "
        "anything it could make another proof with."
    )
    flags: list[SyncFlag] = Field(default=[], description="Set by the server; ignored on push.")


class DenominationCount(Model):
    denomination: PositiveCents = Field(description="50000 = a $500 bill.", examples=[50000])
    count: CountOrZero


class LeftPayment(Model):
    """Since v0.100.0 (#1521, proposed): one payment of a waiter's cash at the table a close
    lists (`HandInLeft.payments`), with what it is worth."""

    payment_id: UUID
    amount: PositiveCents = Field(description="Cash and tip, as the closing device counted it.")


class HandInLeft(Model):
    """Since v0.92.0 (#1474, proposed): cash one waiter still held at the table when a shift was
    closed: what its corte listed as "Por entregar" for her."""

    staff_id: UUID
    amount: PositiveCents = Field(description="Cash and tips she took less what was received.")
    payments: list[LeftPayment] | None = Field(
        default=None,
        max_length=COVERS_MAX,
        description="Since v0.100.0 (#1521, proposed): her cash at the table in the shift that "
        "the shift's own receipts did not cover, by payment, each with what it is worth: what "
        "she still held and what another open shift's drawer had received of it "
        "(`CashMovement.from_shift_id` with `covers_payment_ids`), as the closing device knew "
        "it. With `short` and `spare` it lets the server and every tablet work out what is "
        "left with her once such a receipt the closing device had not pulled arrives, or "
        "one is corrected (`tamal_pos_core.left_cash.left_pending`): the corte's "
        "`pending` again, from what the close recorded. Null: a close from before v0.100.0, "
        "or one that could not list them; `amount` is then what is left.",
    )
    short: NonNegativeCents = Field(
        default=0,
        description="Since v0.100.0 (#1521): what the shift's own receipts of her cash received "
        "below the payments they cover (still hers). Read only with `payments`.",
    )
    spare: NonNegativeCents = Field(
        default=0,
        description="Since v0.100.0 (#1521): what the shift's own receipts received above the "
        "payments they cover that may make up what another drawer's receipt fell short of. "
        "Read only with `payments`.",
    )

    @model_validator(mode="after")
    def _payments_once(self) -> Self:
        ids = [x.payment_id for x in self.payments or ()]
        if len(ids) != len(set(ids)):
            raise ValueError("a payment is listed once")
        return self


class ShiftClose(Model):
    at: AwareDatetime
    by: UUID
    counted: list[DenominationCount] = []
    counted_cash: NonNegativeCents
    expected_cash: Cents = Field(description="As the device computed it; the server recomputes.")
    difference: Cents = Field(description="counted_cash - expected_cash.")
    opening_float: NonNegativeCents | None = Field(
        default=None,
        description="Since v0.43 (#718): the opening float `expected_cash` was summed from, the "
        "one that stood on the device when it closed (a clearance it had pulled, else the "
        "shift's). Part of the close, so set once with it. A float a person clears after it "
        "moves the cash the shift was counted against by the float that stands minus this one. "
        "Null: a close from before v0.43; a tablet then takes a float cleared while the shift "
        "was open (`resolution.counted_cash` null) as already in `expected_cash`, and one "
        "cleared with a count as not.",
    )
    note: Note | None = Field(
        default=None,
        description='Since #1998 (proposed, "falta-motivo"): why the count differs '
        'from `expected_cash`, as the person who counted said it ("Cambio mal dado"). The app '
        "asks it when `difference` is not 0 and requires it past $100.00 either way. A closed "
        "shift whose standing close differs is a `cash_difference` alert (section 6) for who "
        "holds `reports.read`. A recount by the app keeps the close's note.",
    )
    hand_ins_left: list[HandInLeft] = Field(
        default=[],
        max_length=200,
        description="Since v0.92.0 (#1474, proposed): the cash each waiter still held at the "
        "table (`Payment.at_table`) when the device closed, as its corte listed it, one entry "
        "per person. Set once with the close. A close that leaves any is a manager's: when "
        "`by` does not hold `pos.reopen`, the shift is stored and flagged "
        '`permission_missing`. A waiter\'s "Mi turno" keeps showing it after the close, until a '
        "later shift receives it (`CashMovement.from_shift_id`, since v0.94.0). Empty: "
        "nothing left, or a close from before v0.92.0.",
    )
    recount_reason: Note | None = Field(
        default=None,
        description="Set on a recount: the person who closed the shift, or one who may "
        "reopen (`pos.reopen`: a manager), counted the drawer again after the close, and says "
        "why. A recount is a later close of the same shift; when "
        "it stands is contract 03 section 5.1 rule 6 (since v0.8; since v0.8.1 a recount by "
        "another person than the one who made the standing recount holds the shift).",
    )
    authorized_by: UUID | None = Field(
        default=None,
        description='Since v0.155.0 (#175, proposed, "recontar-pin"): on a recount by the '
        "person who closed the shift (the kept close's `by`), the manager who allowed it: "
        "someone else who may reopen (`pos.reopen`). The closer saw the expected cash and the "
        "difference, so their recount stands only with it and its `authorization_proof`; one "
        "without, or allowed by someone who may not reopen, is stored, held "
        "(`sync_conflict`) and flagged `permission_missing`, never applied. Since TM-2264 "
        '(proposed, "recuento-marcado"): the closer herself, when the server\'s staff records '
        "show no other active person of the location with a PIN who may reopen and she may "
        "reopen; the recount then stands and the corte says so. Allowed by herself otherwise, "
        "the shift is refused `needs_second_manager` and nothing of it is stored. Null: not a "
        "recount, a recount by a manager who did not close the shift, or one sent before "
        "v0.155.0.",
    )
    authorization_proof: Proof | None = Field(
        default=None,
        description="Since v0.155.0 (#175): the proof that `authorized_by` typed their PIN for "
        "this recount (`tamal_contracts.pin.recount_authorization_message`: the shift, `by`, "
        "`counted_cash` and `recount_reason`, at `at`, on the device that pushes it). One "
        "that does not check is stored, held and flagged `identity_unverified`.",
    )


class ShiftOpening(Model):
    """What opened a shift: the fields of `Shift` that are fixed at creation."""

    device_id: UUID
    opened_at: AwareDatetime
    opened_by: UUID
    opening_float: NonNegativeCents


class ShiftReceived(Model):
    """One opening or one close the server received for a shift (since v0.8, #293). Set by
    the server: who pushed it and when, so a person can see both values when two devices
    disagree. Exactly one of `opening` and `close`."""

    device_id: UUID | None = Field(
        description="The device whose push brought it. Null: received before v0.8, when the "
        "server did not keep who pushed a close."
    )
    received_at: AwareDatetime = Field(description="The server's clock when it arrived.")
    opening: ShiftOpening | None = None
    close: ShiftClose | None = None

    @model_validator(mode="after")
    def _one_value(self) -> Self:
        if (self.opening is None) == (self.close is None):
            raise ValueError("a received value is an opening or a close, exactly one")
        return self


class ShiftResolution(Model):
    """How a person cleared a shift's `sync_conflict` (contract 03 section 5.9, since v0.8):
    the float and the count that stand. Set by the server."""

    at: AwareDatetime = Field(description="The server's clock.")
    by: UUID = Field(description="The person's account (user id), not a staff id.")
    opening_float: NonNegativeCents
    counted_cash: NonNegativeCents | None = Field(
        description="Null: the shift was still open when it was cleared."
    )
    reason: Note | None = Field(
        default=None,
        description="Why, when the person entered an amount no device sent. Since v0.12 "
        "(#368) a later clearance that keeps a value this reason justified, with no new "
        "reason, keeps it.",
    )
    reason_by: UUID | None = Field(
        default=None,
        description="Since v0.13 (#417): the person's account (user id) who wrote `reason`, "
        "kept with it when a later clearance keeps it; `by` is only the latest person. Null "
        "exactly when `reason` is null.",
    )


SHIFT_RECEIVED_PER_DEVICE = 2
"""`Shift.received` keeps at most this many openings, and this many closes, from one device: its
first and its latest (the server's clock). A newer one replaces the latest, never the first nor
another device's, so a device that sends many values cannot push out another's. The number of
devices is bounded by the devices paired at the location. A replaced value still raised
`sync_conflict` when it arrived; sent again, it is new again."""


class Shift(Model):
    """One cashier's drawer from opening to count ('corte de caja')."""

    id: UUID
    location_id: UUID
    device_id: UUID
    business_date: dt.date
    opened_at: AwareDatetime
    opened_by: UUID
    opening_float: NonNegativeCents
    status: ShiftStatus
    close: ShiftClose | None = None
    updated_at: AwareDatetime
    flags: list[SyncFlag] = []
    received: list[ShiftReceived] = Field(
        default=[],
        description="The openings and closes the server received for this shift: from each "
        "device its first and its latest of each (`SHIFT_RECEIVED_PER_DEVICE`), sorted openings "
        "first, then by instant. Set by the server; ignored on push.",
    )
    recount: ShiftReceived | None = Field(
        default=None,
        description="The standing recount (since v0.8.1): the last recount that stood without "
        "a hold, in the order the server applied them, with the device that pushed it. It "
        "counts while the shift is neither held nor resolved with a count; while held, a "
        "person can pick it. Kept apart from `received`, so a later value from the same device "
        "never pushes it out. Set by the server; ignored on push.",
    )
    resolution: ShiftResolution | None = Field(
        default=None,
        description="How a person cleared its `sync_conflict`. Set by the server; ignored on push.",
    )

    @model_validator(mode="after")
    def _closed_has_close(self) -> Self:
        if (self.status is ShiftStatus.closed) != (self.close is not None):
            raise ValueError("a closed shift carries `close`, an open one does not")
        return self


class CashMovementKind(StrEnum):
    cash_in = "cash_in"
    cash_out = "cash_out"  # paying something from the drawer
    # moving cash to the safe or the bank; since v0.137.0 (#1656) one with the reason
    # `SAFE_DROP_REASON` is a drop to the safe (`ShiftReport.safe_drops`)
    withdrawal = "withdrawal"
    correction = "correction"  # fixes an earlier movement; points at it
    # Since v0.96.0 (#1502, proposed): a manager writes off the cash a closed shift left with a
    # waiter (`from_staff_id`, `from_shift_id`) that nobody will hand over. It moves no drawer;
    # the closed shift's report shows it as written off (`HandIn.written_off`), not as owed.
    write_off = "write_off"
    # Since v0.120.0 (#1576, proposed, "propina-tuya"): the cashier pays a waiter
    # (`from_staff_id`) her card tips from the drawer when she hands in her cash
    # ("Recibir"), naming the card payments whose tips it pays (`covers_payment_ids`). It leaves
    # the drawer like a `cash_out`, whatever its flags. Since v0.161.0 (#1708, proposed,
    # "spei-caja"): her transfer, voucher and `other` tips are paid as card tips.
    tip_payout = "tip_payout"


SAFE_DROP_REASON: Final = "safe_drop"
"""Since v0.137.0 (#1656, proposed, recommended default "retiro-fuerte"): the reason of a
`withdrawal` that takes cash from the drawer to the safe of the same restaurant (Caja's "Retiro a
caja fuerte"). It leaves the drawer as any withdrawal; the corte sums such drops apart
(`ShiftReport.safe_drops`), never with a bank deposit or another cash out. A reserved code, like
the receipts' and payouts' own: no location's list of reasons needs it."""


class CashMovement(Model):
    """Cash that enters or leaves the drawer outside a sale. Append-only."""

    id: UUID
    shift_id: UUID
    kind: CashMovementKind
    amount: Cents = Field(
        description="Always positive, except a correction: its signed effect on the drawer."
    )
    reason_code: Code
    note: Note | None = None
    expense_category_id: UUID | None = Field(
        default=None, description="Makes a cash-out an expense."
    )
    corrects_id: UUID | None = None
    from_staff_id: UUID | None = Field(
        default=None,
        description="Since v0.89.0 (#1449, proposed): only a `cash_in`. The waiter whose cash at "
        'the table (`Payment.at_table`) this receives: the cashier\'s "Recibir". It moves that '
        "cash into the drawer's count and takes it off the waiter's \"por entregar\". Since "
        "v0.120.0 (#1576, proposed) also a `tip_payout`: the waiter the drawer paid her card "
        "tips to (required there).",
    )
    covers_payment_ids: list[UUID] | None = Field(
        default=None,
        max_length=COVERS_MAX,
        description="Since v0.93.0 (#1475, proposed): only with `from_staff_id`. The payments "
        "at the table of that waiter this receipt receives, by id (it may be empty: a receipt "
        "that makes up what an earlier one fell short of). A covered payment reversed later "
        "was paid back from the drawer; one no receipt covers is still hers to hand over. Ids "
        "that are not her cash at the table of this shift count for nothing. Null: a receipt "
        "from before v0.93.0, counted by its amount alone. Since v0.120.0 (#1576, proposed, "
        '"propina-tuya") a payment at the table is worth its `amount` to the receipt, never its '
        "`tip`: the waiter keeps her cash tips; what a receipt received above the amounts it "
        "covers (an older app's, with her tips in it) is no cash the drawer expects. A "
        "`tip_payout` names the card payments whose tips it pays (required there, at least one): "
        "a tip is paid by the earliest payout that names it, by (`created_at`, id); a payout "
        "flagged `permission_missing`, `unknown_staff` or "
        "`identity_unverified` pays no tip (its amount still left its drawer); a payout naming a "
        "payment another stored payout paid is stored and flagged "
        "`duplicate_hand_in`, and its amount still left its drawer. Since v0.123.0 (#1591, "
        "proposed): a payout pays only the card tips of the waiter it names, `from_staff_id`: "
        "the waiter who held the order when the card payment was made, never read from "
        "`assigned_to`. Since v0.127.0 (#1602, proposed): from the hand-overs that count: a "
        "`waiter_changed` not marked `unproven` (or vouched for) whose `from` held the order by "
        "the ones counted before it, chained from `opened_by`, each time the earliest (by `at`, "
        "then id) from whoever holds it (a vouched one counts whoever holds it); each takes "
        "effect at its `at`, never before the one before it in the chain. The rest move no tip "
        "and flag the order `hand_over_unverified`. A payout of a tip the hand-overs leave in "
        "doubt is flagged `tip_not_theirs`: to a waiter who made a marked hand-over of the order "
        "from himself, or with a marked one from him dated in his time with the order before "
        "the payment, or when a hand-over from his giver to someone else dated at or after his "
        "does not count or is dated by the payment, or, in the last time with the order, when "
        "`assigned_to` names someone else. Read by every device and the server "
        "alike once they hold the order. A payment it names that is not such a tip (another "
        "waiter's, another location's, not a card payment or with no tip) stays owed to its "
        "waiter, and the payout is flagged `tip_not_theirs` when the server already holds that "
        "payment as it arrives. Only payouts are matched against payouts (`duplicate_hand_in`), "
        "and receipts against receipts: a payout of a tip is a duplicate when another stored "
        "payout pays it, or names it and goes to a waiter who ever held the order (assigned, "
        "handed, opened it or rang a line on it). Since v0.161.0 (#1708, proposed, "
        '"spei-caja"): a transfer, voucher or `other` payment\'s tip is paid as a card tip; a '
        "`qr` one is not such a tip.",
    )
    from_shift_id: UUID | None = Field(
        default=None,
        description="Since v0.94.0 (#1487, proposed): only with `from_staff_id`, and without "
        "`covers_payment_ids` (with them: #1511 below). The closed shift of the location whose "
        "close left this waiter's cash with her (`ShiftClose.hand_ins_left`), received now in "
        "a later shift: the cash enters this movement's drawer (`shift_id`) as any cash-in, it "
        "is no hand-in of this shift, and the closed shift's report counts it as received "
        "after the close (`HandIn.received_after_close`). A manager's: when neither "
        "`created_by` nor "
        "`authorized_by` holds `pos.reopen`, it is stored and flagged `permission_missing`; an "
        "`authorization_proof` signs `from_staff_id` and this id too. Since v0.96.0 (#1502, "
        "proposed) a `write_off` names the closed shift and the waiter too (both required): what "
        "it writes off is out of what she still owes there, in no drawer (`shift_id` is the "
        "device's open shift it was recorded in), with the same manager's rule and proof. "
        'Since v0.98.0 (#1511, proposed, "cualquier-turno"): a `cash_in` that names it WITH '
        "`covers_payment_ids` receives a waiter's cash she took at the table in another OPEN "
        "shift of the location (the shift her tablet charged into): the cash enters this "
        "movement's drawer as any cash-in, it is no hand-in of this shift, and in the named "
        "shift the covered payments are hers to hand over no more (`HandIn.pending`); they stay "
        "that shift's sales. Not a manager's: `pos.cash_movement` is enough, unless the server "
        "holds the named shift closed (then `pos.reopen`, as above). One flagged "
        "`permission_missing`, `unknown_staff` or `identity_unverified` still puts its cash in "
        "its own drawer but receives nothing in the named shift. It is never "
        "counted as received after a close (`HandIn.received_after_close`). A receipt that "
        "covers a payment another receipt the server holds already covers is stored and "
        "flagged `duplicate_hand_in`; one naming another location's shift is refused "
        "`wrong_location`.",
    )
    created_at: AwareDatetime
    created_by: UUID
    authorized_by: UUID | None = None
    authorization_proof: Proof | None = None
    device_id: UUID
    flags: list[SyncFlag] = Field(default=[], description="Set by the server; ignored on push.")

    @model_validator(mode="after")
    def _shape_by_kind(self) -> Self:
        if self.kind is CashMovementKind.correction:
            if self.corrects_id is None or self.amount == 0:
                raise ValueError("a correction needs `corrects_id` and a non-zero amount")
        elif self.corrects_id is not None or self.amount <= 0:
            raise ValueError("amount must be above 0 and `corrects_id` is only for corrections")
        if self.from_staff_id is not None and self.kind not in (
            CashMovementKind.cash_in,
            CashMovementKind.write_off,
            CashMovementKind.tip_payout,
        ):
            raise ValueError("`from_staff_id` is only for a cash_in, a write_off or a tip_payout")
        if self.kind is CashMovementKind.write_off and self.from_shift_id is None:
            raise ValueError("a write_off names the waiter and the closed shift")
        # #1576: a payout names the waiter and the card payments whose tips it pays, no shift
        if self.kind is CashMovementKind.tip_payout and (
            self.from_staff_id is None
            or not self.covers_payment_ids
            or self.from_shift_id is not None
        ):
            raise ValueError("a tip_payout names the waiter and the payments, and no other shift")
        if self.covers_payment_ids is not None and self.from_staff_id is None:
            raise ValueError("`covers_payment_ids` is only for a cash_in with `from_staff_id`")
        # #1511: with `covers_payment_ids` it is a receipt of another open shift's cash
        if self.from_shift_id is not None and (
            self.from_staff_id is None
            or (self.covers_payment_ids is not None and self.kind is not CashMovementKind.cash_in)
            or self.from_shift_id == self.shift_id
        ):
            raise ValueError(
                "`from_shift_id` is only for a cash_in or a write_off with `from_staff_id`, "
                "naming another shift (with `covers_payment_ids` only a cash_in)"
            )
        return self


class MethodTotal(Model):
    method: PaymentMethod
    count: int
    amount: NonNegativeCents
    tips: NonNegativeCents


class HandIn(Model):
    """Since v0.79.0 (#1250, proposed): a waiter's cash at the table, one line per person. Since
    v0.89.0 (#1449, proposed) it is the cash of the shift's money with `Payment.at_table`, and
    it is NOT in `expected_cash` until the cashier receives it (`CashMovement.from_staff_id`):
    what is still to hand over is `amount + tips - received` (never below 0; the report lists
    it as a line, never as a shortage). Still in `by_method` and `tips`: it is a sale. Since
    v0.120.0 (#1576, proposed, "propina-tuya") she keeps her cash tips: `pending` and `received`
    count only the cash for sales (`amount`), never `tips`."""

    staff_id: UUID
    count: int
    amount: NonNegativeCents = Field(description="Cash applied to checks, tips left out.")
    tips: NonNegativeCents
    received: NonNegativeCents = Field(
        default=0,
        description="Since v0.89.0: what the cashier has received from this person in this "
        "shift (`cash_in` with `from_staff_id`, its corrections applied), in `expected_cash` "
        "up to what she took at the table (a refund after it takes the rest back out).",
    )
    pending: NonNegativeCents | None = Field(
        default=None,
        description="Since v0.93.0 (#1475, #1485, proposed): what she still has to hand over: "
        "her cash at the table no receipt covers (`CashMovement.covers_payment_ids`) and that "
        "is not reversed (since #1824; before, one reversed on the register counted "
        "as a refund the drawer paid and stayed hers), plus what receipts "
        "fell short of the payments they cover, less what receipts from before v0.93.0 "
        "received. Null: a report from before v0.93.0 (`amount + tips - received`). Since "
        "v0.120.0 (#1576) each payment counts its amount alone: her cash tips are hers.",
    )
    received_after_close: NonNegativeCents = Field(
        default=0,
        description="Since v0.94.0 (#1487, proposed): what later shifts received from her of what "
        "she still had to hand over here (`CashMovement.from_shift_id` naming this shift, its "
        "corrections applied), at most that; already out of `pending`. In the later drawer's "
        "`expected_cash`, never in this one's.",
    )
    written_off: NonNegativeCents = Field(
        default=0,
        description="Since v0.96.0 (#1502, proposed): what a manager wrote off of what she still "
        "had to hand over here (`CashMovementKind.write_off` naming this shift), at most what "
        "`received_after_close` left of it; already out of `pending`. In no drawer.",
    )
    received_elsewhere: NonNegativeCents = Field(
        default=0,
        description="Since v0.99.0 (#1522, proposed): what other open shifts' drawers received "
        "of her cash in this shift (`CashMovement.from_shift_id` with `covers_payment_ids`, "
        "their corrections applied; never one the server flagged as not a cashier's or a "
        "correction flagged as not a manager's), never below 0. In those drawers' "
        "`expected_cash`, never in this one's; already out of `pending`.",
    )
    reverted: NonNegativeCents = Field(
        default=0,
        description="Since #1824 (proposed, recommended default "
        '"revertido-no-se-entrega"): what this shift\'s receipts received from her of her cash '
        "at the table that was reversed since (each payment worth its `amount`), her cash of "
        "another open shift its receipts received (`CashMovement.from_shift_id`, naming her) "
        "included. A receipt counts only for a reversed payment it names and made before that "
        "reversal (`created_at` before the reversal's `at`); never more than what those receipts "
        "took in (their corrections applied) after the live payments they name, so a receipt "
        "never gives back cash it took in for a live payment. That cash is in this "
        "drawer, so the drawer gives it back: it is out of `expected_cash` and in no `pending`. "
        "The rest of such a payment, and a reversed payment no receipt covers, went back to the "
        "guest from her hand: in no `pending` and out of no `expected_cash`, whoever reversed it "
        "on whatever device. A closed shift's close keeps what it counted: a reversal after it "
        "(by its `at`, or stored by the server after the close) gives nothing back.",
    )


class StrayPayment(Model):
    """A live payment of one of the location's orders that names no shift of the location
    (since v0.9, #292): another location's shift, or an id no shift has. Its money went into no
    drawer of the location, so it is in no number of a shift report."""

    order_id: UUID
    folio: str
    payment_id: UUID
    method: PaymentMethod
    amount: NonNegativeCents
    tip: NonNegativeCents
    shift_id: UUID = Field(description="The shift it names: another location's, or none.")


class AfterCloseKind(StrEnum):
    """What happened after a shift's close to what its report counts (since v0.10, #377)."""

    closed = "closed"  # an order whose sale is the shift's first ended (closed) after the close
    reopened = "reopened"  # an order whose sale is the shift's was reopened
    cancelled = "cancelled"  # an order whose sale is the shift's was cancelled
    voided = "voided"  # a line of such an order was voided after a station got it
    refunded = "refunded"  # a payment in the shift's drawer was reversed: one taken by the close
    # stays in its money; one taken after it is in none (neither it nor its refund was counted);
    # since v0.23 (#410) also a payment into the shift taken after the close and reversed before
    # its drawer, a shift opened after it, opened; since v0.108.0 (#1560) also another drawer's
    # waiter's cash this shift paid back (reversed on its register while open, so in its money)
    # whose reversal the server stored after it stored the close (the server's report only)
    paid = "paid"  # a payment into the shift, or for a sale of the shift, taken after the close;
    # in the money of the shift whose drawer took it, `drawer_shift_id` (contract 03 section 5.5
    # rule 3)


class AfterClose(Model):
    """One change after a shift's close (since v0.10, #377): the report says it instead of
    changing silently. `amount` is the payment's (`refunded`, `paid`), the line's gross
    (`voided`), else 0."""

    kind: AfterCloseKind
    at: AwareDatetime
    order_id: UUID
    folio: str
    payment_id: UUID | None = None
    line_id: UUID | None = None
    amount: NonNegativeCents = 0
    shift_id: UUID | None = Field(
        default=None, description="`paid`: the shift the payment names. Else null."
    )
    drawer_shift_id: UUID | None = Field(
        default=None,
        description="`paid`: the shift whose money (`by_method`, tips, the expected cash) "
        "holds the payment (contract 03 section 5.5 rule 3). For a payment that names a shift "
        "and was taken after its close, the shift opened on that shift's register "
        "(`Shift.device_id`) and open then; with none, the closed shift itself, whose "
        "difference then changes by exactly this row. Null: in no shift's money (it names no "
        "shift of the location). Else null.",
    )


class QrInReview(Model):
    """A `qr` payment of an order marked `device_qr_fact` (since v0.53.0, #950, proposed): a
    device made it, and only the server may. The corte lists it apart ("en revisión") with who
    entered it, and counts it in no money (`by_method`, `tips`, the expected cash)."""

    order_id: UUID
    folio: str
    payment_id: UUID
    amount: NonNegativeCents
    tip: NonNegativeCents
    created_by: UUID = Field(description="Who entered it (named in `staff_names`).")
    created_at: AwareDatetime
    device_id: UUID = Field(
        description="Since v0.54.0 (#954, proposed): the device that wrote it, so a name a "
        "device forged shows against the tablet it came from."
    )


class CourtesyItem(Model):
    """One courtesy of a shift's sales (since v0.50.0, #847, proposed): a dish made free, with
    who gave it and why, so the corte names each one and not only their sum. `amount` is what
    the courtesy took off the check (the line's `amounts.discount`)."""

    order_id: UUID
    folio: str
    table_label: Text | None = Field(
        default=None,
        description="Since TM-1800 (#1800, proposed): the order's `table_label` (Mesa 4), or none.",
    )
    line_id: UUID
    name: Text = Field(description="The dish's name when it was sold.")
    qty: Qty
    amount: NonNegativeCents
    reason_code: Code
    note: Note | None = None
    by: UUID = Field(description="Who gave it. Named in `ShiftReport.staff_names`.")
    authorized_by: UUID | None = Field(
        default=None,
        description="The manager whose PIN allowed it, when `by` could not. Named in "
        "`ShiftReport.staff_names`.",
    )
    at: AwareDatetime


class DiscountItem(Model):
    """One discount of a shift's sales that is not a dish's courtesy (since TM-1800, #1800,
    proposed, recommended default "descuentos-en-corte"): a percent or amount off a live line of
    a closed ticket, or the discount of the whole bill ("Descuento a la cuenta"), with the bill,
    the reason, who gave it, who allowed it and when. `amount` is what it took off: a line's, its
    own part (money rule 4, `discount_amount` of its gross); the bill's, what it shared out over
    the live lines (their `amounts.discount` less their own). The rows plus the dishes'
    courtesies (`courtesy_items`) are what `ShiftReport.discounts` counts."""

    order_id: UUID
    folio: str
    table_label: Text | None = Field(default=None, description="The order's, or none.")
    line_id: UUID | None = Field(
        default=None, description="The dish's line; null: the discount of the whole bill."
    )
    name: Text | None = Field(
        default=None, description="The dish's name when it was sold; null for the whole bill."
    )
    kind: DiscountKind = Field(
        description="`percent` or `amount`; the whole bill's may be a `courtesy` too."
    )
    percent: Pct | None = Field(default=None, description="For kind = percent.")
    amount: NonNegativeCents = Field(description="What it took off the bill.")
    reason_code: Code
    note: Note | None = None
    by: UUID = Field(description="Who gave it. Named in `ShiftReport.staff_names`.")
    authorized_by: UUID | None = Field(
        default=None,
        description="The manager whose PIN allowed it. Named in `ShiftReport.staff_names`.",
    )
    at: AwareDatetime


class ReasonTotal(Model):
    """Since TM-1800 (#1800, proposed): how many discounts (or courtesies) of one reason a
    shift's sales gave, and what they took off, every one counted, listed or not."""

    reason_code: Code
    count: Count
    amount: NonNegativeCents


class TipPaidReversed(Model):
    """A tip paid to a waiter and no longer earned (since v0.136.0, #1592, proposed, recommended
    default "pagada-sin-ganar"): a standing `tip_payout` paid it (`tip_payout.pays`, the earliest
    that pays it), and its payment was reversed or refunded, before or after the payout. The
    payout stands and the cash it paid out stays out of its drawer; the tip is owed to nobody
    again. A manager decides whether the waiter gives it back. Read from the documents alone, so
    any order of arrival ends the same."""

    order_id: UUID
    folio: str
    payment_id: UUID
    method: PaymentMethod
    tip: NonNegativeCents
    staff_id: UUID = Field(
        description="The waiter the payout paid (`CashMovement.from_staff_id`). Named in "
        "`ShiftReport.staff_names`."
    )
    payout_id: UUID = Field(description="The `tip_payout` movement that paid the tip.")
    reversed_at: AwareDatetime = Field(
        description="The payment's `reversal.at`; since v0.151.0 (#1679), for a tip given back "
        "by a dish refund, the earliest such refund's `at`."
    )


class WaiterTipsOwed(Model):
    """Since TM-2298 (proposed, recommended default (blind loop r160)): what the drawer still owes
    one waiter of `ShiftReport.tips_owed_to_waiters`: the owed tips of the payments whose waiter
    (who held the table when it was paid, `tip_payout.waiter_at`) she is. So the close can say
    "Debes $25.50 de propinas a Ana"."""

    staff_id: UUID = Field(description="The waiter. Named in `ShiftReport.staff_names`.")
    amount: NonNegativeCents


class DishRefund(Model):
    """Since v0.151.0 (#1679, proposed): one "Devolver un platillo" a shift's drawer paid."""

    order_id: UUID
    folio: str
    event_id: UUID = Field(description="The `dish_refunded` event.")
    payment_id: UUID
    method: PaymentMethod = Field(
        description="The payment's: a card is given back on its terminal."
    )
    amount: NonNegativeCents = Field(description="`DishRefundData.amount`, as given back.")
    tip: NonNegativeCents
    authorized_by: UUID | None = Field(
        default=None, description="The manager whose PIN allowed it. Named in `staff_names`."
    )
    at: AwareDatetime
    over: bool = Field(
        default=False,
        description="It gave back more than was left on its payment or of its dishes, or its "
        "amount is not the rule's: stored, flagged `sync_conflict`, for a manager.",
    )
    unverified: bool = Field(
        default=False,
        description="Since v0.165.0 (#1689, proposed): the server marked its event `unproven`: "
        "the manager's PIN proof did not check for this refund's money and dishes, nobody "
        "allowed it, or its `authorized_by` lacked `pos.void` (or its person had no PIN "
        "session). The money still left the drawer; `authorized_by` is what the device said, "
        'not a proven manager. Printed "revisar", for a manager.',
    )


class Walkout(Model):
    """Since TM-1994 (#1994, proposed, "fuga-gerente"): a bill a guest left without paying
    ("Se fue sin pagar"), printed under "Se fueron sin pagar". Never charged to the waiter."""

    order_id: UUID
    folio: str
    event_id: UUID = Field(description="The `walked_out` event.")
    table_label: Text | None = None
    waiter_id: UUID = Field(
        description="Who held the table when it closed. Named in `staff_names`, for the "
        "manager's information only: nothing is charged to the waiter."
    )
    authorized_by: UUID | None = Field(
        default=None, description="The manager whose PIN allowed it. Named in `staff_names`."
    )
    at: AwareDatetime
    amount: NonNegativeCents = Field(
        description="What the bill still owes (`totals.due`), up to the walkout's signed "
        "`data.amount`: no sale, not in `net_sales`."
    )
    paid: NonNegativeCents = Field(
        description="What its standing payments collected before the guest left (in the sales)."
    )
    note: Note | None = None


class ChangeFix(Model):
    """Since v0.203.0 (#1810, proposed, "corregir-cambio"): a "Corregir cambio" of a cash
    payment in this drawer, printed under "Cambio corregido"."""

    order_id: UUID
    folio: str
    event_id: UUID = Field(description="The `change_corrected` event.")
    payment_id: UUID
    change: NonNegativeCents = Field(description="The payment's `change` (0 when none).")
    change_given: NonNegativeCents = Field(description="`ChangeFixData.change_given`.")
    difference: Cents = Field(
        description="`change` - `change_given`: what it adds to `expected_cash` (below 0: the "
        "guest got more change than the payment says). 0 when it does not count."
    )
    by: UUID = Field(description="Who recorded it. Named in `staff_names`.")
    authorized_by: UUID | None = Field(
        default=None, description="The manager whose PIN allowed it. Named in `staff_names`."
    )
    at: AwareDatetime
    counted: bool = Field(
        default=True,
        description="False: the server marked it `unproven` (a cashier's after the server held "
        "the shift closed, someone else's without a manager's PIN, or a person it could not "
        'prove): it is in no `expected_cash`. Printed "No cuenta", for a manager.',
    )


class VoidItem(Model):
    """One void the corte counts (since v0.153.0, #1686, proposed, recommended default
    "corte-con-detalle"): a dish taken off after a station got it, on an order of the shift's
    sales, with who took it off, who allowed it and why, so a manager can ask about each one and
    not only their sum (`ShiftReport.voids_count`, `voids_amount` count the same rows)."""

    order_id: UUID
    folio: str
    line_id: UUID
    name: Text = Field(description="The dish's name when it was sold.")
    qty: Qty = Field(
        description="The units the void took: the line's quantity, or what a partial void left "
        "out of it (#1309)."
    )
    amount: NonNegativeCents = Field(description="What those units were worth (the gross).")
    reason_code: Code
    note: Note | None = None
    was_prepared: bool = Field(description="The kitchen had already made it (waste).")
    by: UUID = Field(description="Who took it off. Named in `ShiftReport.staff_names`.")
    authorized_by: UUID | None = Field(
        default=None,
        description="The manager whose PIN allowed it. Named in `ShiftReport.staff_names`.",
    )
    at: AwareDatetime
    quick: bool = Field(
        default=False,
        description="Since TM-2049 (#2049, proposed): the void is a quick void "
        "(`LineVoid.quick`): its waiter took it back seconds after Enviar with no PIN. Printed "
        '"sin PIN · anulación rápida" after who took it off. False on a bill held '
        "`permission_missing` (a quick void the server did not exempt is held like any void "
        "without its permission, and the device's mark alone is not shown).",
    )


class OffMenuItem(Model):
    """Since #1930 (proposed, recommended default "platillo-libre"): a dish not on the
    menu the corte's sales sold (lines of the `MenuItem.off_menu` item that count: not voided,
    not superseded), one row per name and unit price, so the owner sees what guests asked for
    and can add it to the menu."""

    name: Text = Field(description="The name the waiter typed.")
    price: NonNegativeCents = Field(description="The unit price typed, with IVA.")
    qty: Qty = Field(description="The units sold at that name and price.")
    amount: NonNegativeCents = Field(description="What they charged (their net, with IVA).")


class RemakeItem(Model):
    """One remake the corte counts (since v0.153.0, #1686, proposed): a `line_remade` event that
    `ShiftReport.remakes_count` counts, each once, whether or not it replaced a ticket still open
    in Cocina (#1673)."""

    order_id: UUID
    folio: str
    event_id: UUID
    line_id: UUID
    name: Text = Field(description="The remade dish's name when it was sold.")
    qty: Qty
    reason_code: Code | None = Field(
        default=None, description="The quick reason (`REMAKE_REASONS`), or none."
    )
    note: Note | None = Field(default=None, description="What changes.")
    waste_cost: NonNegativeCents | None = Field(
        default=None, description="The event's `waste_cost`; null: no recipe cost (yet)."
    )
    by: UUID = Field(description="Who asked for it. Named in `ShiftReport.staff_names`.")
    authorized_by: UUID | None = Field(
        default=None, description="A manager's PIN, when one was given. Named too."
    )
    at: AwareDatetime


class ReversedPayment(Model):
    """One payment of the shift's drawer that was reversed (since v0.153.0, #1686, proposed): a
    "Revertir cobro" with a manager's PIN, or a "Deshacer cobro" (`reason_code` `undo_charge`, no
    PIN, #1287). A reversal before the close leaves the payment out of the money; one after it
    keeps it there and `after_close` lists it too. Read from the documents alone."""

    order_id: UUID
    folio: str
    payment_id: UUID
    method: PaymentMethod
    amount: NonNegativeCents
    tip: NonNegativeCents
    reason_code: Code
    note: Note | None = None
    charged_by: UUID = Field(
        description="Who took the payment. Named in `ShiftReport.staff_names`."
    )
    by: UUID = Field(description="Who reversed it. Named in `ShiftReport.staff_names`.")
    authorized_by: UUID | None = Field(
        default=None,
        description="The manager whose PIN allowed it; null for a no-PIN undo. Named too.",
    )
    tip_paid_to: UUID | None = Field(
        default=None,
        description="The waiter a payout had already paid its tip (`tips_paid_reversed_items`), "
        "or null. Named in `ShiftReport.staff_names`.",
    )
    at: AwareDatetime = Field(description="The reversal's `at`.")


class MovedSale(Model):
    """A sale that changed shift after a shift's count (since v0.17, #383): something the server
    received after it stored the shift's close (a payment from a tablet that was offline, a shift
    it did not have yet, or an end from a tablet whose clock is behind) moved it, by the rules of
    contract 03 section 5.5. A sale counts in one shift only; this row says where it went, or
    where it came from. No money moves: its payments stay in the drawers that took them."""

    order_id: UUID
    folio: str
    amount: NonNegativeCents = Field(
        description="The sale: the order's `totals.total` when it is closed, else 0 (cancelled "
        "or reopened)."
    )
    from_shift_id: UUID | None = Field(
        description="The shift the sale counted in when the server stored this shift's close: "
        "this shift, for a sale that left it. Null: it was in no shift's sale then (it ended "
        "where no shift was open and a payment into this shift came later, or the server had "
        "no end of it yet: an offline tablet's sale, ended by the close, pushed after it)."
    )
    to_shift_id: UUID | None = Field(
        description="The shift it counts in now: this shift, for a sale that came in. Null: in "
        "no shift's sale now."
    )
    other_cashier_id: UUID | None = Field(
        default=None,
        description="Who opened the other shift (`to_shift_id` for a sale that left, "
        "`from_shift_id` for one that came in); `staff_names` has the name when the server "
        "knows the person. Null: there is no other shift.",
    )


class OpenOrder(Model):
    """Since v0.205.0 (#1822, proposed, recommended default "mesas-abiertas"): one order of the
    shift's location open at the corte's cut: the shift's close, or now while it is open. Open at
    the cut: opened by then, not merged into another, and its latest `closed`, `cancelled` or
    `reopened` event by then (by instant to the millisecond, then id) is a reopen, or it has none
    and had not ended by then (`closed_at`, `cancelled_at`); while the shift is open, `status`
    open. So a closed shift's list does not change when a later shift closes the table. Its sale
    counts in no shift yet; the corte lists it so the cashier sees what is still owed. In no sum
    of the money."""

    order_id: UUID
    folio: str
    channel: OrderChannel
    table_label: Text | None = Field(default=None, description="The order's, as it is now.")
    name: OrderName | None = Field(default=None, description="The order's, as it is now.")
    opened_at: AwareDatetime
    total: NonNegativeCents = Field(description="The order's `totals.total` now.")
    paid: NonNegativeCents = Field(
        description="The `amount` of every payment of the order, in any shift, live at the cut: "
        "taken by then and not reversed by then. While the shift is open, every live payment."
    )
    due: NonNegativeCents = Field(description="`total` - `paid`, never below 0.")


class OwingOrder(Model):
    """Since TM-2168 (proposed, recommended default; #1991): one closed bill of the shift's sales
    that still owes: a dish another tablet rang after the bill was charged and closed (the server
    keeps it and flags the order `sync_conflict`, 5.3), or a take-out handed out with "Entregar
    sin cobrar". Its sale counts in `net_sales`; only what was paid is in the money. Read as the
    order is now, so a bill charged later drops off a reprint."""

    order_id: UUID
    folio: str
    channel: OrderChannel
    table_label: Text | None = Field(default=None, description="The order's, as it is now.")
    name: OrderName | None = Field(default=None, description="The order's, as it is now.")
    closed_at: AwareDatetime | None = Field(default=None, description="The order's `closed_at`.")
    total: NonNegativeCents = Field(description="The order's `totals.total` now.")
    paid: NonNegativeCents = Field(description="The order's `totals.paid` now.")
    due: NonNegativeCents = Field(description="The order's `totals.due` now, above 0.")
    handed_out: bool = Field(
        default=False,
        description="A take-out with a `picked_up` event: it went to its guest unpaid.",
    )


SHIFT_REPORT_LIST_MAX = 50
"""Since v0.12 (#384): `ShiftReport.stray_payments`, `after_close` and `paid_into_closed` each
list at most this many rows, still in the list's own order; the `*_omitted` count says how many
more there are. Since v0.17 (#383) `moved_sales` too, the biggest `amount` first. A device
sets every row's time and amount, so the rows kept are not the earliest. In `after_close` the
rows that touch the cash the drawer counted come first (a refund of a cash payment in its
money; a cancel, reopen or kitchen void of an order with such cash: a device can fake those
only by adding that cash to the expected cash, which the difference shows); then the rest.
Within each, the kinds take turns (the biggest `cancelled`, `reopened`, `voided`, `refunded`,
`paid` and `closed` row, by the counted cash it touches, else its `amount`; then the second
biggest of each, and so on); an order gives its counted cash only to its latest `cancelled`,
`reopened` and `voided` row (v0.13, #418). In the other lists the biggest amounts (`amount`,
plus `tip` for a stray). Ties go to the earliest. A tablet that keeps pushing payments into a
closed shift, or into no shift of the location, grows the counts, not the answer nor the
printed receipt. Every number of the report still counts every payment."""
Omitted = Annotated[int, Field(strict=True, ge=0)]


class ShiftReport(Model):
    """What prints at the end of a shift, computed by the server from what was synced.

    Since v0.9 (#358) an order's sale (its ticket, sales, tax, discounts, courtesies and voids)
    counts in one shift only, the shift of its closing payment (contract 03 section 5.5, "Which
    shift a sale counts in"), while the money (tips, `by_method`, the expected cash) is each
    shift's own payments'. `paid_not_in_sales` and `sales_paid_elsewhere` are the difference.
    Since v0.10 (#377) the sale is decided when the order first ends and never moves; a
    payment reversed after the shift's close stays in its money, and `after_close` lists every
    change after the close. A payment taken after a shift's close is in the money of the
    drawer that took it: the shift opened next on that register and open then, else the closed
    shift itself (`AfterClose.drawer_shift_id`); the next shift lists it in
    `paid_into_closed`. Since v0.21.1 (#472) the server's report counts an order merged into
    another that a manager cleared with no line of its own left (they count in the other order,
    or were voided) as no ticket and no sale, as the day's sales do; its payments stay in the
    money (`by_method`, `tips`, the expected cash) and in `paid_not_in_sales`. A tablet's own
    sum knows no clearance."""

    shift: Shift
    location_name: Name = Field(description="The location of the shift, as printed.")
    cashier_name: str
    staff_names: dict[UUID, Name] = Field(
        description="The name of every staff id in this report: who opened and who closed "
        "the shift, who recorded and who authorized each cash movement, and (since v0.17) "
        "each `moved_sales` row's `other_cashier_id`. An id the server does not know is left "
        "out."
    )
    orders_closed: int
    orders_cancelled: int
    orders_reopened: int
    net_sales: NonNegativeCents = Field(description="With IVA, after discounts, without tips.")
    tax: NonNegativeCents
    tips: NonNegativeCents
    discounts: NonNegativeCents
    courtesies: NonNegativeCents
    courtesy_items: list[CourtesyItem] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.50.0 (#847, proposed): each courtesy that counts in `courtesies` "
        "(a live line of a closed ticket of this shift's sales, its discount a courtesy), with "
        "the person and the reason, by `at` (then the line's id). At most 50: the biggest "
        "`amount` first, then the earliest, listed in `at` order; `courtesy_items_omitted` "
        "counts the rest. `courtesies` still counts every one.",
    )
    courtesy_items_omitted: Omitted = Field(
        default=0,
        description="Since v0.50.0 (#847): how many courtesies beyond the 50 listed are left "
        "out of `courtesy_items`. `courtesies` still counts them.",
    )
    discount_items: list[DiscountItem] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since TM-1800 (#1800, proposed): each discount of this shift's closed "
        "tickets that is not a dish's courtesy, by `at` (then the order's id, then the line's; "
        "the whole bill's first). At most 50: the biggest `amount` first, then the earliest, "
        "listed in `at` order; `discount_items_omitted` counts the rest.",
    )
    discount_items_omitted: Omitted = Field(
        default=0,
        description="Since TM-1800 (#1800): how many discounts beyond the 50 listed are left "
        "out of `discount_items`.",
    )
    discount_reasons: list[ReasonTotal] = Field(
        default=[],
        description="Since TM-1800 (#1800, proposed): every row of `discount_items`, listed "
        "or not, summed by reason, the biggest first (then the code). With `courtesies` they "
        "add up to `discounts`.",
    )
    courtesy_reasons: list[ReasonTotal] = Field(
        default=[],
        description="Since TM-1800 (#1800, proposed): every courtesy that `courtesies` "
        "counts, listed or not, summed by reason, the biggest first (then the code). They add "
        "up to `courtesies`.",
    )
    voids_count: int
    voids_amount: NonNegativeCents
    remakes_count: int = Field(
        default=0,
        ge=0,
        description='Since v0.129.0 (#1597, proposed): the dishes remade with "Rehacer" on '
        "the orders of this shift's sales (the `line_remade` events that name a line of their "
        "order), each once.",
    )
    remakes_cost: NonNegativeCents = Field(
        default=0,
        description="Since v0.129.0 (#1597): the sum of their `waste_cost`: what the dishes "
        "thrown away cost at their recipe cost.",
    )
    remakes_without_cost: int = Field(
        default=0,
        ge=0,
        description="Since v0.129.0 (#1597): of `remakes_count`, those with no `waste_cost` "
        '(no recipe cost, or not answered by the server yet), printed "sin costo registrado".',
    )
    void_items: list[VoidItem] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.153.0 (#1686, proposed): each void `voids_count` counts, with the "
        "dish, the reason, who took it off and who allowed it, by `at` (then the line's id). At "
        "most 50: the biggest `amount` first, then the earliest, listed in `at` order; "
        "`void_items_omitted` counts the rest.",
    )
    void_items_omitted: Omitted = Field(
        default=0,
        description="Since v0.153.0 (#1686): how many voids beyond the 50 listed are left out.",
    )
    off_menu_items: list[OffMenuItem] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since #1930 (proposed): the dishes not on the menu the shift's "
        'sales sold, printed "Fuera de menú" with name, quantity and amount. One row per name '
        "and unit price, the biggest `amount` first, then the name. At most 50; "
        "`off_menu_items_omitted` counts the rest. Their money is in `net_sales` already.",
    )
    off_menu_items_omitted: Omitted = Field(
        default=0,
        description="Since #1930: how many rows beyond the 50 listed are left out.",
    )
    remake_items: list[RemakeItem] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.153.0 (#1686, proposed): each remake `remakes_count` counts, by "
        "`at` (then the event's id). At most 50: the biggest `waste_cost` first (none counts 0), "
        "then the earliest, listed in `at` order; `remake_items_omitted` counts the rest.",
    )
    remake_items_omitted: Omitted = Field(
        default=0,
        description="Since v0.153.0 (#1686): how many remakes beyond the 50 listed are left out.",
    )
    reversed_payments_count: int = Field(
        default=0,
        ge=0,
        description="Since v0.153.0 (#1686, proposed): the payments of this shift's drawer that "
        "were reversed, whenever (before the close they are in no money; after it they stay in "
        'it). Printed "Cobros revertidos" with their sum.',
    )
    reversed_payments_amount: NonNegativeCents = Field(
        default=0,
        description="Since v0.153.0 (#1686): their `amount` (without tips), every one.",
    )
    reversed_payments: list[ReversedPayment] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.153.0 (#1686, proposed): each of them, by `at` (then the payment's "
        "id). At most 50: the biggest `amount` + `tip` first, then the earliest, listed in `at` "
        "order; `reversed_payments_omitted` counts the rest.",
    )
    reversed_payments_omitted: Omitted = Field(
        default=0,
        description="Since v0.153.0 (#1686): how many beyond the 50 listed are left out.",
    )
    tips_paid_to_waiters: NonNegativeCents = Field(
        default=0,
        description="Since v0.133.0 (#1632, proposed): the `tip_payout` movements of this "
        "shift (`cash_movements`), whatever their flags: the tips this drawer paid out to "
        'waiters (#1576, #1632), printed "Pagadas a meseros" under the tips. Already in '
        "`expected_cash`.",
    )
    tips_owed_to_waiters: NonNegativeCents = Field(
        default=0,
        description='Since v0.133.0 (#1632, proposed, recommended default "como-tarjeta"): '
        "where waiters collect at the table (`Location.waiters_collect`, else 0), the tips of "
        "this shift's money (`by_method`'s payments) the drawer owes a waiter and no standing "
        "payout of any drawer paid: card tips (#1576), and cash tips taken into the drawer "
        "(not `Payment.at_table`) on a table by someone other than the waiter who held the "
        "table when it was paid (`tip_payout.owed_by_drawer`; since v0.158.0, #1693, the table "
        "the order had when it was paid, by its `table_changed` events, not `Order.table_id`). "
        'Printed "Por pagar a meseros" under the tips. A '
        "cash one is still in `expected_cash` (the cash is in the drawer until it is paid out). "
        'Since v0.161.0 (#1708, proposed, recommended default "spei-caja"): transfer, voucher '
        "and `other` tips too, as card tips (the restaurant holds that money; the drawer pays "
        "the waiter in cash); a `qr` tip is not owed.",
    )
    tips_owed_by_waiter: list[WaiterTipsOwed] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since TM-2298 (proposed, recommended default (blind loop r160)): "
        "`tips_owed_to_waiters` by waiter, one row per waiter owed more than 0, the biggest "
        "`amount` first (then the staff id as text). At most 50; `tips_owed_by_waiter_omitted` "
        "counts the rest. Empty where waiters do not collect. The close names them "
        '("Debes $25.50 de propinas a Ana").',
    )
    tips_owed_by_waiter_omitted: Omitted = Field(
        default=0,
        description="Since TM-2298: how many waiters beyond the 50 listed are left out of "
        "`tips_owed_by_waiter`. `tips_owed_to_waiters` still counts them.",
    )
    tips_kept_by_waiters: NonNegativeCents = Field(
        default=0,
        description="Since TM-2298 (proposed, recommended default (blind loop r160)): the tips "
        "of this shift's money that waiters took in cash at the table (`Payment.at_table`) and "
        "keep (#1576): the sum of every `hand_ins` row's `tips`, listed or not. Printed "
        '"Propina en efectivo (se la quedó el mesero)" under the tips, before "Pagadas a '
        'meseros" and "Por pagar a meseros", so the block adds up: where every tip is a '
        "waiter's and paid out in this drawer, `tips` = this + `tips_paid_to_waiters` + "
        "`tips_owed_to_waiters`. The paper prints what is left apart (see "
        "`tips_paid_outside`; a cash tip of a counter sale stays in the drawer).",
    )
    tips_paid_outside: NonNegativeCents = Field(
        default=0,
        description="Since TM-2298 (proposed, skeptic review round 1): of "
        "`tips_paid_to_waiters`, what this drawer's payouts paid of tips that are not in "
        "`tips` (each tip paid by the earliest standing payout of any drawer that pays it, "
        "`tip_payout.tips_paid_of`): tips of another shift's money, or of a payment reversed "
        "before this close; and what a payout paid beyond the tips it pays when it names a "
        "payment the server does not hold for this corte (another shift's, unpriced). Printed "
        'under the tips, taken off, as "Fuera de este corte" "(otro turno o revertidas)".',
    )
    tips_paid_unmatched: NonNegativeCents = Field(
        default=0,
        description="Since TM-2298 (proposed, skeptic review round 2): of "
        "`tips_paid_to_waiters`, what this drawer's payouts paid that pays no tip at all: a "
        "payout to a waiter who did not earn the tips it names (`tip_not_theirs`), one held as "
        "not a cashier's, a second payout of tips already paid (`duplicate_hand_in`), or what "
        "a payout paid beyond the tips it pays, all of whose payments the server holds. "
        'Printed under the tips, taken off, as "Pagadas sin propina" "(revisa el pago a '
        'mesero)". With `tips_paid_outside` the tip block adds up; what is left is "Otras".',
    )
    tips_paid_reversed: NonNegativeCents = Field(
        default=0,
        description='Since v0.136.0 (#1592, proposed, recommended default "pagada-sin-ganar"): '
        "the tips of this shift's payments (those whose drawer is this shift's) that a standing "
        "payout of any drawer paid to the waiter and that were reversed or refunded since, "
        "whichever arrived first: paid, but no longer earned. Never owed again and never taken "
        "back by itself; a manager decides. Every one, not only those the list below keeps. "
        'Printed "Pagadas y revertidas" under the tips, each by waiter and folio.',
    )
    tips_paid_reversed_items: list[TipPaidReversed] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.136.0 (#1592): each tip in `tips_paid_reversed`, by `reversed_at` "
        "(then the payment's id). At most 50: the biggest `tips` are kept, listed in that order; "
        "`tips_paid_reversed_omitted` counts the rest.",
    )
    tips_paid_reversed_omitted: Omitted = Field(
        default=0,
        description="Since v0.136.0 (#1592): how many tips beyond the 50 listed are left out of "
        "`tips_paid_reversed_items`. `tips_paid_reversed` still counts them.",
    )
    dish_refunds: NonNegativeCents = Field(
        default=0,
        description='Since v0.151.0 (#1679, proposed, recommended default "devolver-platillo"): '
        "what this drawer gave back for dishes refunded on closed bills (`dish_refunded`), "
        "whose drawer is this shift's, by any method. The sale stays where it was "
        "(`net_sales`); this says what of it went back. A cash one is out of `expected_cash` "
        '(with its tip); a card one was given back on the terminal. Printed "Devoluciones".',
    )
    dish_refund_tips: NonNegativeCents = Field(
        default=0, description="Since v0.151.0 (#1679): the tips those refunds gave back too."
    )
    dish_refund_items: list[DishRefund] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.151.0 (#1679): each refund in `dish_refunds`, by `at` (then the "
        "event's id). At most 50: the biggest `amount` + `tip` are kept, listed in that order; "
        "`dish_refund_items_omitted` counts the rest.",
    )
    dish_refund_items_omitted: Omitted = Field(
        default=0,
        description="Since v0.151.0 (#1679): how many refunds beyond the 50 listed are left out.",
    )
    walkouts_count: int = Field(
        default=0,
        ge=0,
        description='Since TM-1994 (#1994, proposed, recommended default "fuga-gerente"): the '
        "closed bills whose sale is this shift's with a counted walkout (`walked_out`, "
        "`tamal_pos_core.walkout`). They are in `orders_closed` too.",
    )
    walkouts_amount: NonNegativeCents = Field(
        default=0,
        description="Since TM-1994: what those bills still owe: left out of `net_sales` (and its "
        'share of IVA out of `tax`), in no money. Printed "Se fueron sin pagar: N · $X". '
        "Never charged to the waiter.",
    )
    walkout_items: list[Walkout] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since TM-1994: each walkout in `walkouts_amount`, by `at` (then the event's "
        "id). At most 50: the biggest `amount` are kept, listed in that order; "
        "`walkout_items_omitted` counts the rest.",
    )
    walkout_items_omitted: Omitted = Field(
        default=0,
        description="Since TM-1994: how many walkouts beyond the 50 listed are left out.",
    )
    change_fixed: Cents = Field(
        default=0,
        description='Since v0.203.0 (#1810, proposed, recommended default "corregir-cambio"): '
        "what the counted change corrections of this drawer's cash payments add to "
        "`expected_cash` (the sum of their `difference`; below 0 when guests got more change "
        'than the payments say). Printed "Cambio corregido".',
    )
    change_fix_items: list[ChangeFix] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.203.0 (#1810): per cash payment of this drawer, the correction "
        "that counts, and every one the server marked (`counted` false), by `at` (then the "
        "event's id). At most 50: the marked ones first, then the biggest `difference` either "
        "way; `change_fix_items_omitted` counts the rest.",
    )
    change_fix_items_omitted: Omitted = Field(
        default=0,
        description="Since v0.203.0 (#1810): how many corrections beyond the 50 are left out.",
    )
    by_method: list[MethodTotal]
    cash_movements: list[CashMovement]
    safe_drops: NonNegativeCents = Field(
        default=0,
        description='Since v0.137.0 (#1656, proposed, recommended default "retiro-fuerte"): the '
        "cash this shift's drawer took to the safe: its `withdrawal` movements with the reason "
        "`SAFE_DROP_REASON`, whatever their flags, each less what its corrections gave back "
        "(never below 0). Already in `expected_cash`. The corte prints them apart from bank "
        'deposits and other cash outs, "Retiros a caja fuerte".',
    )
    safe_drops_over: NonNegativeCents = Field(
        default=0,
        description="Since v0.137.0 (#1656, proposed): on a corte with drops to the safe, how "
        "far `expected_cash` is below 0 (0 with no drop, or when it is not below 0): more cash "
        "left the drawer than it held, by a drop of more than the drawer held or by any other "
        "cash out; it blames no one movement. A drop is stored, never refused; the corte's drops "
        "section flags this amount. Read from the documents alone, so any order of arrival ends "
        "the same.",
    )
    over_drawer_cash_outs: list[UUID] = Field(
        default=[],
        description='Since TM-2278 (proposed, recommended default "salida-aviso", Retiro\'s rule '
        "above): the Salidas (`cash_out` movements of this shift) the corte marks, by id in "
        "their text order: on a corte whose `expected_cash` is below 0, each one whose amount, "
        "less what its corrections gave back, is at least how far it is below 0 (the drawer "
        "would not be below 0 without it), whatever its flags. Empty while `expected_cash` is 0 "
        "or more. A Salida of more than the drawer held is stored, never refused; the corte "
        "marks it under its line. Read from the documents alone, so any order of arrival ends "
        "the same.",
    )
    opening_float: NonNegativeCents = Field(
        description="The float that stands (since v0.8): the resolution's, else the shift's. "
        "While the shift is held (`sync_conflict`) it is the kept one; `shift.received` has "
        "every one a device sent."
    )
    expected_cash: Cents = Field(
        description="opening float + cash payments (amount + tip) + cash in - cash out "
        "- withdrawals + corrections."
    )
    counted_cash: NonNegativeCents | None = Field(
        default=None,
        description="The count that stands (since v0.8): the resolution's; else, while held, "
        "the kept close's; else the standing recount's (`shift.recount`, since v0.8.1), or the "
        "close's. Null: still open.",
    )
    difference: Cents | None = None
    paid_not_in_sales: NonNegativeCents = Field(
        default=0,
        description="Since v0.9: live payments of this shift (`amount`, without tips) for "
        "orders whose sale is not in `net_sales`: closed in another shift, still open, or "
        "cancelled. In `by_method` and the expected cash. Since v0.10 a payment reversed "
        "after the shift's close counts here and in the money as live, and so does one in "
        "`paid_into_closed` (it is in this shift's drawer).",
    )
    sales_paid_elsewhere: NonNegativeCents = Field(
        default=0,
        description="Since v0.9: live payments of other shifts (`amount`) for the orders in "
        "`net_sales`. Not in `by_method` nor the expected cash. Since v0.10 also this "
        "shift's own live payments taken after its close that the register's next shift "
        "holds (`after_close`, `drawer_shift_id`).",
    )
    qr_in_review: list[QrInReview] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.53.0 (#950, proposed): the `qr` payments of the shift's money "
        "that belong to an order marked `device_qr_fact` (a device made them; section 5.10), "
        "by `created_at` then id. They are in no money above (`by_method`, `tips`, "
        "`expected_cash`, `paid_not_in_sales`, `sales_paid_elsewhere`); the sale of their "
        "order still counts. At most 50, the biggest `amount` + `tip` kept, listed in order; "
        "`qr_in_review_omitted` counts the rest.",
    )
    qr_in_review_omitted: Omitted = Field(
        default=0,
        description="Since v0.53.0 (#950): how many such payments beyond the 50 listed are "
        "left out of `qr_in_review`. `qr_in_review_amount` still counts them.",
    )
    qr_in_review_amount: NonNegativeCents = Field(
        default=0,
        description="Since v0.53.0 (#950): the `amount` (without tips) of every payment in "
        "review, listed or not.",
    )
    qr_in_review_tips: NonNegativeCents = Field(
        default=0,
        description="Since v0.54.0 (#954, proposed): the tips of every payment in review, "
        "listed or not.",
    )
    stray_payments: list[StrayPayment] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.9 (#292): live payments of this location's orders of the "
        "shift's business date that name no shift of the location, by `created_at`. In no "
        "number above; every report of the location's shifts of that date lists them. Since "
        "v0.12 (#384) at most 50, the biggest (`amount` + `tip`), then the earliest; "
        "`stray_payments_omitted` counts the rest.",
    )
    stray_payments_omitted: Omitted = Field(
        default=0,
        description="Since v0.12 (#384): how many stray payments beyond the 50 listed are left "
        "out of `stray_payments`. Like the listed ones, in no number. Since v0.26 (#416) "
        "`GET /v1/shifts/{id}/stray-payments` lists every one, page by page, in the order "
        "the 50 are kept, so its first page of 50 is this list.",
    )
    after_close: list[AfterClose] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.10 (#377): what changed after the shift's close, by `at`: the "
        "first close, a reopen, cancel or kitchen void of an order whose sale is the shift's; "
        "a payment in the shift's drawer reversed (kept in the money above when it was taken "
        "by the close, as counted); a payment taken after the close into the shift or for one "
        "of its sales (`drawer_shift_id`: whose money it is in). Empty while the shift is "
        "open. Since v0.12 (#384) at most 50: the rows that touch the counted cash first, "
        "then the rest, the kinds taking turns in each (`SHIFT_REPORT_LIST_MAX`); "
        "`after_close_omitted` counts the rest.",
    )
    after_close_omitted: Omitted = Field(
        default=0,
        description="Since v0.12 (#384): how many changes beyond the 50 listed are left out of "
        "`after_close`. Every number above still counts them.",
    )
    paid_into_closed: list[AfterClose] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.10 (review R2-M1 of #377): the payments in this shift's money "
        "that name an earlier shift of its register and were taken after that shift's close, "
        "while this one was open, by `at` (kind `paid`, `shift_id` the closed shift). Their "
        "cash went into this drawer, so they are in `by_method`, tips and the expected cash; "
        "the closed shift's `after_close` lists each too. Since v0.12 (#384) at most 50, the "
        "biggest `amount`, then the earliest; `paid_into_closed_omitted` counts the rest.",
    )
    paid_into_closed_omitted: Omitted = Field(
        default=0,
        description="Since v0.12 (#384): how many such payments beyond the 50 listed are left "
        "out of `paid_into_closed`. Every number above still counts them.",
    )
    moved_sales: list[MovedSale] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.17 (#383): of a closed shift, the sales that changed shift after "
        "the server stored its close, by when the order first ended: one that counted here and "
        "now counts in another shift (`to_shift_id`), and one that counted in another shift and "
        "now counts here (`from_shift_id`). The numbers above count each sale where it is now; "
        "no money moved. Empty while the shift is open, and in a tablet's own sum (it knows "
        "nothing received after the count). At most 50, the biggest `amount`, then the "
        "earliest; `moved_sales_omitted` counts the rest.",
    )
    moved_sales_omitted: Omitted = Field(
        default=0,
        description="Since v0.17 (#383): how many moved sales beyond the 50 listed are left "
        "out of `moved_sales`.",
    )
    hand_ins: list[HandIn] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.79.0 (#1250, proposed): the cash payments in this shift's "
        "money (the ones `by_method` counts) taken by a person other than the one who opened "
        "the shift, on a device other than the one that opened it (a waiter's cash at the "
        "table), one line per person by `staff_id`, with their name in `staff_names`. "
        "Already in `by_method` and `expected_cash`. At most 50, the biggest `amount` + `tips`, "
        "then the lowest "
        "`staff_id`; `hand_ins_omitted` counts the rest.",
    )
    hand_ins_omitted: Omitted = Field(
        default=0,
        description="Since v0.79.0 (#1250): how many hand-in lines beyond the 50 listed are "
        "left out of `hand_ins`.",
    )
    paid_on_open_orders: NonNegativeCents = Field(
        default=0,
        description="Since v0.205.0 (#1822, proposed): the part of `paid_not_in_sales` whose "
        "order was open at the corte's cut (`OpenOrder`): a table paid in part, "
        'by seat or ahead, in this drawer. Printed "Cobros a cuenta de mesas abiertas"; the '
        'rest of `paid_not_in_sales` is "Cobros de ventas de otros cortes".',
    )
    open_orders: list[OpenOrder] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since v0.205.0 (#1822, proposed): the location's orders open at the "
        "corte's cut (`OpenOrder`), by `opened_at` then id. At most 50, "
        "the biggest `due` kept, listed in order; `open_orders_count` counts every one.",
    )
    open_orders_count: CountOrZero = Field(
        default=0,
        description="Since v0.205.0 (#1822): how many such orders, listed or not.",
    )
    open_orders_due: NonNegativeCents = Field(
        default=0,
        description="Since v0.205.0 (#1822): the `due` of every such order, listed or not: "
        "what is still to charge. In no sum of the money.",
    )
    owing_orders: list[OwingOrder] = Field(
        default=[],
        max_length=SHIFT_REPORT_LIST_MAX,
        description="Since TM-2168 (proposed; #1991): the shift's closed bills that still owe "
        '(`OwingOrder`), by `closed_at` then id. Printed "Cuentas cerradas con saldo". At most '
        "50, the biggest `due` kept, listed in order; `owing_orders_count` counts every one.",
    )
    owing_orders_count: CountOrZero = Field(
        default=0,
        description="Since TM-2168: how many such bills, listed or not.",
    )
    owing_orders_due: NonNegativeCents = Field(
        default=0,
        description="Since TM-2168: the `due` of every such bill, listed or not. Already in "
        "`net_sales`; in no sum of the money.",
    )


class ClosedShift(Model):
    """Since #2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): one row
    of "Cortes anteriores" (`GET /v1/closed-shifts`): a closed shift and its corte's three figures,
    the server's own (`ShiftReport.expected_cash`, `counted_cash` and `difference`), so the row
    says what the corte it opens says."""

    shift: Shift
    cashier_name: str = Field(description="`ShiftReport.cashier_name`: who opened the shift.")
    expected_cash: Cents = Field(description="`ShiftReport.expected_cash` of the shift.")
    counted_cash: NonNegativeCents | None = Field(
        default=None, description="`ShiftReport.counted_cash`: the count that stands."
    )
    difference: Cents | None = Field(
        default=None, description="`ShiftReport.difference`: counted minus expected."
    )

    @classmethod
    def of(cls, report: ShiftReport) -> Self:
        """The row of a shift's report."""
        return cls(
            shift=report.shift,
            cashier_name=report.cashier_name,
            expected_cash=report.expected_cash,
            counted_cash=report.counted_cash,
            difference=report.difference,
        )
