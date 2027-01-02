"""TM-212: the alerts on the real API (docs/tamal/03-api-contract.md section 6).

- The rules are SQL (`migrations/20261225110000_alerts.sql`): `app.refresh_alerts()` makes the rows
  match what is wrong now, in the transaction that reads them. One read at a time does it: another
  that arrives meanwhile shows the rows as they are.
- Rows are read as the caller: row-level security keeps `cash_difference` (#1998, a closed
  shift's count against what its drawer should hold) to `reports.read` and every other kind but
  `low_stock` to `costing.read`, and a branch's to who sees it. A row without `data` is the
  earlier plan's and is never shown.
- `POST` and `DELETE /v1/alerts/{id}/ack` need an account that is not `support`; an alert that ended
  is answered as it is.
"""

from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query

from tamal_contracts import finance as f
from tamal_contracts.alerts import alert_text
from tamal_contracts.common import Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import not_found, unavailable
from .finance import RETRY_AFTER, STATEMENT_TIMEOUT, log
from .inventory import _refused, _run
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .stock import _needs, _see_location

router = APIRouter()
TAG = "Alerts"

_ALERT = """
select a.id, a.location_id, a.kind, a.severity, a.status,
  coalesce(a.ingredient_id, a.menu_item_id, a.stock_count_id, a.shift_id), a.data, a.created_at,
  case a.status when 'resolved' then a.updated_at else now() end,
  a.acknowledged_by, a.acknowledged_at, trim_scale(a.value)
from public.alert a
where a.tenant_id = %(tenant)s and a.data is not null
"""
_AT = " and (%(loc)s::uuid is null or a.location_id = %(loc)s or a.location_id is null)"
_SUBJECT = {
    f.AlertKind.low_stock: f.AlertSubjectKind.ingredient,
    f.AlertKind.price_increase: f.AlertSubjectKind.ingredient,
    f.AlertKind.margin_breach: f.AlertSubjectKind.menu_item,
    f.AlertKind.inventory_variance: f.AlertSubjectKind.stock_count,
    f.AlertKind.cash_difference: f.AlertSubjectKind.shift,
}


def _alert(r: tuple[Any, ...]) -> f.Alert:
    kind = f.AlertKind(r[2])
    title, body = alert_text(kind, r[6])
    return f.Alert(
        id=r[0],
        location_id=r[1],
        kind=kind,
        severity=r[3],
        status=r[4],
        title_es=title,
        body_es=body,
        subject_kind=_SUBJECT[kind],
        subject_id=r[5],
        data=r[6],
        first_seen_at=r[7],
        last_seen_at=r[8],
        acknowledged_by=r[9],
        acknowledged_at=r[10],
        level=r[11],
    )


_NOT_NOW = (  # out of time, or (the first read ever) a count was being undone
    psycopg.errors.QueryCanceled,
    psycopg.errors.DeadlockDetected,
    psycopg.errors.ForeignKeyViolation,
)


def _refresh(s: Session) -> None:
    s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
    s.conn.execute("select app.refresh_alerts()")


def open_alerts(s: Session, location_id: UUID | None) -> int:
    """How many the list would show as open (the dashboard's number). Without a refresh in time it
    counts the rows as they are: the dashboard never loses its figures for it."""
    try:
        with s.conn.transaction():
            _refresh(s)
    except _NOT_NOW:
        log.warning("alerts: no refresh within %s, the dashboard counts as is", STATEMENT_TIMEOUT)
    row = s.conn.execute(
        f"select count(*) from ({_ALERT}{_AT} and a.status = 'open') x",
        {"tenant": s.caller.tenant_id, "loc": location_id},
    ).fetchone()
    return int(row[0]) if row else 0


@router.get(
    "/alerts",
    tags=[TAG],
    summary="List alerts",
    dependencies=[_needs(P.alerts_read)],
    **perm(P.alerts_read),
)
def list_alerts(
    s: UserSession,
    location_id: Annotated[
        UUID | None, Query(description="None = every location you can see.")
    ] = None,
    status: Annotated[f.AlertStatus | None, Query()] = None,
    kind: Annotated[f.AlertKind | None, Query()] = None,
    limit: Limit = 50,
    cursor: CursorParam = None,
) -> Page[f.Alert]:
    s.require(P.alerts_read)
    if location_id is not None:
        _see_location(s, location_id)
    try:
        _refresh(s)
    except _NOT_NOW:
        log.warning("alerts: no refresh within %s, answered 503", STATEMENT_TIMEOUT)
        raise unavailable(RETRY_AFTER) from None
    rows = s.conn.execute(
        _ALERT
        + _AT
        + """ and a.id > %(after)s and (%(kind)s::text is null or a.kind = %(kind)s)
  and case when %(status)s::text is null then a.status <> 'resolved' else a.status = %(status)s end
order by a.id limit %(limit)s""",
        {
            "tenant": s.caller.tenant_id,
            "loc": location_id,
            "after": after(cursor),
            "kind": kind,
            "status": status,
            "limit": limit + 1,
        },
    ).fetchall()
    return page([_alert(r) for r in rows], limit, lambda a: a.id)


def _see(s: Session, id: UUID, seen: bool, body: f.AlertAck | None = None) -> f.Alert:
    if P.alerts_read not in s.caller.permissions:
        raise _refused(s, "alert", id)

    def write() -> psycopg.Cursor[Any]:
        return s.conn.execute(
            "select app.set_alert_seen(%s, %s, %s, %s, %s)",
            (id, seen, body and body.note, s.request_id, body and body.level),
        )

    _run(s, "alert", id, "", write)
    row = s.conn.execute(
        _ALERT + " and a.id = %(id)s", {"tenant": s.caller.tenant_id, "id": id}
    ).fetchone()
    if row is None:
        raise not_found("alert")
    return _alert(row)


@router.post("/alerts/{id}/ack", tags=[TAG], summary="Mark an alert as seen", **perm(P.alerts_read))
def acknowledge_alert(id: UUID, body: f.AlertAck, s: UserSession) -> f.Alert:
    return _see(s, id, True, body)


@router.delete(
    "/alerts/{id}/ack", tags=[TAG], summary="Mark an alert as not seen", **perm(P.alerts_read)
)
def reopen_alert(id: UUID, s: UserSession) -> f.Alert:
    return _see(s, id, False)
