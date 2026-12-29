"""#2000 (proposed, recommended default (waiter loop r101) "cortes-anteriores"): who reads which
closed shift's corte, so a jammed or lost paper corte can be read again and reprinted.

Caja's "Cortes anteriores" (and Reportes > Turnos de caja on a tablet) list the closed shifts of
the last days with `GET /v1/closed-shifts` and open one with `GET /v1/closed-shifts/{id}`. Both
need `pos.shift` (whoever opens and closes a drawer). Someone who also reads reports
(`reports.read`: an owner, an admin or a manager) reads every closed shift of their locations; a
cashier only the shifts she opened (`Shift.opened_by`, the corte's "Cajero"). An open shift is
never read here: what its drawer should hold stays `pos.reopen`'s (`blind_count`), through
`GET /v1/shifts/{id}`.
"""

from collections.abc import Collection, Iterable
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Shift

READS_OWN_CORTES = Permission.pos_shift
"""The permission the routes need: whoever opens and closes a drawer."""

READS_EVERY_CORTE = Permission.reports_read
"""With it, every closed shift of the caller's locations; without it, only one's own."""

PAST_CORTES_DAYS = 7
"""How many business days back the tablet's list reaches (the issue asks for at least 7)."""


def _holds(permissions: Iterable[Permission | str], wanted: Permission) -> bool:
    return any(str(p) == wanted.value for p in permissions)


def reads_past_cortes(permissions: Iterable[Permission | str]) -> bool:
    """True when a holder of `permissions` may call the routes at all."""
    return _holds(permissions, READS_OWN_CORTES)


def reads_every_corte(permissions: Iterable[Permission | str]) -> bool:
    """True when a holder of `permissions` reads every closed shift, not only their own."""
    return _holds(permissions, READS_EVERY_CORTE)


def may_read_past_corte(
    permissions: Iterable[Permission | str], own_staff: Collection[UUID], shift: Shift
) -> bool:
    """True when a holder of `permissions`, whose own POS staff rows are `own_staff`, may read
    `shift`'s corte here: it is closed (counted), and the caller reads every corte or opened it."""
    held = list(permissions)
    if shift.close is None or not reads_past_cortes(held):
        return False
    return reads_every_corte(held) or shift.opened_by in own_staff
