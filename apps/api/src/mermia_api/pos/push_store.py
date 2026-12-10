"""TM-162: the database calls of a push (`supabase/migrations/20261205090000_pos_push_apply.sql`).

Every call takes the device, never a tenant or a location: the SQL functions find those from
the paired device, so nothing a push says can point a write at another place. Documents travel
as JSON in the contract's shape, both ways; `push_apply` does the merging in between.
"""

import base64
import datetime as dt
import logging
from collections.abc import Iterable
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ValidationError

from mermia_api.pos.sales_facts import TicketFacts
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift
from tamal_contracts.sync import PushResponse

Conn = psycopg.Connection[Any]
log = logging.getLogger(__name__)


class UnknownDevice(Exception):
    """No paired device has this id: the route answers `401 unauthenticated`."""


class DeviceRevoked(Exception):
    """The device was un-paired: the route answers `401 device_revoked`."""


class PushInFlight(Exception):
    """Another push of the same device is running: the route answers the retryable `503`."""


_ONE_PUSH = "select pg_try_advisory_xact_lock(hashtextextended('tamal/push-device/' || %s, 0))"
"""TM-327: one push at a time per device. A push begun holds its device's lock (shared) until it
commits, and the pushes of one location run one after the other, so a device with many pushes
begun made an un-pairing (the device's lock, exclusive) wait for all of them, past its limit. A
second push of the device is refused at once instead of queueing, and the un-pairing waits for
one push at most. Its own key, not the device's lock: the device's lock must stay shared between
a push and the un-pairing's queue (20261208160000_device_admin.sql part 2)."""


@dataclass(frozen=True, slots=True)
class PushDevice:
    """The device whose token sent the push, as the database knows it."""

    device_id: UUID
    tenant_id: UUID
    location_id: UUID
    timezone: str
    business_day_cutoff: dt.time
    verifier_key_salt: bytes
    """With the server secret of `verifier_key_version`, what the device's verifier key is
    derived from (docs/tamal/02-data-model.md section 3.6)."""
    verifier_key_version: int


@dataclass(frozen=True, slots=True)
class Stored:
    """What the server holds for the ids a push names, at the device's location."""

    orders: dict[UUID, Order]
    shifts: dict[UUID, Shift]
    cash_movements: dict[UUID, CashMovement]
    pin_sessions: dict[UUID, PinSession]
    elsewhere: frozenset[UUID]
    """Ids that are documents of another location or another tenant: `wrong_location`."""
    broken: frozenset[UUID] = frozenset()
    """Ids whose stored document no longer passes the contract's models (stored before a limit
    of section 4 existed): `out_of_range`, and the server keeps it as it is."""


@dataclass(frozen=True, slots=True)
class Known:
    """What the flags need: the catalog and the people of the location."""

    menu_item_ids: frozenset[UUID]
    staff: dict[UUID, frozenset[Permission]]
    sealed_pin_keys: dict[UUID, bytes]
    pin_sessions: list[PinSession]
    """The device's own PIN sessions that started in the window asked for."""


def begin(conn: Conn, device_id: UUID, token_hash: str) -> PushDevice:
    """The first statement of a push: who the device is, and the device's and the location's
    locks, held until the push commits. `token_hash` is the hash of the token the device was
    found by: a token it no longer has (un-paired and paired again since) is `UnknownDevice`.
    Another push of the device still running is `PushInFlight`, before any other lock."""
    taken = conn.execute(_ONE_PUSH, (str(device_id),)).fetchone()
    if taken is None or not taken[0]:
        raise PushInFlight(str(device_id))
    try:
        row = conn.execute(
            "select * from app.pos_push_begin(%s, %s)", (device_id, token_hash)
        ).fetchone()
    except psycopg.errors.NoDataFound as exc:
        raise UnknownDevice(str(device_id)) from exc
    except psycopg.errors.InvalidAuthorizationSpecification as exc:
        raise DeviceRevoked(str(device_id)) from exc
    assert row is not None
    tenant_id, location_id, timezone, cutoff, salt, version = row
    return PushDevice(
        device_id=device_id,
        tenant_id=tenant_id,
        location_id=location_id,
        timezone=timezone,
        business_day_cutoff=cutoff,
        verifier_key_salt=bytes(salt),
        verifier_key_version=version,
    )


