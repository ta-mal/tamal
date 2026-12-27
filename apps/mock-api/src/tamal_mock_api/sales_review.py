"""Held POS sales, the reconcile and the Tamal start date (contract 5.9, #312).

The mock serves a few example rows of the demo location, so a client can build the screens:
a sale held for 1 centavo paid over its total, an order merged away (by Marisol, the demo
manager) while it still had a payment, its emptied twin to acknowledge, a sale held because no
PIN proved who changed it, a sale whose payments do not add up, and (v0.8) yesterday's cash
shift that two tablets closed with different counts. Their orders and that shift are examples
only (`GET /v1/orders/{id}` does not know them). It remembers what was cleared, acknowledged
and set until it restarts.

ERMO's two rules of 2026-12-08 (docs/decisions/pos-sync.md and data-model.md) are answered as
the real API ships them (#346): who may act is `sales_review_rules` (`ownerdate`: a manager
can't clear a hold they took part in or can't be shown not to have, and never sets the date),
and a location with no date counts no POS sale (`warn`: `not_set`, with the warning).
"""

import datetime as dt
from dataclasses import dataclass, field
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Query

from tamal_contracts import pos as p
from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode, ErrorResponse, Page
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission as P
from tamal_contracts.permissions import permissions_of, pin_session_permissions
from tamal_contracts.pos import OrderStatus
from tamal_mock_api import demo
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.kit import (
    ApiError,
    CursorParam,
    IdempotencyKey,
    Limit,
    UserAuth,
    page,
    perm,
    user_bearer,
)
from tamal_mock_api.sales_review_rules import Caller as _Caller
from tamal_mock_api.sales_review_rules import Refusal, account, refuse
from tamal_pos_core.blind_count import may_see_drawer_cash

router = APIRouter(prefix="/v1/sales", tags=["Sales review"], dependencies=[Depends(user_bearer)])

SR_SALES_UNTIL = demo.TODAY - dt.timedelta(days=2)
"""The demo location's last day of Soft Restaurant sales, for the mock."""
FIRST_PAIRED_ON = demo.TODAY - dt.timedelta(days=1)
_YESTERDAY = demo.TODAY - dt.timedelta(days=1)


@dataclass(frozen=True, slots=True)
class _Row:
    order_id: UUID
    folio: str
    status: OrderStatus
    reason: s.ReviewReason
    total: int
    paid: int
    counted_total: int | None
    change_seq: int
    held_because: s.HoldCause | None = None
    merged_into: UUID | None = None
    business_date: dt.date = _YESTERDAY
    took_part: frozenset[UUID] = frozenset({demo.BETO, demo.ANA})
    """Who the order names (the real API's `order_staff`): the waiter and the cashier."""


_EXAMPLES = (
    _Row(
        demo.uid("review:overpaid"),
        "B-0031",
        OrderStatus.closed,
        s.ReviewReason.held,
        total=18500,
        paid=18501,
        counted_total=None,
        change_seq=7,
        held_because=s.HoldCause.sync_conflict,
    ),
    _Row(
        demo.uid("review:merged-paid"),
        "B-0032",
        OrderStatus.closed,
        s.ReviewReason.held,
        total=9000,
        paid=9000,
        counted_total=9000,
        change_seq=4,
        held_because=s.HoldCause.merged_into,
        merged_into=demo.OPEN_ORDER.id,
        took_part=frozenset({demo.BETO, demo.ANA, demo.MARISOL}),  # she merged the tables
    ),
    _Row(
        demo.uid("review:merged-away"),
        "B-0033",
        OrderStatus.cancelled,
        s.ReviewReason.merged_away,
        total=0,
        paid=0,
        counted_total=0,
        change_seq=3,
        merged_into=demo.OPEN_ORDER.id,
    ),
    _Row(
        demo.uid("review:unverified"),
        "B-0035",
        OrderStatus.closed,
        s.ReviewReason.held,
        total=12500,
        paid=12500,
        counted_total=None,
        change_seq=5,
        held_because=s.HoldCause.identity_unverified,
    ),
    _Row(  # #310: the waiter rang a 120-peso taco plate at 20; the menu says 120
        demo.uid("review:price"),
        "B-0036",
        OrderStatus.closed,
        s.ReviewReason.held,
        total=2000,
        paid=2000,
        counted_total=None,
        change_seq=2,
        held_because=s.HoldCause.price_changed,
    ),
    _Row(
        demo.uid("review:payments"),
        "B-0034",
        OrderStatus.closed,
        s.ReviewReason.payments_differ,
        total=24000,
        paid=20000,
        counted_total=24000,
        change_seq=9,
    ),
)
_BEFORE_CUTOVER = _Row(
    demo.CLOSED_ORDER.id,
    demo.CLOSED_ORDER.folio,
    demo.CLOSED_ORDER.status,
    s.ReviewReason.before_cutover,
    total=demo.CLOSED_ORDER.totals.total,
    paid=demo.CLOSED_ORDER.totals.paid,
    counted_total=None,
    change_seq=1,
    business_date=demo.CLOSED_ORDER.business_date,
)


