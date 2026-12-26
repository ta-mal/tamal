"""Pay at the table by QR (TM-868, v0.47.0, proposed): what the guest page, the provider's
webhook, the tablet and the back office say to each other (docs/tamal/03-api-contract.md
section 9; the plan and its reasons: docs/tamal/09-pay-at-table.md).

- No card data anywhere: the guest types the card (or uses Apple Pay or Google Pay) only on the
  provider's hosted page. Tamal keeps provider ids, amounts and states.
- What a guest sees carries no staff names, notes, voided lines, device ids, phone numbers, RFCs
  or other payers' methods and references.
- The amount a guest pays is what the check still owes on the server's copy of the order: its
  `due` less what any other check of the table was paid above its own due (#1058; the credit goes
  to the checks of the split first, first check first, then to the dropped ones: the rule of
  `net_dues` in `tamal_pos_core`). The guest picks only the check and the tip.
- The payment the server records is a normal `Payment` (`method: qr`) made by the location's
  system actor on its system device, merged into the order like a push (contract section 5.10):
  by id, the earliest set-once fact standing, never refused.
"""

import datetime as dt
import re
from enum import StrEnum
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import AwareDatetime, Field, model_validator

from tamal_contracts.common import (
    Cents,
    Count,
    Model,
    Name,
    NonNegativeCents,
    Pct,
    PositiveCents,
    Qty,
    Text,
)
from tamal_contracts.common import NoteText as Note
from tamal_contracts.pos import Proof

TABLE_TOKEN_HEADER = "Tamal-Table-Token"
"""The header the guest page sends the table's token in: never a path or a query, which logs
keep."""
RECEIPT_KEY_HEADER = "Tamal-Receipt-Key"
GUEST_PAGE = "https://tamal.app/m#"
"""The QR's text is this plus the token: the token sits in the URL fragment, which a browser
never sends to a server or in a `Referer`."""
REFUND_PROOF_SUBJECT = "qr_refund"
"""A refund's PIN proof signs `tamal_contracts.pin.authorization_message(manager, device,
"qr_refund", payment_id, at)`: its own subject, so no reversal's proof (which a device pushes)
asks for money back, and no refund's proof marks a payment reversed through a push."""
REFUND_PROOF_MAX_AGE = dt.timedelta(minutes=5)
"""A refund's `at` may be at most this far from the server's clock, either way."""

_BASE64URL_128 = r"^[A-Za-z0-9_-]{21}[AQgw]$"  # 128 random bits: the last letter has 4 spare zeros
TableToken = Annotated[
    str,
    Field(
        pattern=_BASE64URL_128,
        description="128 random bits in base64url without padding (22 characters). The "
        "server keeps only its SHA-256.",
        examples=["q2sVb0mEYp9xK3TzA1cHfQ"],
    ),
]
ReceiptKey = Annotated[
    str,
    Field(
        pattern=_BASE64URL_128,
        description="128 random bits in base64url (22 characters), given only to the browser "
        "that started the checkout: it alone may read the receipt.",
    ),
]
HttpsUrl = Annotated[str, Field(max_length=2048, pattern=r"^https://[^\s]+$")]

# The one-time pay link of a check (TM-905, v0.55.0; decided by ERMO 2026-12-17) ----------------
PAY_LINK_HEADER = "Tamal-Pay-Link"
"""The header the guest page sends a pay link's token in, instead of the table's token, on
`GET /v1/guest/bill`, `POST /v1/guest/checkouts` and `GET /v1/guest/checkouts/{id}`."""
PAY_LINK_PAGE = "https://tamal.app/p#"
"""The pre-check's QR holds this plus the token (in the fragment, like the table's)."""
PAY_LINK_TTL = dt.timedelta(hours=3)
"""A link stops working this long after the server made it."""
PayLinkToken = TableToken


def pay_link_token(url: str) -> str | None:
    """The token of a pay link's URL, or None when the text is not one."""
    if not url.startswith(PAY_LINK_PAGE):
        return None
    token = url[len(PAY_LINK_PAGE) :]
    return token if re.fullmatch(_BASE64URL_128, token) else None


class PaymentProvider(StrEnum):
    stripe = "stripe"  # Connect Standard accounts, direct charges, hosted Checkout (first)
    mercado_pago = "mercado_pago"  # the fallback behind the same interface


