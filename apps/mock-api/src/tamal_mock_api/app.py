"""The Tamal mock API: every endpoint of the contract, answered with the demo restaurant.

Run it:      TAMAL_ENV=development uv run uvicorn tamal_mock_api.app:app --port 8600
Browse it:   http://127.0.0.1:8600/docs
The OpenAPI document this app produces is the contract of record
(packages/api-contracts/openapi/tamal.v1.json; `python -m tamal_mock_api.export_openapi` writes it).
"""

import asyncio
import os
import re
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager
from typing import Any
from weakref import WeakKeyDictionary

from fastapi import Depends, FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from tamal_contracts import API_VERSION
from tamal_contracts.common import ErrorBody, ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    PIN_SESSION_HELD_WRITES,
    PIN_SESSION_WRITES,
    Role,
    permissions_of,
)
from tamal_mock_api import (
    routes_availability,
    routes_closed_shifts,
    routes_core,
    routes_dollar_rate,
    routes_erp,
    routes_pos,
    routes_qr_office,
    routes_qr_pay,
    routes_staff_today,
    routes_tablets,
    sales_review,
)
from tamal_mock_api.devices import DEVICES, is_pin_token
from tamal_mock_api.kit import ApiError, forbidden

# `info.version` of the contract file. The contract's real version is `API_VERSION`, counted from
# the contract notes and answered by `GET /v1/health` (TM-1931).
OPENAPI_VERSION = "see GET /v1/health"

DESCRIPTION = """
One API for the Tamal app: the POS and the ERP are two modules over the same data.

**Conventions** (full text in `docs/tamal/03-api-contract.md`):
- Money is an integer number of **centavos**. Quantities, unit prices, percentages and rates
  are **decimal strings** (`"1.5"`). Instants carry a UTC offset.
- Every error has the same body: `{"error": {"code", "message", "message_es", ...}}`.
- Lists are paged: `{"items": [...], "next_cursor": "..."}`.
- `x-permission` on an operation is the permission the caller needs, and `x-role-permissions`
  at the top of this document is what each role may do (`tamal_contracts.permissions`).
- `userAuth` is a person's session (their account, or a PIN typed on a paired device);
  `deviceAuth` is a paired POS device.
"""

TAGS = [
    {"name": "Session", "description": "Who is logged in and what they may see."},
    {"name": "POS sync", "description": "The three calls a POS device makes. Offline-first."},
    {"name": "Orders and shifts", "description": "Read-only view of what the POS sold."},
    {
        "name": "Sales review",
        "description": "Held POS sales, the reconcile and each location's Tamal start date.",
    },
    {"name": "Menu", "description": "Categories, items, prices and modifier groups."},
    {"name": "Floor and stations", "description": "Areas, tables and where tickets print."},
    {"name": "Staff and devices", "description": "People with PINs and paired devices."},
    {"name": "Settings", "description": "Tenant settings and locations."},
    {"name": "Inventory", "description": "Ingredients, recipes, the stock ledger, counts, waste."},
    {"name": "Purchasing", "description": "Suppliers, purchases, capture and the order list."},
    {"name": "Costing", "description": "What each dish costs and what it should sell for."},
    {"name": "Finance", "description": "Expenses, payroll and the income statement."},
    {"name": "Reports", "description": "Dashboard and sales reports."},
    {"name": "Alerts", "description": "What needs the owner's attention."},
    {"name": "Files", "description": "Photos and documents."},
    {
        "name": "Pay at the table",
        "description": "A guest pays a check by QR on the provider's hosted page (section 9).",
    },
]

_RETRY_AFTER = {
    "Retry-After": {
        "description": "Seconds to wait before trying again.",
        "schema": {"type": "integer"},
    }
}
_ERRORS: dict[int | str, dict[str, Any]] = {
    401: {
        "model": ErrorResponse,
        "description": "No token, or one that no longer works: `unauthenticated`, "
        "`device_revoked` (the device was un-paired), `session_expired` (a PIN session ended).",
    },
    402: {"model": ErrorResponse, "description": "The plan's limit for this action is used up."},
    403: {"model": ErrorResponse, "description": "Logged in, but missing the permission."},
    404: {"model": ErrorResponse, "description": "Not found (also for another tenant's data)."},
    409: {"model": ErrorResponse, "description": "Conflict: stale version or a rule was broken."},
    422: {"model": ErrorResponse, "description": "The request does not match the contract."},
    426: {
        "model": ErrorResponse,
        "description": "The app is too old: update it. Never answered to a push.",
    },
    429: {
        "model": ErrorResponse,
        "description": "Too many requests: wait as long as `Retry-After` says.",
        "headers": _RETRY_AFTER,
    },
    503: {
        "model": ErrorResponse,
        "description": "The server cannot answer now: wait as long as `Retry-After` says.",
        "headers": _RETRY_AFTER,
    },
}


