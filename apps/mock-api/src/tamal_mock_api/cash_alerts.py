"""#1998 (proposed, recommended default "falta-motivo"): the mock's `cash_difference` alerts, with
the rule of the real API's `app.alert_problems` (contract section 6).

A cash shift closed in the last 7 days whose standing close counted other than what it should hold
(`counted_cash - expected_cash`, the closing device's figures) is one alert, named after who
counted and carrying their reason (`ShiftClose.note`). Only who holds `reports.read` reads it, as
`pos_shift` itself. Browser tests share one mock: a scoped caller (`X-Mock-Scope`) sees only the
drawers of the tablets its own QRs paired, so a test's corte never shows in another's Alertas."""

import datetime as dt
from collections.abc import Iterable, Mapping
from decimal import Decimal
from typing import Annotated
from uuid import UUID

from fastapi import Depends
from pydantic import JsonValue

from tamal_contracts import finance as f
from tamal_contracts import pos as p
from tamal_contracts.permissions import Permission
from tamal_mock_api.devices import DEVICES
from tamal_mock_api.inventory import SCOPE
from tamal_mock_api.kit import UserAuth
from tamal_mock_api.routes_core import me_of
from tamal_mock_api.state import STATE

WINDOW = dt.timedelta(days=7)
"""How long after its close a drawer's difference stays an alert."""
UNNAMED = "alguien"
"""Who counted, when the team no longer knows them."""

type Problem = tuple[UUID | None, f.AlertSubjectKind, Decimal, dict[str, JsonValue]]


def cash_problems(
    shifts: Iterable[p.Shift], names: Mapping[UUID, str], now: dt.datetime
) -> dict[tuple[f.AlertKind, UUID], Problem]:
    """Each closed drawer that differs, by shift; how bad is the difference either way."""
    found: dict[tuple[f.AlertKind, UUID], Problem] = {}
    for s in shifts:
        close = s.close
        if s.status is not p.ShiftStatus.closed or close is None or close.at <= now - WINDOW:
            continue
        difference = close.counted_cash - close.expected_cash
        if difference == 0:
            continue
        found[f.AlertKind.cash_difference, s.id] = (
            s.location_id,
            f.AlertSubjectKind.shift,
            Decimal(abs(difference)),
            {
                "shift_id": str(s.id),
                "business_date": s.business_date.isoformat(),
                "closed_at": close.at.isoformat(),
                "staff_id": str(close.by),
                "staff_name": names.get(close.by, UNNAMED),
                "counted_cash": close.counted_cash,
                "expected_cash": close.expected_cash,
                "difference": difference,
                "note": close.note,
            },
        )
    return found


def scope_cash() -> dict[tuple[f.AlertKind, UUID], Problem]:
    """The caller's scope's drawers (every drawer without a scope)."""
    scope = SCOPE.get()
    devices = None if scope is None else {d.id for d in DEVICES.devices_in(scope)}
    shifts = [s for _, s in STATE.shifts.values() if devices is None or s.device_id in devices]
    return cash_problems(shifts, STATE.roster.names(), dt.datetime.now(dt.UTC))


def sees_shifts(auth: UserAuth) -> bool:
    return Permission.reports_read in me_of(auth.credentials if auth else "").permissions


SeesShifts = Annotated[bool, Depends(sees_shifts)]