class QrCheckoutState(StrEnum):
    """One attempt to pay one check. `capturing`: the payment is already in the order and the
    provider is asked to capture it."""

    open = "open"
    authorized = "authorized"
    capturing = "capturing"
    captured = "captured"
    cancelled = "cancelled"
    expired = "expired"
    failed = "failed"


class QrCheckoutOutcome(StrEnum):
    captured = "captured"
    cancelled = "cancelled"
    expired = "expired"
    failed = "failed"


class QrCheckoutStartedData(Model):
    """`OrderEvent.data` of a `qr_checkout_started` event: a guest started paying a check.
    Only the server writes it (by the system actor, on the system device)."""

    checkout_id: UUID
    check_id: UUID
    amount: PositiveCents = Field(
        description="What the check still owed when it started: its `due` less the table's credit."
    )
    tip: NonNegativeCents
    hold_until: AwareDatetime = Field(description="After this the checkout no longer holds.")


class QrCheckoutEndedData(Model):
    """`OrderEvent.data` of a `qr_checkout_ended` event. A check has an active QR checkout when
    it has a started event with no ended event of the same `checkout_id`, and its `hold_until`
    has not passed."""

    checkout_id: UUID
    outcome: QrCheckoutOutcome


# The guest page ------------------------------------------------------------------------------


class GuestPayBlock(StrEnum):
    """Why a check cannot be paid from the guest page now. The page then says "Pide la cuenta a
    tu mesero" (or, for `checkout_active`, follows that checkout)."""

    disabled = "disabled"  # the location has pay-at-table off
    stale = "stale"  # the server's copy may be behind a tablet (the freshness gate)
    nothing_due = "nothing_due"
    checkout_active = "checkout_active"  # someone at the table is paying this check now
    too_many_checkouts = "too_many_checkouts"  # 3 starts in 30 minutes on this check


class GuestBillState(StrEnum):
    open = "open"  # an order is open on the table now
    none = "none"  # nothing open: the page says "Gracias"


class GuestBillLine(Model):
    """A line as the guest sees it: never its note, who rang it, or a voided line."""

    name: Text
    qty: Qty
    modifiers: list[Text] = Field(default=[], description="The options' names, in order.")
    check_id: UUID | None = Field(
        description="The check the line is on; null when the order is split in equal parts, "
        "and for a dish with no seat in a split by seat (shared by every check, since v0.75.0). "
        "Since v0.127.0 (#1618) also null for a dish some checks share (`share_check_ids`); a "
        "check's bill lists it when that check is one of them, with the whole dish's amounts."
    )
    discount: NonNegativeCents = Field(description="Its own discount and its share of the order's.")
    amount: NonNegativeCents = Field(description="What it costs after discounts, with IVA.")


class GuestTipOption(Model):
    pct: Pct
    amount: NonNegativeCents = Field(
        description="`pct` percent of the check's `total`, rounded half up (money rule 16)."
    )


class GuestCheck(Model):
    """One check of the open order. Other payers show only as `paid`: never their method,
    reference or tip."""

    id: UUID
    seq: Count = Field(description="As printed: 'Cuenta 2'.")
    label: Text | None = None
    subtotal: NonNegativeCents
    discount: NonNegativeCents
    tax: NonNegativeCents
    total: NonNegativeCents
    paid: NonNegativeCents
    due: Cents = Field(
        description="What the check still owes: total - paid, less the credit of a check of the "
        "table paid above its own due; 0 when that covers it."
    )
    tip_options: list[GuestTipOption] = Field(
        description="The restaurant's presets on this check's total, those within `max_tip`."
    )
    max_tip: NonNegativeCents = Field(
        description="The largest tip this check takes from the guest page: the check's tips "
        "stay within `tamal_contracts.money.BIG_TIP_PCT` percent of its total (a bigger one "
        "needs a manager's PIN, which the guest page has not)."
    )
    can_pay: bool
    cannot_pay: GuestPayBlock | None = Field(description="Null exactly when `can_pay`.")
    checkout_active_until: AwareDatetime | None = Field(
        default=None, description="When `cannot_pay` is `checkout_active`: its hold's end."
    )

    @model_validator(mode="after")
    def _one_answer(self) -> Self:
        if self.can_pay == (self.cannot_pay is not None):
            raise ValueError("cannot_pay is set exactly when can_pay is false")
        return self


