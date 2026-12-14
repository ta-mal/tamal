"""Held POS sales, the reconcile and each location's Tamal start date (contract v0.6, #312).

The back office's half of TM-291: an order whose change was flagged keeps its last clean
sales facts until a person clears it; a `merged_away` row is information a person marks as
seen; and a location's POS sales count in reports only from its Tamal start date (the
cut-over date). docs/tamal/03-api-contract.md section 5.9.

Two rules ERMO decided on 2026-12-08 (docs/decisions/pos-sync.md and data-model.md):

1. Who may clear a hold or set the date (`ownerdate`): an owner or admin clears any hold and
   sets the date; a manager clears a hold except one they took part in or can't be shown not
   to have, and never sets the date. Every row says whether the caller may act on it
   (`can_act`, `can_set`) and, when not, why in Spanish; a refused call answers `403` with
   `role_not_allowed` or `cannot_clear_own_hold`.
2. What a location with no date counts (`warn`): no POS sale, `CutoverStatus.not_set` with a
   warning, until a date is set. `from_first_pairing` (the option not taken) stays in the enum,
   since removing it would break a client, but no server answers it.

Since v0.15 (#344) the three writes need the permission `sales.review` (owner, admin, manager;
never a PIN session) instead of `reports.read`; the reads still need `reports.read`.

Since v0.16 (#310, ERMO 2026-12-10, "Flag any change") a line charged at another price than the
menu's is held too (`HoldCause.price_changed`), and cleared like any other hold.
"""

import datetime as dt
from enum import StrEnum
from typing import Annotated, Literal, Self
from uuid import UUID

from pydantic import Field, model_validator

from tamal_contracts.common import Model, NonNegativeCents
from tamal_contracts.common import NoteText as Note
from tamal_contracts.pos import OrderStatus, ShiftReceived, ShiftStatus

ChangeSeq = Annotated[
    int,
    Field(
        strict=True,
        ge=0,
        le=2**53 - 1,
        description="The order's version as the list showed it. Send it back to clear or "
        "acknowledge: if the order changed since, the answer is `409 version_conflict` and "
        "nothing is approved unseen.",
    ),
]
SpanishText = Annotated[str, Field(min_length=1, max_length=300)]


class ReviewReason(StrEnum):
    """Why an order is in the list. Only `held` and `merged_away` ask a person to act."""

    held = "held"  # a flagged change: its facts keep the last clean version (`held_because`)
    merged_away = "merged_away"  # emptied by a merge; its ticket keeps its voids, no sale
    payments_differ = "payments_differ"  # its payments do not add up to its total
    unknown_item = "unknown_item"  # a line of an item the menu does not have is left out
    refused = "refused"  # the database refused its facts; a re-project retries
    out_of_window = "out_of_window"  # its business date is outside the location's days
    out_of_bounds = "out_of_bounds"  # a figure is past what the reports can hold
    missing = "missing"  # a closed or cancelled order has no ticket yet
    stale = "stale"  # its ticket does not say what the order says
    before_cutover = "before_cutover"  # before the start date: that day the SR data counts


class HoldCause(StrEnum):
    """What holds a `held` order: the first of its flags, in this order, or the merge."""

    permission_missing = "permission_missing"
    sync_conflict = "sync_conflict"
    identity_unverified = "identity_unverified"
    price_changed = "price_changed"  # since v0.16 (#310): a line off the menu price that day
    merged_into = "merged_into"  # merged into another order while it still had lines or payments
    totals_mismatch = "totals_mismatch"  # a shift only (v0.35, #732): closed with no count rows


class ReviewAction(StrEnum):
    clear = "clear"  # POST /v1/sales/review/{order_id}/clear
    acknowledge = "acknowledge"  # POST /v1/sales/review/{order_id}/acknowledge


