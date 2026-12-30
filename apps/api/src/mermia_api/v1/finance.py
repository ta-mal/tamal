"""TM-193: the back office reads and writes expense categories and expenses on the real API
(docs/tamal/03-api-contract.md, the finance routes; the mock is apps/mock-api `routes_erp.py`).

- Every route needs `finance.read` (reads) or `finance.write` (writes) on an ACCOUNT session: a
  waiter, a manager or a PIN session gets `403` first, logged as `finance.refused` with ids only,
  and the database rechecks it (`migrations/20261214150000_expenses_api.sql` has the rules).
  Python only maps: the checks, the business day, the audit row and the drawer's expenses are SQL.
- `POST` (`201`, `Idempotency-Key` replays the first answer), `PATCH` (a `version` that is not the
  row's is `409 version_conflict`) and `DELETE` (`204`). A category with expenses is not deleted:
  `409` that says to deactivate it. An expense that came from a POS drawer changes only its
  category and description, and is never deleted (`409`).
- Recurring expenses (TM-194, `migrations/20261214170000_recurring_expenses_api.sql`): a change of
  amount from a later day ends the row and starts a new one, and the answer is the NEW row;
  DELETE ends a started one (it stops charging from today) and removes one that has not started.
- Another tenant's id, or an expense at a location outside the caller's, is `404`.
"""

import datetime as dt
import logging
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

import psycopg
from fastapi import APIRouter, Query, Response
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb

from tamal_contracts import finance as f
from tamal_contracts.common import ErrorCode, ErrorDetail, Page
from tamal_contracts.permissions import Permission as P

from .core import perm
from .errors import ApiError, forbidden, not_found, unavailable
from .inventory import _REFUSED_BY_CATALOG, _RESPONSES, CHECK_ES, IncludeInactive, _no_nulls
from .pages import CursorParam, Limit, after, page
from .session import Session, UserSession
from .writes import IdempotencyKey, idempotent

log = logging.getLogger(__name__)
router = APIRouter()
TAG = "Finance"
STATEMENT_TIMEOUT = "10s"  # as the POS shift report: a slow answer is a 503, not a hung request
RETRY_AFTER = 5

CATEGORY_IN_USE_ES = (
    "Esta categoría ya tiene gastos. Desactívala en lugar de borrarla:"
    " deja de ofrecerse y el historial se conserva."
)
CATEGORY_CHANGED_ES = "Esta categoría cambió desde que la viste. Revísala otra vez."
EXPENSE_CHANGED_ES = "Este gasto cambió desde que lo viste. Revísalo otra vez."
DRAWER_ES = (
    "Este gasto salió de la caja: solo puedes cambiar su categoría y su descripción, y no se borra."
    " Si fue un error, corrígelo en la caja."
)
_EXPENSE_NULLABLE = frozenset({"description", "supplier_id", "receipt_file_id"})
_CATEGORY_NAME_TAKEN = "expense_category_tenant_id_name_key"

RECURRING_CHANGED_ES = "Este costo fijo cambió desde que lo viste. Revísalo otra vez."
_RECURRING_NULLABLE = frozenset({"ends_on"})
_RECURRING = (
    "id, location_id, category_id, name, amount, period, proration, starts_on, ends_on, version"
)

PAYROLL_CHANGED_ES = "Esta nómina cambió desde que la viste. Revísala otra vez."
_PAYROLL_NULLABLE = frozenset({"area", "note"})
_PAYROLL = "id, location_id, period_start, period_end, amount, area, note, version"

TERMINAL_CHANGED_ES = "Esta terminal cambió desde que la viste. Revísala otra vez."
_TERMINAL_NULLABLE = frozenset({"ends_on"})
_TERMINAL = "id, location_id, name, fee_pct, starts_on, ends_on, version"

_CATEGORY = "id, name, kind, is_active, version, color"
_EXPENSE = (
    "id, location_id, category_id, amount, business_date, payment_method, description, supplier_id,"
    " receipt_file_id, cash_movement_id, created_by, created_at, version"
)


def _category(r: tuple[Any, ...]) -> f.ExpenseCategory:
    return f.ExpenseCategory(
        id=r[0], name=r[1], kind=r[2], is_active=r[3], version=r[4], color=r[5]
    )