class GuestBill(Model):
    """`GET /v1/guest/bill`: the table's open bill as the guest may see it, from the server's
    merged copy. Poll it every `poll_seconds` while the page is open."""

    state: GuestBillState
    restaurant_name: Name
    location_name: Name
    table_label: Text
    currency: Literal["MXN"] = "MXN"
    fresh: bool = Field(
        description="False: a tablet may hold changes the server has not got yet; the page "
        "shows 'Puede no estar al día' and no check can be paid."
    )
    as_of: AwareDatetime
    poll_seconds: Count = 5
    lines: list[GuestBillLine] = []
    subtotal: NonNegativeCents = 0
    discount: NonNegativeCents = 0
    tax: NonNegativeCents = 0
    total: NonNegativeCents = 0
    paid: NonNegativeCents = 0
    due: Cents = 0
    checks: list[GuestCheck] = []

    @model_validator(mode="after")
    def _nothing_when_closed(self) -> Self:
        if self.state is GuestBillState.none and (self.lines or self.checks or self.total):
            raise ValueError("a table with nothing open shows no lines, checks or amounts")
        return self


class GuestCheckoutStart(Model):
    """`POST /v1/guest/checkouts`. The amount is not sent: the server charges what the check
    still owes on its own copy (its `due` less the table's credit, #1058)."""

    check_id: UUID
    tip: NonNegativeCents = 0


class GuestReceipt(Model):
    code: str = Field(
        pattern=r"^[A-Z0-9]{6}$",
        description="Random, per checkout: names it when the guest asks the restaurant or "
        "support. Proof of payment is the tablet's 'Pagado por QR', never this code.",
    )
    paid_at: AwareDatetime
    amount: PositiveCents
    tip: NonNegativeCents
    restaurant_name: Name
    table_label: Text


class GuestCheckout(Model):
    id: UUID
    check_id: UUID
    state: QrCheckoutState
    amount: PositiveCents = Field(description="Applied to the check. Without the tip.")
    tip: NonNegativeCents
    hold_until: AwareDatetime
    checkout_url: HttpsUrl | None = Field(
        description="The provider's hosted page, on the provider's domain, while `open`."
    )
    receipt: GuestReceipt | None = Field(description="Once `captured`.")

    @model_validator(mode="after")
    def _receipt_when_captured(self) -> Self:
        if (self.receipt is not None) != (self.state is QrCheckoutState.captured):
            raise ValueError("a checkout has a receipt exactly when it is captured")
        if self.checkout_url is not None and self.state is not QrCheckoutState.open:
            raise ValueError("only an open checkout has a checkout_url")
        return self


class GuestCheckoutStarted(Model):
    """The answer to a start: the checkout, and the key that alone reads its receipt later.
    A repeat under the same `Idempotency-Key` gets the same answer."""

    checkout: GuestCheckout
    receipt_key: ReceiptKey


# The restaurant's side -----------------------------------------------------------------------


class TablePayToken(Model):
    """A table's new token, shown once: the server keeps only its hash. Creating one ends the
    table's earlier token at once (a rotation)."""

    table_id: UUID
    token: TableToken
    url: HttpsUrl = Field(description="What the QR holds: `https://tamal.app/m#<token>`.")
    created_at: AwareDatetime