ACTION_OF: dict[ReviewReason, ReviewAction] = {
    ReviewReason.held: ReviewAction.clear,
    ReviewReason.merged_away: ReviewAction.acknowledge,
}
"""The one action each reason takes. Every other reason heals by itself (a re-project, a
push, a menu item) or needs support: no person's click changes it."""

_SOON = "Si sigue aquí mañana, avisa a soporte."
WHY_ES: dict[ReviewReason | HoldCause, str] = {
    HoldCause.permission_missing: "Alguien hizo un cambio sin el permiso necesario. "
    "No cuenta en tus reportes hasta que lo revises.",
    HoldCause.sync_conflict: "Las tabletas no coinciden en esta cuenta o los pagos no "
    "cuadran con el total. No cuenta en tus reportes hasta que la revises.",
    HoldCause.identity_unverified: "No sabemos quién hizo este cambio: nadie escribió su PIN. "
    "No cuenta en tus reportes hasta que lo revises.",
    # Proposed wording (#310, 2026-12-10): ERMO decided the rule, not this text.
    HoldCause.price_changed: "Se registró un producto a un precio distinto al del menú. "
    "No cuenta en tus reportes hasta que lo revises.",
    # Proposed wording (#456, 2026-12-10): ERMO decided the rule (lines move to the other order,
    # the payment stays), not this text.
    # Proposed wording (#485): the products stay when the order the merge ends in is held, is
    # still open, or is at another location, so the line names that order and the condition.
    HoldCause.merged_into: "Esta cuenta se juntó con otra, pero aún tiene productos o "
    "pagos. Si la apruebas y está cobrada, sus productos pasan a la cuenta final de la unión, "
    "si es de esta sucursal y cuenta completa en tus reportes; si no, se quedan aquí. El pago "
    "se queda aquí. Mientras no la revises, puede contarse dos veces.",
    # Proposed wording (#732, 2026-12-14): ERMO decided no rule yet, not this text.
    HoldCause.totals_mismatch: "El corte de esta caja no se contó billete por billete o sus "
    "montos no cuadran. Revisa el corte y confirma el monto correcto.",
    ReviewReason.merged_away: "Esta cuenta se juntó con otra. Solo guarda sus cancelaciones "
    "y, si lo tiene, su pago, y no suma ventas. Márcala como vista.",
    ReviewReason.payments_differ: "Los pagos no suman lo mismo que el total de la cuenta. "
    "Revisa los cobros en la tableta.",
    ReviewReason.unknown_item: "Tiene productos que no están en tu menú. Esos productos no "
    "cuentan en tus reportes.",
    ReviewReason.refused: f"No pudimos sumar esta venta a tus reportes. Lo intentamos otra "
    f"vez solos. {_SOON}",
    ReviewReason.out_of_window: f"La fecha de esta venta está fuera de los días de la "
    f"sucursal, así que no cuenta. {_SOON}",
    ReviewReason.out_of_bounds: f"Esta venta trae cantidades demasiado grandes, así que no "
    f"cuenta. {_SOON}",
    ReviewReason.missing: f"Esta venta todavía no está en tus reportes. Lo intentamos otra "
    f"vez solos. {_SOON}",
    ReviewReason.stale: f"Tus reportes todavía no tienen el último cambio de esta venta. Lo "
    f"intentamos otra vez solos. {_SOON}",
    ReviewReason.before_cutover: "Es de antes de tu fecha de inicio en Tamal, o todavía no "
    "eliges una. Ese día cuentan tus datos de Soft Restaurant, no las ventas de Tamal.",
}
"""The plain-Spanish line a row carries in `why_es`: a held row by its cause, any other by
its reason. The real server and the mock say the same."""


def why_es(reason: ReviewReason, held_because: HoldCause | None = None) -> str:
    return WHY_ES[held_because if held_because is not None else reason]


WHY_SHIFT_ES = (
    "Las tabletas mandaron otro fondo inicial u otro corte para esta caja. Revisa los montos y "
    "elige el correcto."
)
"""`why_es` of a `shift` row (since v0.8)."""