def _expense(r: tuple[Any, ...]) -> f.Expense:
    return f.Expense(
        id=r[0], location_id=r[1], category_id=r[2], amount=r[3], business_date=r[4],
        payment_method=r[5], description=r[6], supplier_id=r[7], receipt_file_id=r[8],
        cash_movement_id=r[9], created_by=r[10], created_at=r[11], version=r[12],
    )  # fmt: skip


def _recurring(r: tuple[Any, ...]) -> f.RecurringExpense:
    return f.RecurringExpense(
        id=r[0], location_id=r[1], category_id=r[2], name=r[3], amount=r[4], period=r[5],
        proration=r[6], starts_on=r[7], ends_on=r[8], version=r[9],
    )  # fmt: skip


def _payroll(r: tuple[Any, ...]) -> f.PayrollEntry:
    return f.PayrollEntry(
        id=r[0], location_id=r[1], period_start=r[2], period_end=r[3], amount=r[4], area=r[5],
        note=r[6], version=r[7],
    )  # fmt: skip


def _terminal(r: tuple[Any, ...]) -> f.CardTerminal:
    return f.CardTerminal(
        id=r[0], location_id=r[1], name=r[2], fee_pct=r[3], starts_on=r[4], ends_on=r[5],
        version=r[6],
    )  # fmt: skip


def _refused(s: Session, noun: str, id: UUID | None) -> ApiError:
    log.warning(
        "finance.refused kind=%s tenant=%s user=%s role=%s id=%s request=%s",
        noun, s.caller.tenant_id, s.caller.user_id, s.caller.role.value, id, s.request_id,
    )  # fmt: skip
    return forbidden()


def _need(s: Session, permission: P, noun: str, id: UUID | None = None) -> None:
    if permission not in s.caller.permissions:
        raise _refused(s, noun, id)


def _run(s: Session, noun: str, id: UUID | None, in_use_es: str, call: Callable[[], Any]) -> Any:
    """A call to the database, its refusals as the API's answers."""
    try:
        return call()
    except psycopg.errors.InsufficientPrivilege:
        raise _refused(s, noun, id) from None
    except psycopg.errors.NoDataFound:
        raise not_found(noun) from None
    except psycopg.errors.RestrictViolation as exc:
        raise ApiError(
            409,
            ErrorCode.conflict,
            f"The {noun} cannot change that.",
            exc.diag.message_hint or in_use_es,  # an overlap says which entry it clashes with
        ) from None
    except psycopg.errors.UniqueViolation as exc:
        if exc.diag.constraint_name != _CATEGORY_NAME_TAKEN:
            raise ApiError(
                409, ErrorCode.conflict, f"The {noun} already exists.", CHECK_ES
            ) from None
        raise ApiError(
            409,
            ErrorCode.conflict,
            "Another category has this name.",
            "Ya hay una categoría con ese nombre. Usa otro nombre.",
        ) from None
    except _REFUSED_BY_CATALOG as exc:
        field = (
            exc.diag.message_detail
            if isinstance(exc, psycopg.errors.InvalidParameterValue)
            else None
        )
        raise ApiError(
            422,
            ErrorCode.validation_error,
            f"The catalog refuses this {noun}.",
            exc.diag.message_hint or CHECK_ES,  # a rule that has its own Spanish sentence says it
            details=[ErrorDetail(field=field, message="refused")] if field else [],
        ) from None


def _one(
    s: Session, sql: str, make: Callable[[Any], Any], noun: str, id: UUID, noun_es: str
) -> Any:
    """One row by id through a read function (403 first; no row is 404)."""
    rows = _run(
        s, noun, id, noun_es, lambda: s.conn.execute(sql, (id, after(None), True, 1)).fetchall()
    )
    if not rows:
        raise not_found(noun)
    return make(rows[0])


_CATEGORY_ONE = f"select {_CATEGORY} from app.read_expense_categories(%s, %s, %s, %s)"
_EXPENSE_ONE = f"select {_EXPENSE} from app.read_expenses(%s, %s, %s)"


def _read_category(s: Session, id: UUID) -> f.ExpenseCategory:
    got: f.ExpenseCategory = _one(s, _CATEGORY_ONE, _category, "expense category", id, CHECK_ES)
    return got