def identify(conn: Conn, device_id: UUID, token_hash: str) -> PushDevice:
    """TM-330: who the device is, with no lock taken: a token that is not the device's is
    `UnknownDevice` and an un-paired device `DeviceRevoked` before the push takes any lock, so
    neither queues behind an un-pairing nor bounces off a push in flight. `begin` checks both
    again under the locks (the device may be un-paired or paired again in between)."""
    row = conn.execute(
        """select dv.tenant_id, dv.location_id, dv.revoked_at, l.timezone, l.business_day_cutoff,
                  dv.verifier_key_salt, dv.verifier_key_version
           from public.pos_device dv
           join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
           where dv.id = %s and dv.token_hash = %s""",
        (device_id, token_hash),
    ).fetchone()
    if row is None:
        raise UnknownDevice(str(device_id))
    tenant_id, location_id, revoked_at, timezone, cutoff, salt, version = row
    if revoked_at is not None:
        raise DeviceRevoked(str(device_id))
    return PushDevice(
        device_id=device_id,
        tenant_id=tenant_id,
        location_id=location_id,
        timezone=timezone,
        business_day_cutoff=cutoff,
        verifier_key_salt=bytes(salt),
        verifier_key_version=version,
    )


def sealed_pin_keys(conn: Conn, device_id: UUID) -> dict[UUID, bytes]:
    """The sealed pin keys of the device's location's people, as `load_known` reads them, with
    no lock taken (TM-330: the proof keys are derived before the push takes its locks)."""
    try:
        rows = conn.execute(
            """select id, value from app.pos_push_context(%s, '{}'::uuid[], null, null)
               where kind = 'pin'""",
            (device_id,),
        ).fetchall()
    except psycopg.errors.NoDataFound as exc:  # un-paired since `identify`
        raise DeviceRevoked(str(device_id)) from exc
    return {row_id: base64.b64decode(value) for row_id, value in rows}


def find_key(conn: Conn, device_id: UUID, key_hash: str) -> tuple[str, PushResponse] | None:
    """What a kept Idempotency-Key stood for (the fingerprint) and the answer it got."""
    row = conn.execute(
        "select fingerprint, response from app.pos_push_key_find(%s, %s)", (device_id, key_hash)
    ).fetchone()
    if row is None:
        return None
    return row[0], PushResponse.model_validate_json(row[1])


def keep_key(
    conn: Conn, device_id: UUID, key_hash: str, fingerprint: str, answer: PushResponse
) -> None:
    conn.execute(
        "select app.pos_push_key_keep(%s, %s, %s, %s)",
        (device_id, key_hash, fingerprint, Jsonb(answer.model_dump(mode="json"))),
    )


def load_documents(
    conn: Conn,
    device_id: UUID,
    *,
    orders: Iterable[UUID],
    shifts: Iterable[UUID],
    cash_movements: Iterable[UUID],
    pin_sessions: Iterable[UUID],
) -> Stored:
    rows = conn.execute(
        "select kind, id, document from app.pos_push_documents(%s, %s, %s, %s, %s)",
        (device_id, list(orders), list(shifts), list(cash_movements), list(pin_sessions)),
    ).fetchall()
    found: dict[str, dict[UUID, str]] = {
        "order": {},
        "shift": {},
        "cash_movement": {},
        "pin_session": {},
        "elsewhere": {},
    }
    for kind, doc_id, document in rows:
        found[kind][doc_id] = document  # the SQL function answers only these kinds
    broken: set[UUID] = set()

    def each[T: BaseModel](model: type[T], documents: dict[UUID, str]) -> dict[UUID, T]:
        typed: dict[UUID, T] = {}
        for doc_id, document in documents.items():
            try:
                typed[doc_id] = model.model_validate_json(document)
            except ValidationError:
                broken.add(doc_id)
        return typed

    return Stored(
        orders=each(Order, found["order"]),
        shifts=each(Shift, found["shift"]),
        cash_movements=each(CashMovement, found["cash_movement"]),
        pin_sessions=each(PinSession, found["pin_session"]),
        elsewhere=frozenset(found["elsewhere"]),
        broken=frozenset(broken),
    )


