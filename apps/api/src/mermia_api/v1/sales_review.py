"""#312: held POS sales, the reconcile and each location's Tamal start date, for the back office
(docs/tamal/03-api-contract.md section 5.9; the mock is apps/mock-api `sales_review.py`).

- Account session only: the tenant and the person come from the session, the order or the
  location from the path, never from a body. Every operation covers only the caller's own
  locations (as `GET /v1/me` lists them, under row-level security): another location's order or
  id answers `404`, as another tenant's does. The database functions behind these routes run as
  the backend and do not filter by location: the queries in `sales_review_data` do.
- Who may act is `mermia_api.pos.sales_rules` (ERMO's two rules, one constant each). A PIN
  session reads but never acts; support and the POS roles read only.
- Each write and each refusal leaves an audit row (the database's for its own refusals; ours,
  through `app.api_audit`, for the rules'). A refusal is answered without rolling back, so its
  audit row stays. Clear and acknowledge take an `Idempotency-Key`; `PUT` is idempotent itself.
- Since contract v0.8 (#293) the list also has held cash shifts (`shift` rows) and `clear` takes
  them: `sales_review_shifts`.
"""

import datetime as dt
import logging
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, BackgroundTasks, Query
from fastapi.responses import JSONResponse
from pydantic import BaseModel

from mermia_api.pos import sales_approvals, sales_rules
from mermia_api.pos.sales_reproject import become_backend
from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorCode, ErrorResponse, Page
from tamal_contracts.identity import SessionKind
from tamal_contracts.permissions import Permission as P
from tamal_pos_core.blind_count import may_see_drawer_cash

from . import sales_review_data as data
from . import sales_review_shifts as shifts
from .core import perm
from .errors import ApiError, not_found, unavailable
from .pages import CursorParam, Limit
from .sales_review_data import Refused
from .sales_review_data import rule_refusal as _rule_refusal
from .session import Session, UserSession, db_url
from .writes import IdempotencyKey, audit, idempotent

log = logging.getLogger(__name__)

router = APIRouter(prefix="/sales", tags=["Sales review"])

RETRY_AFTER = 5
_BUSY = (psycopg.errors.LockNotAvailable, psycopg.errors.QueryCanceled)

CHANGED_ES = "Esta venta cambió desde que la viste. Revísala otra vez."
NOT_HELD_ES = "Esta venta ya no está en revisión. Actualiza la lista."
NOT_INFORMATIONAL_ES = "Esta venta no se marca como vista: hay que revisarla. Actualiza la lista."
UPDATE_APP = "this app cannot show where a merge chain's lines go: update it to clear this sale"
UPDATE_APP_ES = "Para aprobar esta venta hay que actualizar la app."
"""#472: an app before v0.20 clearing a held merge whose lines would go down a chain (proposed
words, the mock's: `tamal_mock_api.sales_review.UPDATE_APP_ES`)."""
HELD_IN_RANGE_ES = (
    "Hay ventas en revisión en los días que volverían a Soft Restaurant. Revísalas primero."
)


def sr_sales_es(until: dt.date | None) -> str:
    if until is None:
        return "Ya hay ventas de Soft Restaurant cargadas en ese día. Elige un día después."
    return (
        f"Ya hay ventas de Soft Restaurant cargadas hasta el {until:%d/%m/%Y}. "
        "Elige un día después."
    )


def _refused(s_: Session, exc: Refused) -> JSONResponse:
    s_.conn.execute("set local role authenticated")
    if exc.record is not None:
        action, entity_type, entity_id, after = exc.record
        audit(s_, action, entity_type, entity_id, after=after)
    body = exc.error.body.model_copy(update={"request_id": s_.request_id})
    return JSONResponse(
        ErrorResponse(error=body).model_dump(mode="json"), status_code=exc.error.status
    )


def _who(s_: Session) -> data.Who:
    c = s_.caller
    return data.Who(c.tenant_id, c.user_id, c.role, c.session is SessionKind.pin)


def _scope(s_: Session) -> list[UUID]:
    """The caller's locations, read as the person: row-level security decides."""
    return [r[0] for r in s_.conn.execute("select id from public.location order by id").fetchall()]


