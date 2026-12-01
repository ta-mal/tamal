"""The Tamal mock API: every endpoint of the contract, answered with the demo restaurant.

Run it:      uv run uvicorn tamal_mock_api.app:app --port 8600
Browse it:   http://127.0.0.1:8600/docs
The OpenAPI document this app produces is the contract of record
(packages/api-contracts/openapi/tamal.v1.json; `python -m tamal_mock_api.export_openapi` writes it).
"""

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from fastapi.routing import APIRoute

from tamal_contracts import API_VERSION
from tamal_contracts.common import ErrorBody, ErrorCode, ErrorDetail, ErrorResponse
from tamal_contracts.permissions import Role, permissions_of
from tamal_mock_api import routes_core, routes_erp, routes_pos
from tamal_mock_api.kit import ApiError

DESCRIPTION = """
One API for the Tamal app: the POS and the ERP are two modules over the same data.

**Conventions** (full text in `docs/tamal/03-api-contract.md`):
- Money is an integer number of **centavos**. Quantities, unit prices, percentages and rates
  are **decimal strings** (`"1.5"`). Instants carry a UTC offset.
- Every error has the same body: `{"error": {"code", "message", "message_es", ...}}`.
- Lists are paged: `{"items": [...], "next_cursor": "..."}`.
- `x-permission` on an operation is the permission the caller needs, and `x-role-permissions`
  at the top of this document is what each role may do (`tamal_contracts.permissions`).
- `userAuth` is a person's session; `deviceAuth` is a paired POS device.
"""

TAGS = [
    {"name": "Session", "description": "Who is logged in and what they may see."},
    {"name": "POS sync", "description": "The three calls a POS device makes. Offline-first."},
    {"name": "Orders and shifts", "description": "Read-only view of what the POS sold."},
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
]

_ERRORS: dict[int | str, dict[str, Any]] = {
    401: {"model": ErrorResponse, "description": "Not logged in, or the device is not paired."},
    402: {"model": ErrorResponse, "description": "The plan's limit for this action is used up."},
    403: {"model": ErrorResponse, "description": "Logged in, but missing the permission."},
    404: {"model": ErrorResponse, "description": "Not found (also for another tenant's data)."},
    409: {"model": ErrorResponse, "description": "Conflict: stale version or a rule was broken."},
    422: {"model": ErrorResponse, "description": "The request does not match the contract."},
    426: {"model": ErrorResponse, "description": "The app is too old: update it."},
}


def _operation_id(route: APIRoute) -> str:
    return route.name


class _TamalApi(FastAPI):
    def openapi(self) -> dict[str, Any]:
        """The contract also carries the role table, so a client never copies it by hand."""
        schema = super().openapi()
        schema.setdefault(
            "x-role-permissions",
            {role.value: [p.value for p in permissions_of(role)] for role in Role},
        )
        return schema


app = _TamalApi(
    title="Tamal API",
    version=API_VERSION,
    description=DESCRIPTION,
    openapi_tags=TAGS,
    responses=_ERRORS,
    generate_unique_id_function=_operation_id,
    # One schema per model: the generated client gets `Order`, not `Order-Input` and `Order-Output`.
    separate_input_output_schemas=False,
)
app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
app.include_router(routes_core.public)
app.include_router(routes_core.router)
app.include_router(routes_pos.device)
app.include_router(routes_pos.office)
app.include_router(routes_erp.router)


@app.exception_handler(ApiError)
async def _api_error(request: Request, exc: ApiError) -> JSONResponse:
    return JSONResponse(exc.body.model_dump(mode="json"), status_code=exc.status)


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