WHY_SHIFT_RECOUNT_ES = WHY_ES[HoldCause.totals_mismatch]
"""`why_es` of a `shift` row held only by `totals_mismatch` (since v0.35, #732)."""


class SalesReviewItem(Model):
    """One POS order whose sales facts are held, not whole, or worth a look
    (`GET /v1/sales/review`). Sorted by business date, then order id."""

    kind: Literal["order"] = Field(
        default="order", description="Since v0.8 the list also has `shift` rows."
    )
    order_id: UUID
    location_id: UUID
    business_date: dt.date
    folio: str
    status: OrderStatus
    reason: ReviewReason
    held_because: HoldCause | None = Field(
        default=None, description="Set exactly when `reason` is `held`."
    )
    merged_into_order_id: UUID | None = Field(
        default=None,
        description="The order it went into: set for `held_because` `merged_into` and for "
        "`merged_away`, null otherwise.",
    )
    lines_go_to_order_id: UUID | None = Field(
        default=None,
        description="Since v0.20 (#457): for a closed order held `merged_into`, the order a "
        "clearance moves its lines into now: the end of its merge chain (A into B into C "
        "gives C), when that order's sale counts at the same location. Null: a clearance "
        "keeps the lines in this order (no such order), and always for any other row. Send "
        "it back in `SalesReviewDecision.lines_go_to_order_id`.",
    )
    total: NonNegativeCents = Field(description="The order's total now, with IVA, no tip.")
    paid: NonNegativeCents = Field(description="Its live payments now, without tips.")
    counted_total: NonNegativeCents | None = Field(
        description="What the reports count for it today (its last clean version). Null: "
        "the reports do not have it at all."
    )
    change_seq: ChangeSeq
    action: ReviewAction | None = Field(
        description="What a person can do with this row: `clear` for `held`, `acknowledge` "
        "for `merged_away`, null for every other reason (no click changes it)."
    )
    can_act: bool = Field(
        description="Whether the caller may take `action` on this row, from their own "
        "account (never a PIN session). Who may (ERMO's decision of 2026-12-08, `ownerdate`, "
        "docs/decisions/pos-sync.md): an owner or admin; a manager acknowledges any "
        "`merged_away` row and clears a hold except one they took part in, one no proven PIN "
        "is behind, or any while no staff row at the location is linked to their account "
        "(`cannot_clear_own_hold`, contract 5.9); other roles never. The server answers it "
        "per row, so the app greys the button out instead of guessing. Always false when "
        "`action` is null."
    )
    cannot_act_es: SpanishText | None = Field(
        default=None,
        description="Why the caller may not, in plain Spanish. Set exactly when `action` is "
        "set and `can_act` is false.",
    )
    why_es: SpanishText = Field(description="Why it is in the list, in plain Spanish.")

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (self.reason is ReviewReason.held) != (self.held_because is not None):
            raise ValueError("held_because is set exactly when reason is held")
        merged = self.held_because is HoldCause.merged_into or (
            self.reason is ReviewReason.merged_away
        )
        if merged != (self.merged_into_order_id is not None):
            raise ValueError("merged_into_order_id is set exactly for a merge")
        if self.lines_go_to_order_id is not None and (
            self.held_because is not HoldCause.merged_into or self.status is not OrderStatus.closed
        ):
            raise ValueError("lines_go_to_order_id is only for a closed order held merged_into")
        if self.action is not ACTION_OF.get(self.reason):
            raise ValueError("action follows the reason (ACTION_OF)")
        if self.action is None and self.can_act:
            raise ValueError("can_act needs an action")
        if (self.cannot_act_es is not None) != (self.action is not None and not self.can_act):
            raise ValueError("cannot_act_es is set exactly when an action is refused")
        return self


