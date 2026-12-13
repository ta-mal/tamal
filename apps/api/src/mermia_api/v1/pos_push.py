"""TM-162: `POST /v1/pos/sync/push` (docs/tamal/03-api-contract.md sections 2 and 5).

The route puts `mermia_api.pos.push_apply` behind HTTP:

- **The token's shape first, then 413 on the bytes read.** `_ByteCountedRoute` answers `401` to
  a token of another shape before it reads a byte (no buffering for strangers), then reads the
  body itself before anything parses it, and stops past `MAX_PUSH_BYTES`: a chunked body has no
  Content-Length, and a header can say less than what follows. Nothing is stored.
- **Too many pushes from one tablet** (`pos_limits`, TM-330): `429` with `Retry-After`; a tablet
  already over its limit is answered right after the token's shape, before its body is read;
  so is a token the server does not know from an address that sent too many (#335).
- **The device is the token's.** `apply_push` gets the token's device id; its SQL finds tenant
  and location from the device row and takes the location's lock. The body's `device_id` and
  `location_id` are only compared (every document `wrong_device` / `wrong_location`).
- **The proof keys are the server secret's** (`ServerSecrets.proof_keys`): never `UNCHECKED`,
  which `apply_push` refuses, and never an empty stand-in (#295).
- **Idempotency-Key: the push layer's own** (`app.pos_push_key_*`), not the skeleton's
  `idempotent()`. A push key stands for the documents without `sent_at` (the skeleton's
  fingerprint is the whole body), it is kept per device (the skeleton's is per account, from the
  claims a device does not have), it is checked after the location lock inside the push's own
  transaction (two retries in flight run one after the other), and a push answers 200. The
  header takes what the mock's `PushKey` takes: any string, empty or long (the contract sets no
  bounds; the key is kept only as its SHA-256).
- **Never 426**: what an old app sold must still arrive, so this route has no version check.
- A lock or statement time limit, the push's own time cap (TM-294), a deadlock or a
  serialization failure wrote nothing: `503` with `Retry-After`, and the device sends the same
  push again. So does a second push of a device while its first still runs (TM-327).
"""

import logging
from collections.abc import Callable, Coroutine
from typing import Annotated, Any

import psycopg
from fastapi import APIRouter, Depends, Header, Request, Response
from fastapi.routing import APIRoute
from fastapi.security.utils import get_authorization_scheme_param
from starlette.concurrency import run_in_threadpool
from starlette.types import Message

from mermia_api.pos import push_apply, push_store
from mermia_api.server_secret import UnknownSecretVersion
from tamal_contracts.common import ErrorCode, ErrorResponse
from tamal_contracts.sync import MAX_PUSH_BYTES, PushRequest, PushResponse

from . import pos_limits
from .errors import ApiError, unauthenticated, unavailable
from .pos_device import (
    PosClock,
    PosConnection,
    PosSecrets,
    device_revoked,
    device_token,
    refuse_stranger,
    secret_version_missing,
    token_hash,
    well_formed_header,
)
from .pos_limits import PushingDevice

log = logging.getLogger(__name__)

PushKey = Annotated[
    str | None,
    Header(
        alias="Idempotency-Key",
        description="One key for one set of documents: send the same key every time you try "
        "to push the same documents. It stands for the documents, not for the bytes: "
        "`sent_at` changes on every try and is not compared.",
    ),
]
"""The mock's `PushKey` (`tamal_mock_api.kit`), not the skeleton's 1-to-255 `IdempotencyKey`."""

RETRY_AFTER = 5
"""Seconds a device waits after a `503`: about the push lock's wait (`push_apply.LOCK_TIMEOUT`)."""

_BUSY = (
    psycopg.errors.LockNotAvailable,  # 55P03, the location lock past LOCK_TIMEOUT
    psycopg.errors.QueryCanceled,  # 57014, a statement past STATEMENT_TIMEOUT
    psycopg.errors.TransactionTimeout,  # 25P04, the push held its location past PUSH_TIMEOUT
    psycopg.errors.DeadlockDetected,  # 40P01
    psycopg.errors.SerializationFailure,  # 40001
)


def _too_large() -> ApiError:
    return ApiError(  # the mock's words, as every error here
        413,
        ErrorCode.payload_too_large,
        f"a push is at most {MAX_PUSH_BYTES} bytes",
        "El envío es demasiado grande. Envía las órdenes en partes más pequeñas.",
    )


class _ByteCountedRoute(APIRoute):
    """Counts the body's bytes as they arrive, before the token, the dependencies or the JSON."""

    def get_route_handler(self) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        handler = super().get_route_handler()

        async def counted(request: Request) -> Response:
            authorization = request.headers.get("authorization")
            if not well_formed_header(authorization):
                raise unauthenticated()  # before a byte is read: strangers buffer nothing
            # TM-330: a tablet over its push limit is answered before its body is read
            token = get_authorization_scheme_param(authorization)[1]
            pos_limits.refuse_if_over(pos_limits.PUSH, token)
            # #335: so is a token it does not know from an address over the unknown-token limit
            # (in the thread pool: it may load every token hash from the database)
            await run_in_threadpool(refuse_stranger, request, token)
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
    device: PushingDevice,
    token: Annotated[str, Depends(device_token)],  # the one `device` was found by (cached)
    conn: PosConnection,
    now: PosClock,
    idempotency_key: PushKey = None,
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
            token_hash=token_hash(token),
            received_at=now,
            proof_keys=secrets.proof_keys,
            idempotency_key=idempotency_key,
        )
    except push_store.UnknownDevice:  # its token gone between the lookup and the push
        raise unauthenticated() from None
    except push_store.DeviceRevoked:  # un-paired between the lookup and the push
        raise device_revoked() from None
    except push_apply.IdempotencyConflict:
        raise ApiError(
            409,
            ErrorCode.idempotency_conflict,
            "this Idempotency-Key was used for other documents",
            "No se pudo enviar. Se intentará de nuevo.",
        ) from None
    except UnknownSecretVersion:  # its verifier key cannot be made: nothing was stored
        raise secret_version_missing(device) from None
    except push_store.PushInFlight:  # TM-327: one push at a time per device
        log.warning("pos push: device %s: another push of it is running, answered 503", device.id)
        raise unavailable(RETRY_AFTER) from None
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
        429: {"model": ErrorResponse, "description": "`rate_limited`: wait `Retry-After`."},
        503: {"model": ErrorResponse, "description": "Nothing stored: retry after `Retry-After`."},
    },
    route_class_override=_ByteCountedRoute,
)