# What each route that takes no login may answer, by operation id. Section 2: any operation may
# answer `429` and `503`; the rest needs a token (`401`), a permission (`403`) or a plan limit
# (`402`), which these never have. `426` is not given to them (section 2, 5.8's error table).
# Health (sections 2 and 5.8): the answer itself. Pairing (section 5.8 table): `404`
# `pairing_code_invalid`, `410` `pairing_code_expired`, `409` `pairing_code_used`, `422`; `pair`
# also `409` `device_id_taken` and answers `201`. A route without a login that is not listed
# here fails when the OpenAPI file is built.
_NO_LOGIN_RESPONSES: dict[str, frozenset[str]] = {
    "get_health": frozenset({"200", "429", "503"}),
    "look_up_pairing_code": frozenset({"200", "404", "409", "410", "422", "429", "503"}),
    "pair_device": frozenset({"201", "404", "409", "410", "422", "429", "503"}),
    # Pay at the table (section 9, #870): the provider's signature is the credential.
    "receive_payment_webhook": frozenset({"204", "400", "422", "503"}),
}
# The guest routes take the table's token (`tableToken`), not a login: never `402`, `403` or
# `426`; an unknown or malformed token is `401 table_token_invalid` (section 9).
_GUEST_RESPONSES: dict[str, frozenset[str]] = {
    "get_guest_bill": frozenset({"200", "401", "422", "429", "503"}),
    "start_guest_checkout": frozenset({"201", "401", "404", "409", "422", "429", "503"}),
    "get_guest_checkout": frozenset({"200", "401", "404", "422", "429", "503"}),
}


def _operation_id(route: APIRoute) -> str:
    return route.name


DEV_FLAG = "TAMAL_ENV"
"""The mock starts only when this variable says `development`."""


def require_development(environ: Mapping[str, str] = os.environ) -> None:
    """Refuse to serve outside development. The mock's device tokens, pairing codes
    (`devices.ALWAYS_PAIRS` always pairs) and signing secret are fixed and written in its
    source, so anyone could act as any device of a mock that is reachable from outside a
    developer's machine."""
    if environ.get(DEV_FLAG) != "development":
        raise RuntimeError(
            f"The Tamal mock API runs only in development: start it with {DEV_FLAG}=development. "
            "Its tokens, pairing codes and secret are public; never deploy it."
        )


@asynccontextmanager
async def _only_in_development(_: FastAPI) -> AsyncIterator[None]:
    require_development()
    yield


class _TamalApi(FastAPI):
    def openapi(self) -> dict[str, Any]:
        """The contract also carries the role table, so a client never copies it by hand."""
        schema = super().openapi()
        # The generic responses every route gets are wrong for a route with no login: keep only
        # the set its contract section gives it.
        for item in schema["paths"].values():
            for operation in item.values():
                guest = _GUEST_RESPONSES.get(operation["operationId"])
                if "security" in operation and guest is None:
                    continue
                allowed = guest or _NO_LOGIN_RESPONSES[operation["operationId"]]
                responses = operation["responses"]
                for code in set(responses) - allowed:
                    del responses[code]
        schema.setdefault(
            "x-role-permissions",
            {role.value: [p.value for p in permissions_of(role)] for role in Role},
        )
        # What a person who entered with a PIN does not get, whatever their role.
        schema.setdefault(
            "x-pin-session-excluded-permissions",
            sorted(p.value for p in PIN_SESSION_EXCLUDED_PERMISSIONS),
        )
        # #593: the back-office writes a PIN session does not make (it reads), so it does not
        # list them either.
        schema.setdefault(
            "x-pin-session-held-writes",
            sorted(p.value for p in PIN_SESSION_HELD_WRITES),
        )
        return schema


_NEEDS_AN_ACCOUNT = frozenset(p.value for p in PIN_SESSION_EXCLUDED_PERMISSIONS)


def _pin_session_holds_no_excluded(request: Request) -> None:
    """#643, as the real API (contract 5.7): a route whose `x-permission` is one a PIN session
    never holds (`costing.read`, `staff.manage`, ...) answers a PIN session `403`, after its token
    is checked (`401` first). Elsewhere the mock answers every role and blanks what it may not
    see."""
    extra = getattr(request.scope.get("route"), "openapi_extra", None) or {}
    if extra.get("x-permission") not in _NEEDS_AN_ACCOUNT:
        return
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if scheme.lower() == "bearer" and DEVICES.me(token.strip()) is not None:
        raise forbidden()


