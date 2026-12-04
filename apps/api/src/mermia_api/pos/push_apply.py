"""TM-162: what `POST /v1/pos/sync/push` does, short of HTTP (docs/tamal/03-api-contract.md
sections 5.1, 5.2 and 5.5).

`apply_push` is what the route will call with the device its token names. One transaction per
push:

1. `app.pos_push_begin`: the device's tenant and location (never the body's), and the location's
   sync lock, so two pushes of one location run one after the other, with their read, merge and
   write of the same order. An unknown or un-paired device raises before anything is read.
2. With an Idempotency-Key: the same key and the same documents (`sent_at` left out) replay the
   first answer and write nothing; other documents raise `IdempotencyConflict` (409).
3. Read what the push names, merge with `tamal_pos_core.merge_push` (which checks each document
   on its own: one that does not pass the models comes back `rejected` / `invalid`; recomputes
   every amount with the money rules and flags `totals_mismatch` when the device's differ: the
   server's amounts are stored, the sale is never refused), and write what changed through the
   database's SECURITY DEFINER functions, each with its audit row. Every row written takes the
   location's next sync number (TM-161's triggers), so the next pull of every device brings it.
4. `duplicate_folio`, which needs the other orders of the day, is added after the writes.

The connection must have no transaction open; it may be the backend's (service_role) or any
role that may run the `app.pos_push_*` functions, which are the only way in.

# TODO: the route counts the bytes it reads and answers 413 over MAX_PUSH_BYTES before it parses
# the body (contract section 5, "the server counts the bytes it reads"); the mock's version is
# `_ByteCountedRoute` in apps/mock-api/src/tamal_mock_api/routes_pos.py (#271, #276).
# TODO: the inventory events of a pushed sent or voided line (#182) and the projection of closed
# orders into sale_ticket / sale_line / payment (02-data-model.md section 3.3) follow the writes
# here; neither is built yet.
"""

import datetime as dt
import hashlib
import json
from collections.abc import Callable, Iterator, Mapping, Sequence
from functools import partial
from uuid import UUID

import psycopg
from psycopg.pq import TransactionStatus
from pydantic import BaseModel

from mermia_api.pos import push_store
from mermia_api.pos.push_store import Conn, PushDevice
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import (
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResponse,
    PushResult,
)
from tamal_pos_core import PushContext, StoredDocuments, business_date, check_push, merge_push
from tamal_pos_core.context import DEFAULT_PIN_SESSION_MAX

ProofKeySource = Callable[[PushDevice, Mapping[UUID, bytes]], Mapping[UUID, bytes]]
"""Each person's proof key on the pushing device (`tamal_contracts.pin.proof_key`), from the
device's verifier key material and each person's sealed pin key. Both need the server secret
(docs/tamal/02-data-model.md section 3.6). A person left out has every proof fail:
`identity_unverified`, never a refusal."""
# TODO: the real ProofKeySource (derive the verifier key, open the sealed pin keys) comes with the
# server secret, in pairing and PINs (#141, #157); the route passes it here.


class IdempotencyConflict(Exception):
    """The Idempotency-Key was used for other documents: the route answers 409
    `idempotency_conflict`."""


_ELSEWHERE = "the document's id, or its shift, belongs to another location"
_CLASH = "an id inside the document already belongs to another document"


def push_fingerprint(request: PushRequest) -> str:
    """What an Idempotency-Key stands for: the documents, without `sent_at` (new on every
    attempt). The same documents always give the same text, as the mock compares them."""
    documents = json.dumps(request.model_dump(mode="json", exclude={"sent_at"}), sort_keys=True)
    return hashlib.sha256(documents.encode("utf-8")).hexdigest()


def key_hash(idempotency_key: str) -> str:
    return hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()


def apply_push(
    conn: Conn,
    device_id: UUID,
    request: PushRequest,
    *,
    received_at: dt.datetime,
    proof_keys: ProofKeySource,
    idempotency_key: str | None = None,
) -> PushResponse:
    """Merge and store one push from the device `device_id` (the token's, never the body's).

    Raises `push_store.UnknownDevice`, `push_store.DeviceRevoked` (401) and
    `IdempotencyConflict` (409); nothing is written then. `received_at` is the server's clock:
    `clock_skew` and the answer's `server_time`."""
    if conn.autocommit or conn.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError("needs a connection that is not autocommit and has no transaction open")
    with conn.transaction():
        device = push_store.begin(conn, device_id)
        hashed = fingerprint = None
        if idempotency_key is not None:
            hashed, fingerprint = key_hash(idempotency_key), push_fingerprint(request)
            kept = push_store.find_key(conn, device_id, hashed)
            if kept is not None:
                if kept[0] != fingerprint:
                    raise IdempotencyConflict("this Idempotency-Key was used for other documents")
                return kept[1]
        answer = PushResponse(
            results=_merge_and_write(conn, device, request, received_at, proof_keys),
            server_time=received_at,
        )
        if hashed is not None and fingerprint is not None:
            push_store.keep_key(conn, device_id, hashed, fingerprint, answer)
    return answer


