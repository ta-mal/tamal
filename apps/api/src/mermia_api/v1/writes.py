"""What every write shares: the audit row and the Idempotency-Key (contract section 2, Retries).

A create route does its work inside `idempotent(...)` and calls `audit(...)` for what it wrote:

    return idempotent(s, key, "POST /v1/menu/items", body, lambda: create_item(s, body))

The key and the audit row live in the same transaction as the write, so a write that rolls back
leaves neither.
"""

import hashlib
import json
from collections.abc import Callable
from typing import Annotated, Any
from uuid import UUID

from fastapi import Header
from fastapi.responses import JSONResponse
from psycopg.types.json import Jsonb
from pydantic import BaseModel

from tamal_contracts.common import ErrorCode

from .errors import ApiError
from .session import Session

IdempotencyKey = Annotated[
    str | None,
    Header(
        min_length=1,
        max_length=255,
        description="Send the same key when you retry a create; the first answer is replayed.",
    ),
]


def _sha256(text: str) -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def idempotent(
    s: Session,
    key: str | None,
    operation: str,
    body: BaseModel,
    run: Callable[[], BaseModel],
    status: int = 201,
) -> JSONResponse:
    """Runs `run` once per key: the same key with the same body replays the first answer; with
    another body (or another operation) it answers `409 idempotency_conflict`. Without a key it
    just runs. A second request with a key that is still running waits for the first."""
    if key is None:
        return JSONResponse(run().model_dump(mode="json"), status_code=status)
    key_hash = _sha256(key)
    fingerprint = _sha256(operation + "\n" + body.model_dump_json())
    kept = s.conn.execute(
        "select fingerprint, status, response from app.api_idempotency_find(%s)", (key_hash,)
    ).fetchone()
    if kept is not None:
        if kept[0] != fingerprint:
            raise ApiError(
                409,
                ErrorCode.idempotency_conflict,
                "This Idempotency-Key was used for a different request.",
                "Esta operación ya se envió con otros datos.",
            )
        return JSONResponse(json.loads(kept[2]), status_code=kept[1])
    answer = run().model_dump(mode="json")
    s.conn.execute(
        "select app.api_idempotency_keep(%s, %s, %s, %s)",
        (key_hash, fingerprint, status, Jsonb(answer)),
    )
    return JSONResponse(answer, status_code=status)


def audit(
    s: Session,
    action: str,
    entity_type: str,
    entity_id: UUID | None,
    before: BaseModel | dict[str, Any] | None = None,
    after: BaseModel | dict[str, Any] | None = None,
) -> None:
    """One audit row for a write, with the account, tenant and request id of the request."""

    def as_json(v: BaseModel | dict[str, Any] | None) -> Jsonb | None:
        if v is None:
            return None
        return Jsonb(v.model_dump(mode="json") if isinstance(v, BaseModel) else v)

    s.conn.execute(
        "select app.api_audit(%s, %s, %s, %s, %s, %s)",
        (action, entity_type, entity_id, as_json(before), as_json(after), s.request_id),
    )