MERGE_SOURCES_READ = 200
"""The most orders `app.pos_push_merge_sources` returns (its `limit`)."""


def load_merge_sources(conn: Conn, device_id: UUID, orders: Iterable[UUID]) -> dict[UUID, Order]:
    """The stored orders of the device's location merged into one of `orders`
    (`app.pos_push_merge_sources`, #481), by id: their lines may back a table merge's copies.
    One that no longer passes the contract's models is left out (it backs nothing)."""
    ids = list(orders)
    if not ids:
        return {}
    rows = conn.execute(
        "select id, document from app.pos_push_merge_sources(%s, %s)", (device_id, ids)
    ).fetchall()
    if len(rows) >= MERGE_SOURCES_READ:
        log.warning("pos push: %d orders merged in, the rest back no copy", len(rows))
    found: dict[UUID, Order] = {}
    for doc_id, document in rows:
        try:
            found[doc_id] = Order.model_validate_json(document)
        except ValidationError:
            log.warning("pos push: merged-in order %s is outside the contract", doc_id)
    return found


def _permissions(role: str) -> frozenset[Permission]:
    try:
        return ROLE_PERMISSIONS[Role(role)]
    except ValueError:  # a role the contract does not know may do nothing
        return frozenset()


def load_known(
    conn: Conn,
    device_id: UUID,
    menu_item_ids: Iterable[UUID],
    since: dt.datetime,
    until: dt.datetime,
) -> Known:
    rows = conn.execute(
        "select kind, id, value from app.pos_push_context(%s, %s, %s, %s)",
        (device_id, list(menu_item_ids), since, until),
    ).fetchall()
    found: dict[str, dict[UUID, str]] = {"menu_item": {}, "staff": {}, "pin": {}, "pin_session": {}}
    for kind, row_id, value in rows:
        found[kind][row_id] = value  # the SQL function answers only these kinds
    sessions: list[PinSession] = []
    for value in found["pin_session"].values():
        try:
            sessions.append(PinSession.model_validate_json(value))
        except ValidationError:  # one outside the models stands behind nothing
            continue
    return Known(
        menu_item_ids=frozenset(found["menu_item"]),
        staff={k: _permissions(v) for k, v in found["staff"].items()},
        sealed_pin_keys={k: base64.b64decode(v) for k, v in found["pin"].items()},
        pin_sessions=sessions,
    )


_WRITE = {
    Order: "select app.pos_push_write_order(%s, %s)",
    Shift: "select app.pos_push_write_shift(%s, %s)",
    CashMovement: "select app.pos_push_write_cash_movement(%s, %s)",
    PinSession: "select app.pos_push_write_pin_session(%s, %s)",
}


def write(conn: Conn, device_id: UUID, document: BaseModel) -> None:
    """Store one merged document, with its audit row. An id that is another location's document
    raises `psycopg.errors.UniqueViolation` with the constraint `pos_push_id_elsewhere`; an id
    inside it that belongs to another document, the same with `pos_push_id_taken`."""
    conn.execute(_WRITE[type(document)], (device_id, Jsonb(document.model_dump(mode="json"))))


def project(conn: Conn, device_id: UUID, order_id: UUID, facts: TicketFacts | None) -> str | None:
    """Write the sales facts of one stored order of the device's location (TM-291): its ticket,
    lines and payments, in the live batch of its location and business date; None removes them.
    Writes only what differs and takes no sync number. Answers the order's gap reason
    (`public.pos_sales_gap`: held, or written but not whole), or None when its facts are whole."""
    row = conn.execute(
        "select app.pos_project_order(%s, %s, %s)",
        (device_id, order_id, None if facts is None else Jsonb(facts.as_json())),
    ).fetchone()
    assert row is not None
    return None if row[0] is None else str(row[0])


def flag_folio_twins(conn: Conn, device_id: UUID, order_ids: list[UUID]) -> set[UUID]:
    """Flags `duplicate_folio` on these orders and on every other order of the location with the
    same folio and business date. Answers the orders that got the flag now."""
    if not order_ids:
        return set()
    rows = conn.execute(
        "select app.pos_push_folio_twins(%s, %s)", (device_id, order_ids)
    ).fetchall()
    return {row[0] for row in rows}