def _received(device: UUID, minutes: int, counted: int | None) -> p.ShiftReceived:
    at = dt.datetime.combine(_YESTERDAY, dt.time(23), tzinfo=dt.UTC) + dt.timedelta(minutes=minutes)
    if counted is None:
        opening = p.ShiftOpening(
            device_id=device, opened_at=at, opened_by=demo.OPEN_SHIFT.opened_by,
            opening_float=100000,
        )  # fmt: skip
        return p.ShiftReceived(device_id=device, received_at=at, opening=opening)
    close = p.ShiftClose(
        at=at, by=demo.OPEN_SHIFT.opened_by, counted_cash=counted, expected_cash=114600,
        difference=counted - 114600, opening_float=100000,
    )  # fmt: skip
    return p.ShiftReceived(device_id=device, received_at=at, close=close)


_OWN_TABLET, _OTHER_TABLET = demo.DEVICES[0].id, demo.DEVICES[-1].id
# Yesterday's drawer: the other tablet sent an earlier close of 0.00, which is kept (the earliest
# close), and the shift's own tablet the real count of 1,150.00.
_HELD_SHIFT = (
    demo.uid("review:shift"),
    [
        _received(_OWN_TABLET, 0, None),
        _received(_OTHER_TABLET, 400, 0),
        _received(_OWN_TABLET, 480, 115000),
    ],
)
_SHIFT_SEQ = 12
_SHIFT_TOOK_PART = frozenset({demo.OPEN_SHIFT.opened_by})
"""Who opened and closed the example drawer: Beto, the cashier."""


@dataclass
class ReviewState:
    cutover: dt.date | None = None
    done: set[UUID] = field(default_factory=set)
    """The example rows cleared or acknowledged."""

    def reset(self) -> None:
        self.cutover = None
        self.done.clear()

    def rows(self, include_before_cutover: bool) -> list[_Row]:
        rows = [row for row in _EXAMPLES if row.order_id not in self.done]
        if include_before_cutover and (
            self.cutover is None or _BEFORE_CUTOVER.business_date < self.cutover
        ):
            rows.append(_BEFORE_CUTOVER)
        return sorted(rows, key=lambda row: (row.business_date, row.order_id))


REVIEW = ReviewState()


def _caller(auth: UserAuth) -> _Caller:
    """The person behind the request, as `GET /v1/me` reads the mock's tokens. Without
    `reports.read` the answer is `403 forbidden`, in the real API's words."""
    token = auth.credentials if auth else ""
    me = DEVICES.me(token)
    if me is not None:
        caller = _Caller(role=me.role, pin=me.session is SessionKind.pin)
    else:
        caller = account(token)
    _need(P.reports_read, caller)
    return caller


def _need(permission: P, caller: _Caller) -> None:
    if permission not in permissions_of(caller.role):
        raise ApiError(
            403,
            ErrorCode.forbidden,
            "Missing the permission for this operation.",
            "No tienes permiso para hacer esto.",
        )


def _approver(caller: Annotated[_Caller, Depends(_caller)]) -> _Caller:
    """The three writes need `sales.review` besides reading (#344); the role rule still decides
    who of those may do which."""
    _need(P.sales_review, caller)
    return caller


Caller = Annotated[_Caller, Depends(_caller)]
Approver = Annotated[_Caller, Depends(_approver)]