def _read_expense(s: Session, id: UUID) -> f.Expense:
    rows = _run(
        s, "expense", id, CHECK_ES,
        lambda: s.conn.execute(_EXPENSE_ONE, (id, after(None), 1)).fetchall(),
    )  # fmt: skip
    if not rows:
        raise not_found("expense")
    return _expense(rows[0])


def _read_recurring(s: Session, id: UUID) -> f.RecurringExpense:
    rows = _run(
        s, "recurring expense", id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_RECURRING} from app.read_recurring_expenses(%s, %s, %s, %s)",
            (id, after(None), True, 1),
        ).fetchall(),
    )  # fmt: skip
    if not rows:
        raise not_found("recurring expense")
    return _recurring(rows[0])


def _read_payroll(s: Session, id: UUID) -> f.PayrollEntry:
    rows = _run(
        s, "payroll entry", id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_PAYROLL} from app.read_payroll_entries(%s, %s, %s)", (id, after(None), 1)
        ).fetchall(),
    )  # fmt: skip
    if not rows:
        raise not_found("payroll entry")
    return _payroll(rows[0])


def _read_terminal(s: Session, id: UUID) -> f.CardTerminal:
    got: f.CardTerminal = _one(
        s, f"select {_TERMINAL} from app.read_card_terminals(%s, %s, %s, %s)", _terminal,
        "card terminal", id, CHECK_ES,
    )  # fmt: skip
    return got


def _create(
    s: Session, noun: str, sql: str, body: Any, key: str | None, route: str,
    read: Callable[[Session, UUID], Any], in_use_es: str, needs: P = P.finance_write,
) -> JSONResponse:  # fmt: skip
    _need(s, needs, noun)

    def create() -> Any:
        row = _run(
            s, noun, None, in_use_es,
            lambda: s.conn.execute(
                f"select id from app.{sql}(%s, %s)",
                (Jsonb(body.model_dump(mode="json")), s.request_id),
            ).fetchone(),
        )  # fmt: skip
        return read(s, row[0])

    return idempotent(s, key, route, body, create)


def _update(
    s: Session, noun: str, sql: str, id: UUID, body: Any, nullable: frozenset[str],
    read: Callable[[Session, UUID], Any], in_use_es: str, changed_es: str,
    needs: P = P.finance_write,
) -> Any:  # fmt: skip
    _need(s, needs, noun, id)
    fields = _no_nulls(body, nullable)
    changes = body.model_dump(mode="json", include=fields)
    row = _run(
        s, noun, id, in_use_es,
        lambda: s.conn.execute(
            f"select outcome, version from app.{sql}(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )  # fmt: skip
    if row[0] == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The {noun} is at version {row[1]}.", changed_es
        )
    return read(s, id)


def _delete(s: Session, noun: str, sql: str, id: UUID, in_use_es: str) -> Response:
    _need(s, P.finance_write, noun, id)
    _run(
        s, noun, id, in_use_es,
        lambda: s.conn.execute(
            f"select changed from app.{sql}(%s, %s)", (id, s.request_id)
        ).fetchone(),
    )  # fmt: skip
    return Response(status_code=204)


# Expense categories ---------------------------------------------------------
@router.get(
    "/finance/expense-categories",
    tags=[TAG],
    summary="List expense categories",
    **perm(P.finance_read),
)
def list_expense_categories(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.ExpenseCategory]:
    _need(s, P.finance_read, "expense category")
    rows = _run(
        s, "expense category", None, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_CATEGORY} from app.read_expense_categories(null, %s, %s, %s)",
            (after(cursor), include_inactive, limit + 1),
        ).fetchall(),
    )  # fmt: skip
    return page([_category(r) for r in rows], limit, lambda m: m.id)