@contextmanager
def _backend(s_: Session) -> Iterator[None]:
    """The rest of the request's transaction as the backend, then back to the person."""
    try:
        become_backend(s_.conn)
        yield
    except _BUSY as exc:
        log.warning("sales review: the location is busy (%s), answered 503", exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None
    s_.conn.execute("set local role authenticated")


def _answer(s_: Session, run: Callable[[], JSONResponse]) -> JSONResponse:
    try:
        return run()
    except Refused as exc:
        return _refused(s_, exc)


def _conflict(code: ErrorCode, message: str, es: str) -> ApiError:
    return ApiError(409, code, message, es)


_ERRORS: dict[int | str, dict[str, Any]] = {
    403: {"model": ErrorResponse, "description": "`forbidden`, `role_not_allowed` or "
          "`cannot_clear_own_hold` (contract 5.9)."},
    404: {"model": ErrorResponse, "description": "`not_found`: not there, or not your location."},
    409: {"model": ErrorResponse, "description": "See contract 5.9."},
    422: {"model": ErrorResponse, "description": "`validation_error`: a shift's decision does "
          "not fit it, or `shift` on an order (since v0.8)."},
}  # fmt: skip
_CLEAR_ERRORS: dict[int | str, dict[str, Any]] = {
    **_ERRORS,
    426: {"model": ErrorResponse, "description": "The app is too old: update it. Since v0.21.1 "
          "(#472) also `upgrade_required` when the body has no `lines_go_to_order_id` (an app "
          "before v0.20) and the held merge's lines would go past `merged_into_order_id`, down "
          "a merge chain: only an updated app shows where they go. Nothing is approved."},
}  # fmt: skip


# The list -------------------------------------------------------------------------------------


@router.get("/review", summary="POS sales held or not whole, to review", **perm(P.reports_read))
def list_sales_review(
    s_: UserSession,
    location_id: Annotated[
        UUID | None, Query(description="Omit for every location the caller sees.")
    ] = None,
    start: Annotated[dt.date | None, Query(description="First business date.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date.")] = None,
    include_before_cutover: Annotated[bool, Query()] = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[s.ReviewItem]:
    """Orders and (since v0.8) held cash shifts, merged by business date then id: each kind is
    read past the cursor up to `limit + 1`, so the first `limit + 1` of both are all there."""
    s_.require(P.reports_read)
    scope = _scope(s_)
    if location_id is not None and location_id not in scope:
        raise not_found("location")
    after = data.after_cursor(cursor)
    who = _who(s_)
    with _backend(s_):
        orders = data.rows(
            s_.conn, who, scope, location=location_id, start=start, end=end,
            before=include_before_cutover, after=after, limit=limit + 1,
        )  # fmt: skip
        held_shifts = shifts.rows(
            s_.conn, who, scope, location=location_id, start=start, end=end, after=after,
            limit=limit + 1,
            counted_only=not may_see_drawer_cash(s_.caller.permissions, counted=False),
        )  # fmt: skip
    items: list[s.ReviewItem] = sorted([*orders, *held_shifts], key=data.listed)
    more = len(items) > limit
    items = items[:limit]
    return Page[s.ReviewItem](items=items, next_cursor=data.cursor_of(items[-1]) if more else None)


# Clear and acknowledge ------------------------------------------------------------------------


def _decide(
    s_: UserSession,
    order_id: UUID,
    body: s.SalesReviewDecision,
    key: str | None,
    action: s.ReviewAction,
) -> JSONResponse:
    s_.require(P.sales_review)
    scope = _scope(s_)
    who = _who(s_)
    refused_action = (
        "pos_sales.hold_refused" if action is s.ReviewAction.clear
        else "pos_sales.gap_acknowledge_refused"
    )  # fmt: skip

    def refuse(r: sales_rules.Refusal) -> Refused:
        return Refused(
            _rule_refusal(r), (refused_action, "pos_order", order_id, {"reason": r.reason})
        )

    def run() -> BaseModel:
        with _backend(s_):
            conn = s_.conn
            location = data.order_location(conn, who.tenant_id, order_id)
            if location is None and action is s.ReviewAction.clear:
                at = shifts.location_of(conn, who.tenant_id, order_id)
                if at is not None and at in scope:  # another location's: 404 as an unknown id
                    return shifts.clear(conn, who, order_id, at, body)
            if location is None or location not in scope:
                raise not_found("order")
            first = sales_rules.act_refusal(who.role, pin=who.pin, action=action)
            if first is not None:
                raise refuse(first)
            if body.shift is not None:
                raise shifts.not_a_shift()
            if action is s.ReviewAction.clear and sales_rules.needs_own_check(who.role):
                # The clear's own lock, taken first: no push changes the hold or who took part
                # between this check and the clear (busy: 503).
                conn.execute("select app.lock_sync(%s, %s)", (who.tenant_id, location))
                if data.held_at(conn, who.tenant_id, order_id, body.change_seq):
                    own = sales_rules.own_holds(conn, who.tenant_id, who.user_id, [order_id])
                    if order_id in own:
                        raise refuse(own[order_id])
            if action is s.ReviewAction.clear:
                done = sales_approvals.clear_hold_in(
                    conn,
                    who.tenant_id,
                    order_id,
                    change_seq=body.change_seq,
                    user_id=who.user_id,
                    lines_go_to=body.lines_go_to_order_id,
                    check_lines="lines_go_to_order_id" in body.model_fields_set,
                )
            else:
                done = sales_approvals.acknowledge_in(
                    conn, who.tenant_id, order_id, change_seq=body.change_seq, user_id=who.user_id
                )
            _raise_for(done.code)
            still = data.rows(conn, who, scope, location=location, order=order_id, before=True)
        outcome = (
            s.ReviewOutcome.cleared if action is s.ReviewAction.clear
            else s.ReviewOutcome.acknowledged
        )  # fmt: skip
        return s.SalesReviewResult(
            order_id=order_id, outcome=outcome, still_listed=still[0] if still else None
        )

    op = f"POST /v1/sales/review/{order_id}/{action.value}"
    return _answer(s_, lambda: idempotent(s_, key, op, body, run, status=200))


def _raise_for(code: str) -> None:
    """The database's answer to a clear or an acknowledge, when it did not do it."""
    if code in ("cleared", "acknowledged"):
        return
    if code == "not_found":
        raise not_found("order")
    if code == "forbidden":  # its own audit row is written: answer with a commit
        raise Refused(_rule_refusal(sales_rules.ROLE_NOT_ALLOWED), None)
    if code == "changed":
        raise _conflict(
            ErrorCode.version_conflict, "the order changed since it was listed", CHANGED_ES
        )
    if code == "update_app":  # #472: a 409 here would come back on every reload
        raise ApiError(426, ErrorCode.upgrade_required, UPDATE_APP, UPDATE_APP_ES)
    if code == "not_held":
        raise _conflict(ErrorCode.not_held, "the order is not held", NOT_HELD_ES)
    if code == "not_informational":
        raise _conflict(
            ErrorCode.not_informational, "only a merged_away row can be acknowledged",
            NOT_INFORMATIONAL_ES,
        )  # fmt: skip
    raise RuntimeError(f"unexpected answer from the database: {code}")


@router.post(
    "/review/{order_id}/clear",
    summary="Clear a held sale",
    description="Approves the order as the person saw it (`change_seq`); its sales are then "
    "counted as it is now. Since v0.8 a held cash shift (a `shift` row) is cleared here too: its "
    "id in the path and `shift` in the body, the float and count that stand. Who may: "
    "`mermia_api.pos.sales_rules` (ERMO's decision of 2026-12-08, `ownerdate`).",
    response_model=s.SalesReviewResult,
    responses=_CLEAR_ERRORS,
    **perm(P.sales_review),
)
def clear_held_sale(
    order_id: UUID,
    body: s.SalesReviewDecision,
    s_: UserSession,
    idempotency_key: IdempotencyKey = None,
) -> JSONResponse:
    return _decide(s_, order_id, body, idempotency_key, s.ReviewAction.clear)


@router.post(
    "/review/{order_id}/acknowledge",
    summary="Mark a merged-away order as seen",
    description="Only a `merged_away` row. The list leaves it out until the order changes again.",
    response_model=s.SalesReviewResult,
    responses=_ERRORS,
    **perm(P.sales_review),
)
def acknowledge_sales_review(
    order_id: UUID,
    body: s.SalesReviewDecision,
    s_: UserSession,
    idempotency_key: IdempotencyKey = None,
) -> JSONResponse:
    return _decide(s_, order_id, body, idempotency_key, s.ReviewAction.acknowledge)


# The Tamal start date -------------------------------------------------------------------------


@router.get("/cutovers", summary="Every location's Tamal start date", **perm(P.reports_read))
def list_cutovers(s_: UserSession) -> Page[s.LocationCutover]:
    s_.require(P.reports_read)
    scope = _scope(s_)
    with _backend(s_):
        items = [data.cutover(s_.conn, _who(s_), loc) for loc in scope]
    return Page[s.LocationCutover](items=items)


@router.get(
    "/cutovers/{location_id}", summary="Read a location's Tamal start date", **perm(P.reports_read)
)
def get_cutover(location_id: UUID, s_: UserSession) -> s.LocationCutover:
    s_.require(P.reports_read)
    if location_id not in _scope(s_):
        raise not_found("location")
    with _backend(s_):
        return data.cutover(s_.conn, _who(s_), location_id)


@router.put(
    "/cutovers/{location_id}",
    summary="Set, move or remove a location's Tamal start date",
    description="The days it moves are counted again. The same date again changes nothing. "
    "Who may: an owner or admin only (`mermia_api.pos.sales_rules`, ERMO's decision of "
    "2026-12-08, `ownerdate`).",
    response_model=s.LocationCutover,
    responses=_ERRORS,
    **perm(P.sales_review),
)
def set_cutover(
    location_id: UUID, body: s.CutoverUpdate, s_: UserSession, tasks: BackgroundTasks
) -> JSONResponse:
    """The date, its audit row and the days it moves commit with the request (TM-314); those
    days are re-counted in short chunks after the answer, on a connection of their own, and
    count as missing days until then (the hourly job finishes a re-count that did not)."""
    s_.require(P.sales_review)
    if location_id not in _scope(s_):
        raise not_found("location")
    who = _who(s_)

    def run() -> JSONResponse:
        refusal = sales_rules.set_refusal(who.role, pin=who.pin)
        if refusal is not None:
            after = {"reason": refusal.reason, "cutover_date": _iso(body.cutover_date)}
            raise Refused(
                _rule_refusal(refusal),
                ("pos_sales.cutover_refused", "location", location_id, after),
            )
        with _backend(s_):
            read = _set(s_, who, location_id, body.cutover_date)
        tasks.add_task(sales_approvals.finish_cutover_after, db_url(), who.tenant_id, location_id)
        return JSONResponse(read.model_dump(mode="json"))

    return _answer(s_, run)


def _set(s_: Session, who: data.Who, location_id: UUID, day: dt.date | None) -> s.LocationCutover:
    conn = s_.conn
    before = data.dates(conn, who.tenant_id, location_id)
    auto = day is None and (
        sales_rules.removal_target(before.first_paired_on, before.sr_sales_until) is not None
    )
    if auto:  # `autostart`: a removed date goes back to the first pairing
        day = before.first_paired_on
    done = sales_approvals.set_cutover_in(
        conn, who.tenant_id, location_id, day, user_id=who.user_id
    )
    if done.code == "not_found":
        raise not_found("location")
    if done.code == "forbidden":
        raise Refused(_rule_refusal(sales_rules.ROLE_NOT_ALLOWED), None)
    if done.code == "sr_sales_on_or_after":
        raise Refused(_conflict(ErrorCode.sr_sales_on_or_after, "SR sales are applied on or after "
                                "that date", sr_sales_es(before.sr_sales_until)), None)  # fmt: skip
    if done.code == "held_orders":
        raise Refused(_conflict(ErrorCode.held_sales_in_range, "a day that would go back to SR "
                                "has a held sale", HELD_IN_RANGE_ES), None)  # fmt: skip
    if done.code not in ("set", "unchanged"):
        raise RuntimeError(f"unexpected answer from the database: {done.code}")
    if (
        auto
        and conn.execute(
            """update public.pos_sales_cutover set set_by = null
           where tenant_id = %s and location_id = %s and set_by is not null returning 1""",
            (who.tenant_id, location_id),
        ).fetchone()
    ):
        conn.execute("set local role authenticated")
        audit(s_, "pos_sales.cutover_autostart", "location", location_id,
              after={"cutover_date": _iso(day), "rule": "autostart"})  # fmt: skip
        become_backend(conn)
    return data.cutover(conn, who, location_id)


def _iso(day: dt.date | None) -> str | None:
    return None if day is None else day.isoformat()