class ShiftReviewItem(Model):
    """A cash shift held because devices sent another opening or close (`sync_conflict`,
    since v0.8, #293). Listed with the orders in `GET /v1/sales/review`, by business date;
    cleared through the same `clear`, with `SalesReviewDecision.shift`. Every value a device
    sent is in `received`, with who pushed it and when."""

    kind: Literal["shift"] = "shift"
    shift_id: UUID
    location_id: UUID
    business_date: dt.date
    status: ShiftStatus
    reason: Literal[ReviewReason.held] = ReviewReason.held
    held_because: Literal[HoldCause.sync_conflict, HoldCause.totals_mismatch] = (
        HoldCause.sync_conflict
    )
    opening_float: NonNegativeCents = Field(
        description="The float that stands today: the last resolution's, else the kept one."
    )
    counted_cash: NonNegativeCents | None = Field(
        description="The count that stands today, the same way. Null: the shift is open."
    )
    received: list[ShiftReceived] = Field(
        description="Every opening and close the server received for the shift: its "
        "`received`, and its standing recount (`Shift.recount`, since v0.8.1) when `received` "
        "no longer has it."
    )
    change_seq: ChangeSeq
    action: Literal[ReviewAction.clear] = ReviewAction.clear
    can_act: bool = Field(description="As `SalesReviewItem.can_act`.")
    cannot_act_es: SpanishText | None = Field(
        default=None, description="Why the caller may not. Set exactly when `can_act` is false."
    )
    why_es: SpanishText = Field(description="Why it is in the list, in plain Spanish.")

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (self.cannot_act_es is not None) != (not self.can_act):
            raise ValueError("cannot_act_es is set exactly when can_act is false")
        if (self.status is ShiftStatus.open) != (self.counted_cash is None):
            raise ValueError("counted_cash is null exactly when the shift is open")
        return self


ReviewItem = Annotated[SalesReviewItem | ShiftReviewItem, Field(discriminator="kind")]
"""One row of `GET /v1/sales/review` (since v0.8): an order or a shift, told apart by `kind`."""


class ShiftDecision(Model):
    """What a person decides for a held shift: the float and the count that stand. Pick one
    of the values in `ShiftReviewItem.received`, or enter another one with a `reason`."""

    opening_float: NonNegativeCents
    counted_cash: NonNegativeCents | None = Field(
        description="Required for a closed shift; null for an open one (`422` otherwise)."
    )
    reason: Note | None = Field(
        default=None,
        description="Required when an amount is none a device sent (`422` otherwise).",
    )


class SalesReviewDecision(Model):
    """The body of a clear or an acknowledge: the version of the order the person saw."""

    change_seq: ChangeSeq
    shift: ShiftDecision | None = Field(
        default=None,
        description="Since v0.8: set exactly to clear a `shift` row; the path then carries "
        "the shift's id. Null for an order.",
    )
    lines_go_to_order_id: UUID | None = Field(
        default=None,
        description="Since v0.20 (#457): the row's `lines_go_to_order_id` as the person saw "
        "it (null included), for a clear. When sent and the order's lines would now go "
        "elsewhere (the merge chain or the order at its end changed), the answer is "
        "`409 version_conflict` and nothing is approved: show the row again. Not sent (apps "
        "before v0.20, which show only `merged_into_order_id`): a clear whose lines would go "
        "to another order than that one (down a chain) is refused the same way.",
    )


class ReviewOutcome(StrEnum):
    cleared = "cleared"  # its facts were re-projected from the order as it is now
    acknowledged = "acknowledged"  # left out until its money or the row changes (#460)


class SalesReviewResult(Model):
    order_id: UUID
    outcome: ReviewOutcome
    still_listed: SalesReviewItem | None = Field(
        default=None,
        description="The row the list shows for this order now, when it still has one (for "
        "example `payments_differ` after a clearance). Null: it left the list.",
    )


