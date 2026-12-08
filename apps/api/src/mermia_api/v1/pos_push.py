"""TM-162: `POST /v1/pos/sync/push` (docs/tamal/03-api-contract.md sections 2 and 5).

The route puts `mermia_api.pos.push_apply` behind HTTP:

- **413 on the bytes read.** `_ByteCountedRoute` reads the body itself before anything parses
  it, and stops past `MAX_PUSH_BYTES`: a chunked body has no Content-Length, and a header can say
  less than what follows. Nothing is stored.
- **The device is the token's.** `apply_push` gets the token's device id; its SQL finds tenant
  and location from the device row and takes the location's lock. The body's `device_id` and
  `location_id` are only compared (every document `wrong_device` / `wrong_location`).
- **The proof keys are the server secret's** (`ServerSecrets.proof_keys`): never `UNCHECKED`,
  which `apply_push` refuses, and never an empty stand-in (#295).
- **Idempotency-Key: the push layer's own** (`app.pos_push_key_*`), not the skeleton's
  `idempotent()`. A push key stands for the documents without `sent_at` (the skeleton's
  fingerprint is the whole body), it is kept per device (the skeleton's is per account, from the
  claims a device does not have), it is checked after the location lock inside the push's own
  transaction (two retries in flight run one after the other), and a push answers 200.
- **Never 426**: what an old app sold must still arrive, so this route has no version check.
- A lock or statement time limit, a deadlock or a serialization failure wrote nothing: `503`
  with `Retry-After`, and the device sends the same push again.
"""

import logging
from collections.abc import Callable, Coroutine
from typing import Any

import psycopg
from fastapi import APIRouter, Request, Response
from fastapi.routing import APIRoute
from starlette.types import Message

from mermia_api.pos import push_apply, push_store
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.sync import MAX_PUSH_BYTES, PushRequest, PushResponse

from .errors import ApiError, unauthenticated, unavailable
from .pos_device import PosClock, PosConnection, PosSecrets, ThisDevice, device_revoked
from .writes import IdempotencyKey

log = logging.getLogger(__name__)

RETRY_AFTER = 5
"""Seconds a device waits after a `503`: about the push lock's wait (`push_apply.LOCK_TIMEOUT`)."""

_BUSY = (
    psycopg.errors.LockNotAvailable,  # 55P03, the location lock past LOCK_TIMEOUT
    psycopg.errors.QueryCanceled,  # 57014, a statement past STATEMENT_TIMEOUT
    psycopg.errors.DeadlockDetected,  # 40P01
    psycopg.errors.SerializationFailure,  # 40001
)


def _too_large() -> ApiError:
    return ApiError(
        413,
        ErrorCode.payload_too_large,
        f"A push is at most {MAX_PUSH_BYTES} bytes.",
        "El envío es demasiado grande. Envía las órdenes en partes más pequeñas.",
    )


class _ByteCountedRoute(APIRoute):
    """Counts the body's bytes as they arrive, before the token, the dependencies or the JSON."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def counted(request: Request) -> Response:
            declared = request.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > MAX_PUSH_BYTES:
                raise _too_large()  # said up front: no need to read it
            body = bytearray()
            async for chunk in request.stream():
                body += chunk
                if len(body) > MAX_PUSH_BYTES:
                    raise _too_large()
            whole = bytes(body)

            async def replay() -> Message:
                return {"type": "http.request", "body": whole, "more_body": False}

            return await handler(Request(request.scope, replay))

        return counted


router = APIRouter(prefix="/pos", tags=["POS sync"])


def push_pos_changes(
    body: PushRequest,
    secrets: PosSecrets,  # before the device: without the secret nothing is read
    device: ThisDevice,
    conn: PosConnection,
    now: PosClock,
    idempotency_key: IdempotencyKey = None,
) -> PushResponse:
    """Whole documents, merged by id on the server. Safe to send twice, with or without a key.
    A sale that already happened is never refused: when something looks wrong the document is
    stored and comes back with flags. A push gives no cursor: pull next, from the cursor you
    already hold. This operation never answers `426`."""
    try:
        return push_apply.apply_push(
            conn,
            device.id,
            body,
            received_at=now,
            proof_keys=secrets.proof_keys,
            idempotency_key=idempotency_key,
        )
    except push_store.UnknownDevice:  # deleted between the lookup and the push
        raise unauthenticated() from None
    except push_store.DeviceRevoked:  # un-paired between the lookup and the push
        raise device_revoked() from None
    except push_apply.IdempotencyConflict:
        raise ApiError(
            409,
            ErrorCode.idempotency_conflict,
            "This Idempotency-Key was used for other documents.",
            "Este envío ya se hizo con otros datos.",
        ) from None
    except _BUSY as exc:
        log.warning("pos push: device %s: %s, answered 503", device.id, exc.sqlstate)
        raise unavailable(RETRY_AFTER) from None


router.add_api_route(
    "/sync/push",
    push_pos_changes,
    methods=["POST"],
    summary="Send what the device created or changed",
    responses={
        409: {
            "model": ErrorResponse,
            "description": "`idempotency_conflict`: this key was used for other documents.",
        },
        413: {
            "model": ErrorResponse,
            "description": "`payload_too_large`: the body is over 1 MiB. Send fewer documents.",
        },
        503: {"model": ErrorResponse, "description": "Nothing stored: retry after `Retry-After`."},
    },
    route_class_override=_ByteCountedRoute,
)