class CheckPayLink(Model):
    """`POST /v1/pos/orders/{order_id}/checks/{check_id}/pay-link` (TM-905): a one-time link to
    pay one check, made by the server when a tablet prints the pre-check; the tablet prints
    `url` as the QR. Shown once: the server keeps only the token's hash, and no table secret
    is ever stored on a tablet. A new link for the same check ends the earlier one at once,
    except one that already started a checkout: that one keeps reading its own checkout (the
    guest's page and receipt stay) until `expires_at`, and starts no other.
    The link is spent when the guest starts a checkout with it: a spent link starts no second
    checkout (the one same `401`) but still reads its check's bill and its own checkout (so the
    page follows it) until `expires_at`. A checkout that ends with no payment (declined,
    cancelled, expired) gives the link back if it is still the check's newest link, so one-time
    means one payment, not one try (decided by ERMO 2026-12-17). A paid link never comes back:
    once any checkout on it is captured, even late (after another checkout started on the
    link), no unpaid checkout gives it back. An unknown, expired,
    replaced (and unspent) or malformed link gets the one same `401` everywhere, and so does a
    request that sends both a link and a table token.
    The link finds its order by the order's id, never by the table, so a moved table or a second
    order on the table cannot send it to another bill.
    `amount` is what the check owed on the server's copy (its net due, #1058) when the link
    was made, for the tablet to show; the guest page charges what is owed when the guest
    starts, never a number from a tablet or from this field."""

    order_id: UUID
    check_id: UUID
    url: str = Field(
        max_length=2048,
        pattern=r"^https://tamal\.app/p#[A-Za-z0-9_-]{21}[AQgw]$",
        description="What the QR holds: `https://tamal.app/p#<token>`.",
    )
    amount: PositiveCents
    created_at: AwareDatetime
    expires_at: AwareDatetime

    @model_validator(mode="after")
    def _expires_later(self) -> Self:
        if self.expires_at <= self.created_at:
            raise ValueError("a link expires after it is made")
        return self


class TablePayTokenStatus(Model):
    """Which tables of a location have a live token (never the token)."""

    table_id: UUID
    created_at: AwareDatetime


class PaymentAccountStatus(StrEnum):
    not_connected = "not_connected"
    pending = "pending"  # the provider still checks the restaurant's details
    ready = "ready"
    restricted = "restricted"  # the provider stopped charges: the restaurant must act there


class QrPayBlocker(StrEnum):
    """What keeps a location from turning pay-at-table on."""

    account_not_ready = "account_not_ready"
    old_app_devices = "old_app_devices"  # a paired device's app does not know `qr` yet
    tables_without_token = "tables_without_token"


class PaymentAccount(Model):
    """The location's own account at the provider: the money goes there, never through Tamal."""

    location_id: UUID
    provider: PaymentProvider | None = None
    status: PaymentAccountStatus
    qr_pay_enabled: bool
    blockers: list[QrPayBlocker] = Field(
        default=[], description="Empty: pay-at-table can be turned on."
    )


class QrPayStatus(Model):
    """Since v0.48.0 (#900, proposed): only whether pay at the table is on at the location, for
    anyone who may read the catalog (a manager, who has no `settings.manage`). Never the account."""

    location_id: UUID
    qr_pay_enabled: bool


class PaymentAccountConnect(Model):
    provider: PaymentProvider = PaymentProvider.stripe


class PaymentAccountOnboarding(Model):
    """Where the owner connects or creates the account, on the provider's domain. The return
    address is the server's own, never one the caller sends. With an account already connected
    the link is for that same account (to finish or update its details): this route never
    replaces it (support does, audited)."""

    onboarding_url: HttpsUrl
    account: PaymentAccount


class PaymentAccountUpdate(Model):
    qr_pay_enabled: bool


class QrRefundRequest(Model):
    """A manager's full refund of a QR payment, from a tablet (contract section 9). The manager
    types their PIN for it on the device that asks: `authorization_proof` signs
    `authorization_message(authorized_by, device, "qr_refund", payment_id, at)`."""

    authorized_by: UUID
    authorization_proof: Proof
    at: AwareDatetime = Field(description="When the PIN was typed; within 5 minutes of now.")
    note: Note | None = None


class QrRefundState(StrEnum):
    requested = "requested"  # asked of the provider; the reversal arrives when it confirms
    refunded = "refunded"
    failed = "failed"


class QrRefund(Model):
    """At most one live refund per payment: a later request, whatever its `Idempotency-Key`,
    answers the one that is `requested` or `refunded` and asks the provider nothing. After a
    `failed` one, a new request starts a new refund. The provider's idempotency key is `id`."""

    id: UUID
    payment_id: UUID
    order_id: UUID
    amount: PositiveCents = Field(description="The payment's amount; the tip goes back too.")
    tip: NonNegativeCents
    state: QrRefundState
    requested_at: AwareDatetime


MAX_CHECKOUT_STARTS = 3
"""Starts a check takes in `CHECKOUT_STARTS_WINDOW`; then `too_many_checkouts`."""
CHECKOUT_STARTS_WINDOW = dt.timedelta(minutes=30)