@router.get(
    "/finance/expense-categories/{id}",
    tags=[TAG],
    summary="Read an expense category",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def get_expense_category(id: UUID, s: UserSession) -> f.ExpenseCategory:
    _need(s, P.finance_read, "expense category", id)
    return _read_category(s, id)


@router.post(
    "/finance/expense-categories",
    tags=[TAG],
    status_code=201,
    summary="Create an expense category",
    response_model=f.ExpenseCategory,
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def create_expense_category(
    body: f.ExpenseCategoryCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s, "expense category", "create_expense_category", body, idempotency_key,
        "POST /v1/finance/expense-categories", _read_category, CATEGORY_IN_USE_ES,
    )  # fmt: skip


@router.patch(
    "/finance/expense-categories/{id}",
    tags=[TAG],
    summary="Update an expense category",
    description="Rename it, change its kind or its color, or deactivate it (`is_active`). "
    '"Sin categoría" is neither renamed nor deactivated, and an inactive category cannot take its '
    "name (`409`).",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def update_expense_category(
    id: UUID, body: f.ExpenseCategoryUpdate, s: UserSession
) -> f.ExpenseCategory:
    got: f.ExpenseCategory = _update(
        s, "expense category", "update_expense_category", id, body, frozenset(),
        _read_category, CATEGORY_IN_USE_ES, CATEGORY_CHANGED_ES,
    )  # fmt: skip
    return got


@router.delete(
    "/finance/expense-categories/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a expense category",
    description="Hides it from now on. History that points at it is kept.",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def archive_expense_category(id: UUID, s: UserSession) -> Response:
    return _delete(s, "expense category", "delete_expense_category", id, CATEGORY_IN_USE_ES)


# Expenses -------------------------------------------------------------------
@router.get(
    "/finance/expenses",
    tags=[TAG],
    summary="List expenses",
    description="All filters are optional and work with the cursor. `start` and `end` are on the"
    " business date, inclusive. A `location_id` you cannot see is `404`; `start` after `end` is"
    " `422`; a `category_id` that matches nothing gives an empty list.",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.finance_read),
)
def list_expenses(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="First business date, inclusive.")] = None,
    end: Annotated[dt.date | None, Query(description="Last business date, inclusive.")] = None,
    category_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.Expense]:
    _need(s, P.finance_read, "expense")
    rows = _run(
        s, "location" if location_id else "expense", location_id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_EXPENSE} from app.read_expenses(null, %s, %s, %s, %s, %s, %s)",
            (after(cursor), limit + 1, location_id, start, end, category_id),
        ).fetchall(),
    )  # fmt: skip
    return page([_expense(r) for r in rows], limit, lambda m: m.id)