def _typed[T](documents: Sequence[T | PushResult]) -> list[T]:
    return [doc for doc in documents if not isinstance(doc, PushResult)]


def _instants(value: object) -> Iterator[dt.datetime]:
    if isinstance(value, dt.datetime):
        yield value
    elif isinstance(value, dict):
        for item in value.values():
            yield from _instants(item)
    elif isinstance(value, list):
        for item in value:
            yield from _instants(item)


def _rejected(result: PushResult, code: PushRejection, message: str) -> PushResult:
    return PushResult(
        entity=result.entity, id=result.id, outcome=PushOutcome.rejected, code=code, message=message
    )


def _merge_and_write(
    conn: Conn,
    device: PushDevice,
    request: PushRequest,
    received_at: dt.datetime,
    proof_keys: ProofKeySource,
) -> list[PushResult]:
    checked = check_push(request)
    orders, shifts = _typed(checked.orders), _typed(checked.shifts)
    cash, sessions = _typed(checked.cash_movements), _typed(checked.pin_sessions)
    paid_into = {payment.shift_id for order in orders for payment in order.payments}
    stored = push_store.load_documents(
        conn,
        device.device_id,
        orders=[order.id for order in orders],
        shifts={shift.id for shift in shifts} | paid_into | {m.shift_id for m in cash},
        cash_movements=[movement.id for movement in cash],
        pin_sessions=[session.id for session in sessions],
    )
    instants = [at for doc in (*orders, *shifts, *cash) for at in _instants(doc.model_dump())]
    known = push_store.load_known(
        conn,
        device.device_id,
        {line.menu_item_id for order in (*orders, *stored.orders.values()) for line in order.lines},
        min(instants, default=received_at) - DEFAULT_PIN_SESSION_MAX,
        max(instants, default=received_at),
    )
    ctx = PushContext(
        location_id=device.location_id,
        device_id=device.device_id,
        received_at=received_at,
        menu_item_ids=known.menu_item_ids,
        staff=known.staff,
        business_date_of=partial(
            business_date, timezone=device.timezone, cutoff=device.business_day_cutoff
        ),
        proof_keys=proof_keys(device, known.sealed_pin_keys),
    )
    merged = merge_push(
        request,
        StoredDocuments(
            orders=stored.orders,
            shifts=stored.shifts,
            cash_movements=stored.cash_movements,
            pin_sessions={**{s.id: s for s in known.pin_sessions}, **stored.pin_sessions},
        ),
        ctx,
    )

    # An id that is another place's document, or a cash movement of another place's shift.
    named = [
        *((PushEntity.pin_session, doc.id) for doc in sessions),
        *((PushEntity.shift, doc.id) for doc in shifts),
        *((PushEntity.order, doc.id) for doc in orders),
        *((PushEntity.cash_movement, doc.id) for doc in cash),
    ]
    blocked = {(entity, doc_id) for entity, doc_id in named if doc_id in stored.elsewhere}
    blocked |= {(PushEntity.cash_movement, m.id) for m in cash if m.shift_id in stored.elsewhere}
    writes: list[tuple[PushEntity, UUID, BaseModel]] = [
        *((PushEntity.pin_session, doc.id, doc) for doc in merged.pin_sessions),
        *((PushEntity.shift, doc.id, doc) for doc in merged.shifts),
        *((PushEntity.order, doc.id, doc) for doc in merged.orders),
        *((PushEntity.cash_movement, doc.id, doc) for doc in merged.cash_movements),
    ]
    clashed: set[tuple[PushEntity, UUID]] = set()
    for entity, doc_id, doc in writes:
        if (entity, doc_id) in blocked:
            continue
        try:
            with conn.transaction():  # a savepoint: one document's clash drops that one alone
                push_store.write(conn, device.device_id, doc)
        except psycopg.errors.IntegrityError:
            clashed.add((entity, doc_id))

    new_orders = [
        doc.id
        for doc in merged.orders
        if (PushEntity.order, doc.id) not in blocked | clashed and doc.id not in stored.orders
    ]
    twins = push_store.flag_folio_twins(conn, device.device_id, new_orders)
    return [
        _answer(result, blocked=blocked, clashed=clashed, twins=twins) for result in merged.results
    ]


def _answer(
    result: PushResult,
    *,
    blocked: set[tuple[PushEntity, UUID]],
    clashed: set[tuple[PushEntity, UUID]],
    twins: set[UUID],
) -> PushResult:
    if result.outcome is PushOutcome.rejected:
        return result
    if (result.entity, result.id) in blocked:
        return _rejected(result, PushRejection.wrong_location, _ELSEWHERE)
    if (result.entity, result.id) in clashed:
        return _rejected(result, PushRejection.invalid, _CLASH)
    if result.entity is PushEntity.order and result.id in twins:
        flags = {*result.flags, SyncFlag.duplicate_folio}
        return result.model_copy(update={"flags": [flag for flag in SyncFlag if flag in flags]})
    return result