class CutoverStatus(StrEnum):
    """Which POS sales of a location count in reports. With no date the server answers
    `not_set` (ERMO's decision of 2026-12-08, `warn`, docs/decisions/data-model.md)."""

    set = "set"  # a person set a date: POS sales count from `cutover_date` on
    not_set = "not_set"  # no date: no POS sale counts (SR data only), and `warning_es` says so
    # the option not taken (`autostart`): POS counting from the first pairing. Kept so no
    # client breaks; no server answers it.
    from_first_pairing = "from_first_pairing"


class LocationCutover(Model):
    """A location's Tamal start date (`GET /v1/sales/cutovers`): before it the location's
    Soft Restaurant data counts; from it on, its Tamal sales do."""

    location_id: UUID
    status: CutoverStatus
    cutover_date: dt.date | None = Field(
        description="The date a person set. Null: none set (`status` says what counts)."
    )
    pos_counts_from: dt.date | None = Field(
        description="The first business date whose POS sales count in reports. Null: none "
        "count. Equals `cutover_date` when one is set."
    )
    first_paired_on: dt.date | None = Field(
        description="The business date its first tablet was paired. Null: none yet."
    )
    sr_sales_until: dt.date | None = Field(
        description="The last business date with Soft Restaurant sales loaded. A new date "
        "must be after it (`409 sr_sales_on_or_after` otherwise). Null: none loaded."
    )
    can_set: bool = Field(
        description="Whether the caller may set, move or remove it: an owner or admin only "
        "(ERMO's decision of 2026-12-08, docs/decisions/pos-sync.md); the server answers it."
    )
    cannot_set_es: SpanishText | None = Field(
        default=None, description="Why not, in plain Spanish. Set exactly when `can_set` is false."
    )
    warning_es: SpanishText | None = Field(
        default=None,
        description="What the app shows while it matters, in plain Spanish: set when no "
        "POS sale counts (`not_set`), or when they count from a date nobody chose.",
    )
    recounting_from: dt.date | None = Field(
        default=None,
        description="Since v0.11: the first day still being re-counted after a move of the "
        "date, as the server finds it when it answers; since v0.13.1 only days that have POS "
        "orders count, so days before the tablets sold are not named. Sales totals leave "
        "the pending days out and "
        "detail that includes them may still change until it is done (usually seconds; a "
        "re-count cut short is finished by the hourly job). Null: nothing left to re-count up "
        "to the location's business today.",
    )
    recounting_to: dt.date | None = Field(
        default=None,
        description="Since v0.11: the last day still being re-counted, never after the "
        "location's business today (later days have no sales yet). Set exactly when "
        "`recounting_from` is, and not before it.",
    )
    recounting_es: SpanishText | None = Field(
        default=None,
        description="Since v0.11: what the app shows while the re-count runs, in plain "
        "Spanish (`recounting_es()`). Set exactly when `recounting_from` is.",
    )

    @model_validator(mode="after")
    def _consistent(self) -> Self:
        if (self.recounting_from is None) != (self.recounting_to is None):
            raise ValueError("a re-count names its first and last day")
        if (self.recounting_es is None) != (self.recounting_from is None):
            raise ValueError("recounting_es is set exactly while a re-count runs")
        if (
            self.recounting_from is not None
            and self.recounting_to is not None
            and self.recounting_from > self.recounting_to
        ):
            raise ValueError("a re-count's first day is not after its last")
        if (self.status is CutoverStatus.set) != (self.cutover_date is not None):
            raise ValueError("cutover_date is set exactly when status is set")
        if self.status is CutoverStatus.set and self.pos_counts_from != self.cutover_date:
            raise ValueError("a set date is where POS starts counting")
        if (self.status is CutoverStatus.not_set) != (self.pos_counts_from is None):
            raise ValueError("pos_counts_from is null exactly when no POS sale counts")
        if self.status is CutoverStatus.not_set and self.warning_es is None:
            raise ValueError("a location whose POS sales do not count carries a warning")
        if (self.cannot_set_es is not None) != (not self.can_set):
            raise ValueError("cannot_set_es is set exactly when can_set is false")
        return self