def _refusal(row: _Row, caller: _Caller, action: s.ReviewAction) -> Refusal | None:
    """Why the caller may not take `action` on the row (a held row's clear also asks whether
    the hold may be theirs, `sales_review_rules`)."""
    if action is not s.ReviewAction.clear:
        return caller.act_refusal(action)
    unverified = row.held_because is s.HoldCause.identity_unverified
    return caller.clear_refusal(row.took_part, unverified=unverified)


def _item(row: _Row, caller: _Caller) -> s.SalesReviewItem:
    action = s.ACTION_OF.get(row.reason)
    refusal = None if action is None else _refusal(row, caller, action)
    can_act = action is not None and refusal is None
    return s.SalesReviewItem(
        order_id=row.order_id,
        location_id=demo.LOC,
        business_date=row.business_date,
        folio=row.folio,
        status=row.status,
        reason=row.reason,
        held_because=row.held_because,
        merged_into_order_id=row.merged_into,
        total=row.total,
        paid=row.paid,
        counted_total=row.counted_total,
        change_seq=row.change_seq,
        action=action,
        can_act=can_act,
        cannot_act_es=None if refusal is None else refusal.message_es,
        why_es=s.why_es(row.reason, row.held_because),
    )


def _shift_refusal(caller: _Caller) -> Refusal | None:
    return caller.clear_refusal(_SHIFT_TOOK_PART, unverified=False)


def _shift_item(caller: _Caller) -> s.ShiftReviewItem:
    shift_id, received = _HELD_SHIFT
    refusal = _shift_refusal(caller)
    return s.ShiftReviewItem(
        shift_id=shift_id,
        location_id=demo.LOC,
        business_date=_YESTERDAY,
        status=p.ShiftStatus.closed,
        opening_float=100000,
        counted_cash=0,  # the kept close, while it is held
        received=received,
        change_seq=_SHIFT_SEQ,
        can_act=refusal is None,
        cannot_act_es=None if refusal is None else refusal.message_es,
        why_es=s.WHY_SHIFT_ES,
    )


def _cutover(
    caller: _Caller, recounting: tuple[dt.date, dt.date] | None = None
) -> s.LocationCutover:
    """`recounting`: the days a move just handed over, re-counted right after the answer."""
    day = REVIEW.cutover
    refusal = caller.set_refusal()
    return s.LocationCutover(
        recounting_from=recounting[0] if recounting else None,
        recounting_to=recounting[1] if recounting else None,
        recounting_es=s.recounting_es(*recounting) if recounting else None,
        location_id=demo.LOC,
        status=s.CutoverStatus.not_set if day is None else s.CutoverStatus.set,
        cutover_date=day,
        pos_counts_from=day,
        first_paired_on=FIRST_PAIRED_ON,
        sr_sales_until=SR_SALES_UNTIL,
        can_set=refusal is None,
        cannot_set_es=None if refusal is None else refusal.message_es,
        warning_es=s.WARNING_NOT_SET_ES if day is None else None,
    )


def _location(location_id: UUID | None) -> None:
    if location_id is not None and location_id != demo.LOC:
        raise ApiError(404, ErrorCode.not_found, "location not found", "No lo encontramos.")