@router.get(
    "/finance/expenses/{id}",
    tags=[TAG],
    summary="Read an expense",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def get_expense(id: UUID, s: UserSession) -> f.Expense:
    _need(s, P.finance_read, "expense", id)
    return _read_expense(s, id)


@router.post(
    "/finance/expenses",
    tags=[TAG],
    status_code=201,
    summary="Create an expense",
    response_model=f.Expense,
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def create_expense(
    body: f.ExpenseCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s, "expense", "create_expense", body, idempotency_key, "POST /v1/finance/expenses",
        _read_expense, DRAWER_ES,
    )  # fmt: skip


@router.patch(
    "/finance/expenses/{id}",
    tags=[TAG],
    summary="Update an expense",
    description="One from a POS drawer changes only its category and description (`409`).",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def update_expense(id: UUID, body: f.ExpenseUpdate, s: UserSession) -> f.Expense:
    got: f.Expense = _update(
        s, "expense", "update_expense", id, body, _EXPENSE_NULLABLE,
        _read_expense, DRAWER_ES, EXPENSE_CHANGED_ES,
    )  # fmt: skip
    return got


@router.delete(
    "/finance/expenses/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a expense",
    description="Hides it from now on. History that points at it is kept.",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def archive_expense(id: UUID, s: UserSession) -> Response:
    return _delete(s, "expense", "delete_expense", id, DRAWER_ES)


# Recurring expenses (fixed costs) ---------------------------------------------
@router.get(
    "/finance/recurring-expenses",
    tags=[TAG],
    summary="List recurring expenses",
    description="By default the ones with no end or an end of today or later;"
    " `include_inactive` also gives the ended ones. `active_on` gives the ones running that day"
    " (`starts_on` <= day and no end or `ends_on` >= day) and then decides alone, so"
    " `include_inactive` is ignored. A `location_id` you cannot see is `404`.",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def list_recurring_expenses(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    location_id: Annotated[UUID | None, Query()] = None,
    active_on: Annotated[dt.date | None, Query(description="Running on this date.")] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.RecurringExpense]:
    _need(s, P.finance_read, "recurring expense")
    rows = _run(
        s, "location" if location_id else "recurring expense", location_id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_RECURRING} from app.read_recurring_expenses(null, %s, %s, %s, %s, %s)",
            (after(cursor), include_inactive, limit + 1, location_id, active_on),
        ).fetchall(),
    )  # fmt: skip
    return page([_recurring(r) for r in rows], limit, lambda m: m.id)


@router.get(
    "/finance/recurring-expenses/{id}",
    tags=[TAG],
    summary="Read a recurring expense",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def get_recurring_expense(id: UUID, s: UserSession) -> f.RecurringExpense:
    _need(s, P.finance_read, "recurring expense", id)
    return _read_recurring(s, id)


@router.post(
    "/finance/recurring-expenses",
    tags=[TAG],
    status_code=201,
    summary="Create a recurring expense",
    response_model=f.RecurringExpense,
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def create_recurring_expense(
    body: f.RecurringExpenseCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s, "recurring expense", "create_recurring_expense", body, idempotency_key,
        "POST /v1/finance/recurring-expenses", _read_recurring, CHECK_ES,
    )  # fmt: skip


@router.patch(
    "/finance/recurring-expenses/{id}",
    tags=[TAG],
    summary="Update a recurring expense",
    description="A new `amount` from `applies_from` (the business day today when it is not sent)"
    " ends this one the day before and starts a new one: the answer is the new one."
    " A closed month (before the current business month) is never changed: `422`.",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def update_recurring_expense(
    id: UUID, body: f.RecurringExpenseUpdate, s: UserSession
) -> f.RecurringExpense:
    _need(s, P.finance_write, "recurring expense", id)
    fields = _no_nulls(body, _RECURRING_NULLABLE)
    changes = body.model_dump(mode="json", include=fields)
    row = _run(
        s, "recurring expense", id, CHECK_ES,
        lambda: s.conn.execute(
            "select outcome, version, id from app.update_recurring_expense(%s, %s, %s, %s)",
            (id, Jsonb(changes), body.version, s.request_id),
        ).fetchone(),
    )  # fmt: skip
    if row[0] == "stale":
        raise ApiError(
            409, ErrorCode.version_conflict, f"The recurring expense is at version {row[1]}.",
            RECURRING_CHANGED_ES,
        )  # fmt: skip
    return _read_recurring(s, row[2])


@router.delete(
    "/finance/recurring-expenses/{id}",
    tags=[TAG],
    status_code=204,
    summary="End a recurring expense",
    description="One that has not started is removed; one that has started stops charging"
    " from today: the days before yesterday keep their amount, and yesterday's may move by a"
    " few centavos of rounding.",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def archive_recurring_expense(id: UUID, s: UserSession) -> Response:
    return _delete(s, "recurring expense", "delete_recurring_expense", id, CHECK_ES)


# Card terminals -------------------------------------------------------------
@router.get(
    "/finance/card-terminals",
    tags=[TAG],
    summary="List card terminals",
    description="By default the ones with no last day or a last day of today or later;"
    " `include_inactive` also gives the ended ones. A `location_id` you cannot see is `404`.",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def list_card_terminals(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    location_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.CardTerminal]:
    _need(s, P.finance_read, "card terminal")
    rows = _run(
        s, "location" if location_id else "card terminal", location_id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_TERMINAL} from app.read_card_terminals(null, %s, %s, %s, %s)",
            (after(cursor), include_inactive, limit + 1, location_id),
        ).fetchall(),
    )  # fmt: skip
    return page([_terminal(r) for r in rows], limit, lambda m: m.id)


@router.post(
    "/finance/card-terminals",
    tags=[TAG],
    status_code=201,
    summary="Create a card terminal",
    response_model=f.CardTerminal,
    responses=_RESPONSES,
    **perm(P.settings_manage),
)
def create_card_terminal(
    body: f.CardTerminalCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s, "card terminal", "create_card_terminal", body, idempotency_key,
        "POST /v1/finance/card-terminals", _read_terminal, CHECK_ES, needs=P.settings_manage,
    )  # fmt: skip


@router.patch(
    "/finance/card-terminals/{id}",
    tags=[TAG],
    summary="Update a card terminal",
    description="`ends_on` is the last day it was used: a terminal is ended, never deleted. A new"
    " percentage or new days also change past days of the income statement.",
    responses=_RESPONSES,
    **perm(P.settings_manage),
)
def update_card_terminal(id: UUID, body: f.CardTerminalUpdate, s: UserSession) -> f.CardTerminal:
    got: f.CardTerminal = _update(
        s, "card terminal", "update_card_terminal", id, body, _TERMINAL_NULLABLE,
        _read_terminal, CHECK_ES, TERMINAL_CHANGED_ES, needs=P.settings_manage,
    )  # fmt: skip
    return got


# Payroll (an amount per period) ---------------------------------------------
@router.get(
    "/finance/payroll",
    tags=[TAG],
    summary="List payroll entries",
    description="All filters are optional and work with the cursor. `start` and `end` keep the"
    " entries that touch the range (`period_start` <= end and `period_end` >= start). A"
    " `location_id` you cannot see is `404`; `start` after `end` is `422`.",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.finance_read),
)
def list_payroll_entries(
    s: UserSession,
    include_inactive: IncludeInactive = False,
    location_id: Annotated[UUID | None, Query()] = None,
    start: Annotated[dt.date | None, Query(description="Entries that end on or after it.")] = None,
    end: Annotated[dt.date | None, Query(description="Entries that start on or before it.")] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.PayrollEntry]:
    _need(s, P.finance_read, "payroll entry")
    rows = _run(
        s, "location" if location_id else "payroll entry", location_id, CHECK_ES,
        lambda: s.conn.execute(
            f"select {_PAYROLL} from app.read_payroll_entries(null, %s, %s, %s, %s, %s)",
            (after(cursor), limit + 1, location_id, start, end),
        ).fetchall(),
    )  # fmt: skip
    return page([_payroll(r) for r in rows], limit, lambda m: m.id)


@router.get(
    "/finance/payroll/{id}",
    tags=[TAG],
    summary="Read a payroll entry",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def get_payroll_entry(id: UUID, s: UserSession) -> f.PayrollEntry:
    _need(s, P.finance_read, "payroll entry", id)
    return _read_payroll(s, id)


@router.post(
    "/finance/payroll",
    tags=[TAG],
    status_code=201,
    summary="Create a payroll entry",
    description="An amount for a period of at most 31 days. Two entries of a location may not"
    " overlap in dates if they have the same area or if either has no area (`409`).",
    response_model=f.PayrollEntry,
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def create_payroll_entry(
    body: f.PayrollEntryCreate, s: UserSession, idempotency_key: IdempotencyKey = None
) -> JSONResponse:
    return _create(
        s, "payroll entry", "create_payroll_entry", body, idempotency_key,
        "POST /v1/finance/payroll", _read_payroll, CHECK_ES,
    )  # fmt: skip


@router.patch(
    "/finance/payroll/{id}",
    tags=[TAG],
    summary="Update a payroll entry",
    description="Dates, amount, area and note, in place. A change that overlaps another entry"
    " is `409`.",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def update_payroll_entry(id: UUID, body: f.PayrollEntryUpdate, s: UserSession) -> f.PayrollEntry:
    got: f.PayrollEntry = _update(
        s, "payroll entry", "update_payroll_entry", id, body, _PAYROLL_NULLABLE,
        _read_payroll, CHECK_ES, PAYROLL_CHANGED_ES,
    )  # fmt: skip
    return got


@router.delete(
    "/finance/payroll/{id}",
    tags=[TAG],
    status_code=204,
    summary="Archive a payroll entry",
    responses=_RESPONSES,
    **perm(P.finance_write),
)
def archive_payroll_entry(id: UUID, s: UserSession) -> Response:
    return _delete(s, "payroll entry", "delete_payroll_entry", id, CHECK_ES)


# Income statement (TM-196) --------------------------------------------------------------
@router.get(
    "/finance/income-statement",
    tags=[TAG],
    summary="Real profit for a period",
    description="Sales - cost of goods - expenses - payroll - card fees. Every period says how "
    "much to trust it (`quality`).",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.finance_read),
)
def get_income_statement(
    s: UserSession,
    start: Annotated[dt.date, Query(description="First business date, inclusive.")],
    end: Annotated[dt.date, Query(description="Last business date, inclusive.")],
    location_id: Annotated[
        UUID | None, Query(description="None = every location you can see.")
    ] = None,
    granularity: Annotated[f.Granularity, Query()] = f.Granularity.total,
) -> f.IncomeStatement:
    return read_statement(s, start, end, location_id, granularity)


def read_statement(
    s: Session, start: dt.date, end: dt.date, location_id: UUID | None, granularity: f.Granularity
) -> f.IncomeStatement:
    """The one income-statement computation; the dashboard calls it too."""
    _need(s, P.finance_read, "income statement")

    def read() -> Any:
        try:
            s.conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            return s.conn.execute(
                "select app.read_income_statement(%s, %s, %s, %s)",
                (start, end, location_id, granularity.value),
            ).fetchone()
        except psycopg.errors.QueryCanceled:
            log.warning("finance: income statement ran past %s, answered 503", STATEMENT_TIMEOUT)
            raise unavailable(RETRY_AFTER) from None
        except psycopg.errors.InvalidParameterValue as exc:  # only the range is checked there
            raise ApiError(
                422,
                ErrorCode.validation_error,
                "The date range is not valid.",
                exc.diag.message_hint or CHECK_ES,
                details=[ErrorDetail(field=exc.diag.message_detail, message="refused")],
            ) from None

    row = _run(s, "location", location_id, CHECK_ES, read)
    return f.IncomeStatement.model_validate(row[0])


# Sales goals (TM-1357, `migrations/20261222100000_sales_goals.sql`) ------------
def _sales_goals(s: Session, location_id: UUID | None, after_id: UUID | None, limit: int) -> Any:
    rows = _run(
        s, "location" if location_id else "sales goal", location_id, CHECK_ES,
        lambda: s.conn.execute(
            "select location_id, goals from app.read_sales_goals(%s, %s, %s)",
            (location_id, after_id, limit),
        ).fetchall(),
    )  # fmt: skip
    return [f.SalesGoalWeek(location_id=r[0], goals=r[1]) for r in rows]


@router.get(
    "/finance/sales-goals",
    tags=[TAG],
    summary="List the sales goals by branch and weekday",
    description="One item per branch you can see (or the one asked), with no goals when it has"
    " none. A `location_id` you cannot see is `404`.",
    responses={404: _RESPONSES[404]},
    **perm(P.finance_read),
)
def list_sales_goals(
    s: UserSession,
    location_id: Annotated[UUID | None, Query()] = None,
    limit: Limit = 100,
    cursor: CursorParam = None,
) -> Page[f.SalesGoalWeek]:
    _need(s, P.finance_read, "sales goal")
    got = _sales_goals(s, location_id, after(cursor), limit + 1)
    return page(got, limit, lambda m: m.location_id)


@router.put(
    "/finance/sales-goals/{location_id}",
    tags=[TAG],
    summary="Replace a branch's sales goals",
    description="Replaces the branch's whole week at once: a weekday left out loses its goal, and"
    " an empty list clears it. Sending the same week again changes nothing. Changing a goal also"
    " changes how past weeks read.",
    responses={404: _RESPONSES[404], 422: _RESPONSES[422]},
    **perm(P.finance_write),
)
def replace_sales_goals(
    location_id: UUID, body: f.SalesGoalWeekPut, s: UserSession
) -> f.SalesGoalWeek:
    _need(s, P.finance_write, "sales goal", location_id)
    goals = Jsonb(body.model_dump(mode="json")["goals"])
    _run(
        s, "location", location_id, CHECK_ES,
        lambda: s.conn.execute(
            "select app.replace_sales_goals(%s, %s, %s)", (location_id, goals, s.request_id)
        ),
    )  # fmt: skip
    # the week just written: the request's own transaction, the branch already checked
    return f.SalesGoalWeek(
        location_id=location_id, goals=sorted(body.goals, key=lambda g: g.weekday)
    )