class CutoverUpdate(Model):
    """`PUT /v1/sales/cutovers/{location_id}`. The same date again changes nothing."""

    cutover_date: dt.date | None = Field(
        description="The new Tamal start date; null removes it. Required: send null on purpose."
    )


WARNING_NOT_SET_ES = (
    "Las ventas de Tamal de esta sucursal todavía no cuentan en tus reportes. Elige desde qué "
    "día empiezan a contar."
)
WARNING_FROM_FIRST_PAIRING_ES = (
    "Las ventas de Tamal cuentan desde el día en que se vinculó la primera tableta. Si antes "
    "usabas Soft Restaurant, elige tu fecha de inicio."
)
_MONTHS_ES = (
    "enero",
    "febrero",
    "marzo",
    "abril",
    "mayo",
    "junio",
    "julio",
    "agosto",
    "septiembre",
    "octubre",
    "noviembre",
    "diciembre",
)


def days_es(first: dt.date, last: dt.date) -> str:
    """A span of days in Spanish: "del 1 de diciembre", "del 1 al 3 de diciembre", "del 28 de
    noviembre al 3 de diciembre"; the years only when they differ. The SQL readers' `recounting`
    flag words its days the same way (`app.fmt_days_es`)."""

    def day(d: dt.date, year: bool) -> str:
        return f"{d.day} de {_MONTHS_ES[d.month - 1]}" + (f" de {d.year}" if year else "")

    if first == last:
        return f"del {day(first, False)}"
    if (first.year, first.month) == (last.year, last.month):
        return f"del {first.day} al {day(last, False)}"
    years = first.year != last.year
    return f"del {day(first, years)} al {day(last, years)}"


def recounting_es(first: dt.date, last: dt.date) -> str:
    """`LocationCutover.recounting_es` for a re-count of the days from `first` to `last`."""
    return (
        f"Estamos recalculando las ventas {days_es(first, last)} por el cambio de fecha de "
        "inicio. Las cifras de esos días pueden cambiar mientras tanto."
    )


CANNOT_SET_ES = "Solo el dueño o un administrador pueden cambiar la fecha de inicio."
# A manager may not set the date (`ownerdate`, ERMO's decision of 2026-12-08).
# The three lines of `403 cannot_clear_own_hold` (`ownerdate`, v0.10.2, #347): the hold
# may be the manager's own (they took part in the order or the cash shift: opened it, sold,
# gave a discount, opened or closed the drawer...), or that can't be ruled out.
CANNOT_CLEAR_OWN_ES = (
    "No puedes liberar una cuenta o una caja en la que participaste. Pídeselo al dueño o a un "
    "administrador."
)
UNVERIFIED_ES = (
    "No podemos confirmar quién hizo este cambio, así que no puedes liberarlo. Pídeselo al "
    "dueño o a un administrador."
)
"""An unproven PIN is behind the hold (`identity_unverified`), or the stored record can't be
read: only an owner or admin clears it."""
UNLINKED_ES = (
    "Tu usuario todavía no está vinculado a tu PIN en esta sucursal, así que no podemos "
    "confirmar si participaste. Pídeselo al dueño o a un administrador."
)
"""The manager's account has no staff row linked at the location: whether they took part is
unknown."""
ROLE_NOT_ALLOWED_ES = (
    "Tu puesto no permite hacer esto en esta sucursal. Pídeselo al dueño o a un administrador."
)
"""A role that may not act at this location (`role_not_allowed`): support or a POS role. A
manager setting the date gets `CANNOT_SET_ES` instead."""
ACCOUNT_NEEDED_ES = "Entra con tu cuenta para hacer esto, no con tu PIN."
"""A PIN session reads the list but never clears, acknowledges or sets the date."""