_FORBIDDEN_403 = (
    "`forbidden`: no `reports.read` (a read) or no `sales.review` (a write, since v0.15: "
    "support has none), or a PIN session (these need the person's own account). "
    "`role_not_allowed`: the role may not do this at this location. `cannot_clear_own_hold`: "
    "the caller took part in the held order or cash shift, or that can't be ruled out (one "
    "of the three lines of contract 5.9). Who gets which follows ERMO's rule of 2026-12-08 "
    "(`ownerdate`, docs/decisions/pos-sync.md)."
)
_REVIEW_ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"model": ErrorResponse, "description": _FORBIDDEN_403},
    409: {
        "model": ErrorResponse,
        "description": "`version_conflict`: the order changed since the list showed it; "
        "show it again. `not_held` / `not_informational`: nothing to do with this row now "
        "(refresh the list).",
    },
    422: {
        "model": ErrorResponse,
        "description": "`validation_error`: a shift's decision does not fit it (since v0.8).",
    },
}
UPDATE_APP = "this app cannot show where a merge chain's lines go: update it to clear this sale"
UPDATE_APP_ES = "Para aprobar esta venta hay que actualizar la app."
"""#472 (v0.21.1): the clear of an app before v0.20 (no `lines_go_to_order_id` sent) of a held
merge whose lines would go past `merged_into_order_id`. Proposed words (the recommended
default); the mock's examples keep their lines, so it never answers them itself."""
_CLEAR_ERRORS: dict[int | str, dict[str, Any]] = {
    **_REVIEW_ERRORS,
    426: {
        "model": ErrorResponse,
        "description": "The app is too old: update it. Since v0.21.1 (#472) also "
        "`upgrade_required` when the body has no `lines_go_to_order_id` (an app before v0.20) "
        "and the held merge's lines would go past `merged_into_order_id`, down a merge chain: "
        "only an updated app shows where they go. Nothing is approved.",
    },
}
_CUTOVER_ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"model": ErrorResponse, "description": _FORBIDDEN_403},
    409: {
        "model": ErrorResponse,
        "description": "`sr_sales_on_or_after`: Soft Restaurant sales are loaded on that "
        "day or later (see `sr_sales_until`). `held_sales_in_range`: a day that would go "
        "back to Soft Restaurant has a held sale; clear it first. No move is refused for its "
        "size (`too_many_orders` is deprecated since v0.11).",
    },
}
_ROLE_LINE = (
    " Who may: an owner, admin or manager; a manager never clears a hold they took part in or "
    "can't be shown not to have (ERMO's decision of 2026-12-08, docs/decisions/pos-sync.md). "
    "Needs the person's own account, not a PIN session."
)
_DATE_LINE = (
    " Who may: an owner or admin only (ERMO's decision of 2026-12-08, "
    "docs/decisions/pos-sync.md). Needs the person's own account, not a PIN session."
)


