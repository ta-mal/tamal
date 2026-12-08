"""One error body for every non-2xx answer (docs/tamal/03-api-contract.md section 2, Errors).

Every request gets a `request_id`: it is in the error body and in the audit rows of the
request, so a support message and a log line can be matched.
"""

from collections.abc import Awaitable, Callable
from uuid import uuid4

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException

from tamal_contracts.common import ErrorBody, ErrorCode, ErrorDetail, ErrorResponse


class ApiError(Exception):
    def __init__(
        self,
        status: int,
        code: ErrorCode,
        message: str,
        message_es: str,
        details: list[ErrorDetail] | None = None,
        headers: dict[str, str] | None = None,
    ) -> None:
        super().__init__(message)
        self.status = status
        self.body = ErrorBody(
            code=code, message=message, message_es=message_es, details=details or []
        )
        self.headers = headers or {}


def unavailable(retry_after: int) -> ApiError:
    """`503`: nothing was stored; send the same request again after `retry_after` seconds."""
    return ApiError(
        503,
        ErrorCode.unavailable,
        f"The server cannot answer now. Retry in {retry_after} seconds.",
        "El servidor está ocupado. Se intentará de nuevo en unos segundos.",
        headers={"Retry-After": str(retry_after)},
    )


def unauthenticated() -> ApiError:
    return ApiError(
        401,
        ErrorCode.unauthenticated,
        "No valid session token.",
        "Tu sesión no es válida. Vuelve a iniciar sesión.",
    )


def forbidden() -> ApiError:
    return ApiError(
        403,
        ErrorCode.forbidden,
        "Missing the permission for this operation.",
        "No tienes permiso para hacer esto.",
    )


def not_found(what: str) -> ApiError:
    """Also the answer for another tenant's row: never `403`, never the data."""
    return ApiError(404, ErrorCode.not_found, f"{what} not found", "No lo encontramos.")


def request_id(request: Request) -> str:
    rid: str = request.state.request_id
    return rid


def _answer(
    request: Request, status: int, body: ErrorBody, headers: dict[str, str] | None = None
) -> JSONResponse:
    body = body.model_copy(update={"request_id": request_id(request)})
    return JSONResponse(
        ErrorResponse(error=body).model_dump(mode="json"), status_code=status, headers=headers
    )


def install(app: FastAPI) -> None:
    """Give every request an id and every error the contract's body."""

    @app.middleware("http")
    async def _request_id(
        request: Request, call_next: Callable[[Request], Awaitable[Response]]
    ) -> Response:
        request.state.request_id = uuid4().hex
        return await call_next(request)

    @app.exception_handler(ApiError)
    async def _api_error(request: Request, exc: ApiError) -> JSONResponse:
        return _answer(request, exc.status, exc.body, exc.headers)

    @app.exception_handler(RequestValidationError)
    async def _validation_error(request: Request, exc: RequestValidationError) -> JSONResponse:
        details = [
            ErrorDetail(field=".".join(str(x) for x in e["loc"][1:]) or None, message=e["msg"])
            for e in exc.errors()
        ]
        body = ErrorBody(
            code=ErrorCode.validation_error,
            message="The request does not match the contract.",
            message_es="Revisa los datos e intenta de nuevo.",
            details=details,
        )
        return _answer(request, 422, body)

    @app.exception_handler(HTTPException)
    async def _http_error(request: Request, exc: HTTPException) -> Response:
        if exc.status_code == 404:
            return _answer(request, 404, not_found("Route").body)
        return JSONResponse({"detail": exc.detail}, status_code=exc.status_code)