app = _TamalApi(
    # Before every route; it adds nothing to the contract (it reads only the request).
    dependencies=[Depends(_pin_session_holds_no_excluded)],
    title="Tamal API",
    # Fixed (TM-1931): the number is counted from the contract notes on main, so a typed one here
    # would make every contract PR regenerate the same line and clash. The live one is in health.
    version=OPENAPI_VERSION,
    description=DESCRIPTION,
    openapi_tags=TAGS,
    responses=_ERRORS,
    generate_unique_id_function=_operation_id,
    # One schema per model: the generated client gets `Order`, not `Order-Input` and `Order-Output`.
    separate_input_output_schemas=False,
    # Checked when a server starts the app (uvicorn, `with TestClient(app)`), not on import, so
    # the tests and the OpenAPI export read it without the flag.
    lifespan=_only_in_development,
)


_TURNS: WeakKeyDictionary[asyncio.AbstractEventLoop, asyncio.Lock] = WeakKeyDictionary()


@app.middleware("http")
async def _one_request_at_a_time(request: Request, call_next: Any) -> Any:
    """#1493: the mock's state is plain dicts, and a sync route runs in a thread: a route that
    walks the menu while another adds a dish fails with "dictionary changed size during
    iteration" (a browser suite shares one mock between workers). A mock answers in
    milliseconds, so it answers one request at a time; the answer is complete when `call_next`
    returns (nothing here streams)."""
    loop = asyncio.get_running_loop()
    turn = _TURNS.setdefault(loop, asyncio.Lock())
    async with turn:
        return await call_next(request)


_PIN_SESSION_WRITE = re.compile(
    "|".join(
        f"{method} " + re.sub(r"\\\{\w+\\\}", "[^/]+", re.escape(path))
        for method, path in sorted(PIN_SESSION_WRITES)
    )
)
"""TM-2105 (proposed): the writes outside `/v1/pos/*` a PIN session token makes all the same
(`PIN_SESSION_WRITES`): a manager sets today's dollar rate from Caja (`routes_dollar_rate`; its
route checks `pos.reopen`)."""


@app.middleware("http")
async def _pin_sessions_read(request: Request, call_next: Any) -> Any:
    """#593, as the real API (contract 5.7): a PIN session token is taken on `GET` only outside
    `/v1/pos/*`; any other method answers `403` before the route, whatever the token's state.
    Added before CORS, so CORS wraps it and a browser can read the `403`."""
    scheme, _, token = request.headers.get("authorization", "").partition(" ")
    if (
        scheme.lower() == "bearer"
        and is_pin_token(token.strip())
        and request.method != "GET"
        and not request.url.path.startswith("/v1/pos/")
        and not _PIN_SESSION_WRITE.fullmatch(f"{request.method} {request.url.path}")
    ):
        refused = forbidden()
        return JSONResponse(refused.body.model_dump(mode="json"), status_code=refused.status)
    return await call_next(request)


# A browser hides a response header from the app unless the server names it here. Added last, so
# it is the outermost layer: every answer, a middleware's refusal included, carries its headers.
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["Retry-After"],
)
app.include_router(routes_core.public)
app.include_router(routes_core.router)
app.include_router(routes_staff_today.router)  # #1736: a manager's "Hoy trabajan"
app.include_router(routes_dollar_rate.router)  # TM-2105: a manager sets today's dollar rate
app.include_router(routes_tablets.router)  # #1927: a manager's "¿todo al día?" of every tablet
app.include_router(routes_pos.device)
app.include_router(routes_pos.office)
app.include_router(routes_closed_shifts.router)  # #2000: "Cortes anteriores"
app.include_router(routes_pos.mock)
app.include_router(routes_availability.device)
app.include_router(sales_review.router)
app.include_router(routes_erp.router)
app.include_router(routes_qr_pay.guest)
app.include_router(routes_qr_pay.mock)
app.include_router(routes_qr_office.office)
app.include_router(routes_qr_office.device)
app.include_router(routes_qr_office.webhooks)


@app.exception_handler(ApiError)
async def _api_error(request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(
        exc.body.model_dump(mode="json"), status_code=exc.status, headers=exc.headers
    )


@app.exception_handler(RequestValidationError)
async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
    details = [
        ErrorDetail(field=".".join(str(x) for x in e["loc"][1:]) or None, message=e["msg"])
        for e in exc.errors()
    ]
    body = ErrorResponse(
        error=ErrorBody(
            code=ErrorCode.validation_error,
            message="The request does not match the contract.",
            message_es="Revisa los datos e intenta de nuevo.",
            details=details,
        )
    )
    return JSONResponse(body.model_dump(mode="json"), status_code=422)


@app.get("/healthz", include_in_schema=False)
def healthz() -> dict[str, str]:
    return {"status": "ok", "version": API_VERSION}