@router.get(
    "/review",
    summary="POS sales held or not whole, to review",
    description="The reconcile for people: held sales (`clear`), merged-away orders "
    "(`acknowledge`) and sales whose facts are not whole yet (no action). `before_cutover` "
    "rows are left out unless asked for. Since v0.173.0 (#1743, the blind count): a held shift "
    "still open is listed only to someone who may reopen (`pos.reopen`), since its floats add "
    "up to what its drawer should hold.",
    **perm(P.reports_read),
)
def list_sales_review(
    caller: Caller,
    location_id: Annotated[
        UUID | None, Query(description="Omit for every location the caller sees.")
    ] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    include_before_cutover: Annotated[
        bool, Query(description="Also list POS sales from before the Tamal start date.")
    ] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[s.ReviewItem]:
    _location(location_id)
    rows: list[s.ReviewItem] = [_item(row, caller) for row in REVIEW.rows(include_before_cutover)]
    held = pin_session_permissions(caller.role) if caller.pin else permissions_of(caller.role)
    shift = _shift_item(caller)
    # #1743: a held shift still open only for who may reopen (the real API's `counted_only`)
    if _HELD_SHIFT[0] not in REVIEW.done and may_see_drawer_cash(
        held, counted=shift.status is p.ShiftStatus.closed
    ):
        rows.append(shift)
    rows = [
        row
        for row in sorted(rows, key=_listed)
        if (start is None or row.business_date >= start)
        and (end is None or row.business_date <= end)
    ]
    return page(rows, limit, cursor)


def _listed(row: s.ReviewItem) -> tuple[dt.date, UUID]:
    """By business date, then id (an order's or a shift's)."""
    return row.business_date, row.order_id if isinstance(row, s.SalesReviewItem) else row.shift_id


def _row(order_id: UUID) -> _Row:
    for row in _EXAMPLES:
        if row.order_id == order_id:
            return row
    raise ApiError(404, ErrorCode.not_found, "order not found", "No lo encontramos.")


def _invalid(message: str, message_es: str) -> ApiError:
    return ApiError(422, ErrorCode.validation_error, message, message_es)


def _clear_shift(body: s.SalesReviewDecision, caller: _Caller) -> s.SalesReviewResult:
    """A held shift: the decision says which float and count stand (contract 5.9, v0.8)."""
    shift_id, received = _HELD_SHIFT
    refuse(caller.act_refusal(s.ReviewAction.clear))
    decision = body.shift
    if decision is None:
        raise _invalid("a shift is cleared with `shift`", "Elige el fondo y el corte que valen.")
    # As the real API: whether the hold may be the caller's is asked only of the held shift at
    # the version the person saw; any other answer is the database's.
    done = shift_id in REVIEW.done
    if not done and body.change_seq == _SHIFT_SEQ:
        refuse(_shift_refusal(caller))
    # As app.pos_shift_clear_conflict: the version first (a clearance moves it), then held.
    if body.change_seq != _SHIFT_SEQ + (1 if done else 0):
        raise ApiError(
            409, ErrorCode.version_conflict, "the shift changed since it was listed",
            "Esta caja cambió desde que la viste. Revísala otra vez.",
        )  # fmt: skip
    if done:
        raise ApiError(
            409, ErrorCode.not_held, "the shift is not held",
            "Esta caja ya no está en revisión. Actualiza la lista.",
        )  # fmt: skip
    if decision.counted_cash is None:  # the example shift is closed
        raise _invalid("a closed shift needs `counted_cash`", "Escribe el corte que vale.")
    # As the real API (#368): a value a device sent, or the one that stands (what the row lists:
    # after an earlier clearance, its values), needs no reason.
    standing = _shift_item(caller)
    floats = {r.opening.opening_float for r in received if r.opening} | {standing.opening_float}
    counts = {r.close.counted_cash for r in received if r.close} | {standing.counted_cash}
    sent = decision.opening_float in floats and decision.counted_cash in counts
    if not sent and decision.reason is None:
        raise _invalid(
            "an amount no device sent and that does not stand needs `reason`",
            "Ningún dispositivo mandó ese monto. Escribe por qué es el correcto.",
        )
    REVIEW.done.add(shift_id)
    return s.SalesReviewResult(order_id=shift_id, outcome=s.ReviewOutcome.cleared)


def _decide(
    order_id: UUID, body: s.SalesReviewDecision, caller: _Caller, action: s.ReviewAction
) -> s.SalesReviewResult:
    if action is s.ReviewAction.clear and order_id == _HELD_SHIFT[0]:
        return _clear_shift(body, caller)
    row = _row(order_id)
    refuse(caller.act_refusal(action))
    if body.shift is not None:
        raise _invalid("`shift` is only for a shift", "Esta venta no es una caja.")
    held_as_seen = (
        row.reason is s.ReviewReason.held
        and row.order_id not in REVIEW.done
        and body.change_seq == row.change_seq
    )
    if action is s.ReviewAction.clear and held_as_seen:  # as the real API: only then
        refuse(_refusal(row, caller, action))
    if row.order_id in REVIEW.done or s.ACTION_OF.get(row.reason) is not action:
        if action is s.ReviewAction.clear:
            raise ApiError(
                409,
                ErrorCode.not_held,
                "the order is not held",
                "Esta venta ya no está en revisión. Actualiza la lista.",
            )
        raise ApiError(
            409,
            ErrorCode.not_informational,
            "only a merged_away row can be acknowledged",
            "Esta venta no se marca como vista: hay que revisarla. Actualiza la lista.",
        )
    # v0.20 (#457): the lines' destination the person saw, when sent. Every example here keeps
    # its lines (its merge went into an open order), so the row says null.
    lines_moved = (
        action is s.ReviewAction.clear
        and "lines_go_to_order_id" in body.model_fields_set
        and body.lines_go_to_order_id is not None
    )
    if body.change_seq != row.change_seq or lines_moved:
        raise ApiError(
            409,
            ErrorCode.version_conflict,
            "the order changed since it was listed",
            "Esta venta cambió desde que la viste. Revísala otra vez.",
        )
    REVIEW.done.add(row.order_id)
    outcome = (
        s.ReviewOutcome.cleared if action is s.ReviewAction.clear else s.ReviewOutcome.acknowledged
    )
    return s.SalesReviewResult(order_id=row.order_id, outcome=outcome)


@router.post(
    "/review/{order_id}/clear",
    summary="Clear a held sale",
    description="Approves the order as the person saw it (`change_seq`); its sales are then "
    "counted as it is now. The order's next flagged change is held again. Since v0.8 a held "
    "cash shift (a `shift` row) is cleared here too: its id in the path and `shift` in the "
    "body, the float and count that stand (`422 validation_error` when they do not fit the "
    "shift, or an amount that no device sent and that does not stand comes without a "
    "`reason`; since v0.12 the values that stand need none)." + _ROLE_LINE,
    responses=_CLEAR_ERRORS,
    **perm(P.sales_review),
)
def clear_held_sale(
    order_id: UUID,
    body: s.SalesReviewDecision,
    caller: Approver,
    idempotency_key: IdempotencyKey = None,
) -> s.SalesReviewResult:
    return _decide(order_id, body, caller, s.ReviewAction.clear)


@router.post(
    "/review/{order_id}/acknowledge",
    summary="Mark a merged-away order as seen",
    description="Only a `merged_away` row. The list leaves it out until the order changes "
    "again; no sale changes." + _ROLE_LINE,
    responses=_REVIEW_ERRORS,
    **perm(P.sales_review),
)
def acknowledge_sales_review(
    order_id: UUID,
    body: s.SalesReviewDecision,
    caller: Approver,
    idempotency_key: IdempotencyKey = None,
) -> s.SalesReviewResult:
    return _decide(order_id, body, caller, s.ReviewAction.acknowledge)


@router.get(
    "/cutovers",
    summary="Every location's Tamal start date",
    description="One row per location the caller sees.",
    **perm(P.reports_read),
)
def list_cutovers(caller: Caller) -> Page[s.LocationCutover]:
    return Page[s.LocationCutover](items=[_cutover(caller)])


@router.get(
    "/cutovers/{location_id}",
    summary="Read a location's Tamal start date",
    **perm(P.reports_read),
)
def get_cutover(location_id: UUID, caller: Caller) -> s.LocationCutover:
    _location(location_id)
    return _cutover(caller)


@router.put(
    "/cutovers/{location_id}",
    summary="Set, move or remove a location's Tamal start date",
    description="Before the date the location's Soft Restaurant data counts; from it on, its "
    "Tamal sales do. The days it moves are counted again; while some are, the answer and later "
    "reads name them (`recounting_from` to `recounting_to`, since v0.11) and sales totals "
    "leave them out. The mock re-counts right after its answer, which names them. The same "
    "date again changes nothing." + _DATE_LINE,
    responses=_CUTOVER_ERRORS,
    **perm(P.sales_review),
)
def set_cutover(location_id: UUID, body: s.CutoverUpdate, caller: Approver) -> s.LocationCutover:
    _location(location_id)
    refuse(caller.set_refusal())
    new, old = body.cutover_date, REVIEW.cutover
    if new == old:
        return _cutover(caller)
    if new is not None and new <= SR_SALES_UNTIL:
        raise ApiError(
            409,
            ErrorCode.sr_sales_on_or_after,
            "SR sales are applied on or after that date",
            f"Ya hay ventas de Soft Restaurant cargadas hasta el {SR_SALES_UNTIL:%d/%m/%Y}. "
            "Elige un día después.",
        )
    if old is not None and _held_from(old, new):
        raise ApiError(
            409,
            ErrorCode.held_sales_in_range,
            "a day that would go back to SR has a held sale",
            "Hay ventas en revisión en los días que volverían a Soft Restaurant. Revísalas "
            "primero.",
        )
    REVIEW.cutover = new
    # The days the move hands over, as app.pos_sales_set_cutover records them: from the earlier
    # date up to the day before the later one, or up to business tomorrow when one side is none;
    # the answer names them up to business today (later days have no sales yet).
    first = min(day for day in (old, new) if day is not None)
    last = (
        demo.TODAY + dt.timedelta(days=1)
        if old is None or new is None
        else max(old, new) - dt.timedelta(days=1)
    )
    last = min(last, demo.TODAY)
    return _cutover(caller, (first, last) if first <= last else None)


def _held_from(old: dt.date, new: dt.date | None) -> bool:
    """A held example dated in the days that go back to SR: from the old date up to the new
    one, or every day from the old date when the date is removed."""
    return any(
        row.reason is s.ReviewReason.held
        and row.order_id not in REVIEW.done
        and row.business_date >= old
        and (new is None or row.business_date < new)
        for row in _EXAMPLES
    )
