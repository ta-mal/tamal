"""TM-162: the database calls of a push (`supabase/migrations/20261205090000_pos_push_apply.sql`).

Every call takes the device, never a tenant or a location: the SQL functions find those from
the paired device, so nothing a push says can point a write at another place. Documents travel
as JSON in the contract's shape, both ways; `push_apply` does the merging in between.
"""

import base64
import datetime as dt
import json
import logging
from collections.abc import Iterable, Sequence
from dataclasses import dataclass, field
from typing import Any, NamedTuple
from uuid import UUID

import psycopg
from psycopg.types.json import Jsonb
from pydantic import BaseModel, ValidationError

from mermia_api.pos.sales_facts import TicketFacts
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import CashMovement, Order, PinSession, Shift
from tamal_contracts.sync import PushResponse

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]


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
    waiters_collect: bool = False
    """#1250: the location lets its waiters collect, as `identify` read it (`begin` leaves it
    off: the push's checks use the `identify` copy)."""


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
    of section 4 existed), or whose stored kind this API does not know yet (#923): `out_of_range`,
    and the server keeps it as it is."""
    payments_received: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: when the server first stored each payment of the pushed orders (its own clock)."""
    reversals_received: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#1334: and each payment's reversal, by payment id."""
    voids_received: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: when the server stored the void each held line holds, by line id."""
    events_received: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#1539 items 4 and 7: and each held `merged_in` event, by event id (#2049: and each held
    event a quick void is weighed against, when the push may hold one)."""
    sends_received: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#2049: when the server first stored each held line as sent, by line id."""


@dataclass(frozen=True, slots=True)
class Known:
    """What the flags need: the catalog and the people of the location."""

    menu_item_ids: frozenset[UUID]
    staff: dict[UUID, frozenset[Permission]]
    sealed_pin_keys: dict[UUID, bytes]
    pin_sessions: list[PinSession]
    """The device's own PIN sessions that started in the window asked for."""
    table_ids: frozenset[UUID] | None = None
    """Every table of the device's location, archived ones too (TM-850). None: not checked."""
    table_cash_staff: frozenset[UUID] = frozenset()
    """#1449: the waiters of the location when it lets them collect, else nobody (#1485:
    deactivated ones too)."""
    former_staff: frozenset[UUID] = frozenset()
    """#1485, #1487: the location's deactivated staff with a POS role
    (`PushContext.former_staff`)."""
    sold_out: dict[UUID, dt.datetime | None] = field(default_factory=dict)
    """#1626: the dishes asked for that the location holds agotado, each with the instant of
    its mark (`PushContext.sold_out`)."""
    sold_out_ends: dict[UUID, dt.datetime] = field(default_factory=dict)
    """#1728: of those, the ones whose mark "Por hoy" ends by itself, with the instant
    (`PushContext.sold_out_ends`)."""
    station_ids: frozenset[UUID] | None = None
    """#1811: every station of the device's location, archived ones too
    (`PushContext.station_ids`). None: not checked."""
    joined_tables: dict[UUID, tuple[UUID, dt.datetime]] = field(default_factory=dict)
    """TM-1830: each table of the location another open bill took in, with that bill's id and the
    instant of the join (`PushContext.joined_tables`)."""


def forget_outbox_report(conn: Conn, device_id: UUID, token_hash: str) -> None:
    """#904: the device is sending, so the outbox report it made before stands no longer (the
    freshness gate, contract section 9). Its own short transaction, committed before the push's:
    a push that rolls back (a lock or time limit, a conflicting key) must not bring the old
    report back. One call of `app.pos_forget_outbox_report` (#911). Alone, it waits up to a
    second for the row; a row still held then (an un-pairing, a rename, the gate) raises
    `LockNotAvailable`: the push is answered 503 and sent again, never run with the old report
    standing. Beside another push of the device (the running one emptied the report when it
    began; another's early write is emptying it) it clears what is free and never waits (`begin`
    refuses a second push at once, TM-327). Needs no transaction open."""
    with conn.transaction():
        conn.execute("set local role service_role")
        conn.execute("select app.pos_forget_outbox_report(%s, %s)", (device_id, token_hash))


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
                  dv.verifier_key_salt, dv.verifier_key_version, l.waiters_collect
           from public.pos_device dv
           join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
           where dv.id = %s and dv.token_hash = %s""",
        (device_id, token_hash),
    ).fetchone()
    if row is None:
        raise UnknownDevice(str(device_id))
    tenant_id, location_id, revoked_at, timezone, cutoff, salt, version, collect = row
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
        waiters_collect=collect is True,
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
    broken: set[UUID] = set()
    unknown: set[str] = set()
    for kind, doc_id, document in rows:
        if kind not in found:
            # A migration may add a kind before this API knows it (#923). Unlike a context row,
            # this id is one the push names: the server holds a document for it that this API
            # cannot read. Skipping it would write the id as new over that document, so it is
            # held as `broken`: refused as out of range, the server keeps its document as it is
            # and the device keeps what it sent to push again.
            unknown.add(kind)
            broken.add(doc_id)
            continue
        found[kind][doc_id] = document
    if unknown:
        log.warning("pos_push_documents: unknown row kinds %s held as broken", sorted(unknown))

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


def load_payment_receipts(
    conn: Conn, device_id: UUID, orders: Iterable[UUID]
) -> tuple[dict[UUID, dt.datetime], dict[UUID, dt.datetime]]:
    """#1334: when the server first stored each payment of these orders and its reversal (by
    payment id), by its own clock. The merge bounds a no-PIN undo by the gap between them."""
    rows = conn.execute(
        "select id, received_at, reversal_received_at from app.pos_push_payment_receipts(%s, %s)",
        (device_id, list(orders)),
    ).fetchall()
    paid = {payment_id: received for payment_id, received, _ in rows}
    undone = {payment_id: back for payment_id, _, back in rows if back is not None}
    return paid, undone


def load_fold_receipts(
    conn: Conn, device_id: UUID, orders: Iterable[UUID]
) -> tuple[dict[UUID, dt.datetime], dict[UUID, dt.datetime]]:
    """#1539 items 4 and 7: when the server stored the void each line of these orders holds (by
    line id) and each of their `merged_in` events (by event id), by its own clock. The merge
    orders a take-off against the fold and the carry by them (`tamal_pos_core.fold_receipts`)."""
    wanted = sorted(set(orders), key=str)
    if not wanted:
        return {}, {}
    rows = conn.execute(
        "select kind, id, received_at from app.pos_push_fold_receipts(%s, %s)",
        (device_id, wanted),
    ).fetchall()
    voids = {line_id: at for kind, line_id, at in rows if kind == "void"}
    events = {event_id: at for kind, event_id, at in rows if kind == "event"}
    return voids, events


class QuickVoidReceipts(NamedTuple):
    """#2049: the server's receipts a quick void is judged by, by its own clock."""

    sends: dict[UUID, dt.datetime]
    """When it first stored each line as sent, by line id."""
    voids: dict[UUID, dt.datetime]
    """When it stored the void each line holds, by line id."""
    events: dict[UUID, dt.datetime]
    """When it first stored each `merged_in`, `kitchen_ready`, `served`, `line_remade` and
    `allergy_checked` event, by event id."""


def load_quick_void_receipts(
    conn: Conn, device_id: UUID, orders: Iterable[UUID]
) -> QuickVoidReceipts:
    """#2049: the receipts of these orders' lines and events for a push that holds a quick void
    (`tamal_pos_core.quick_void`); also all that `load_fold_receipts` reads of them."""
    wanted = sorted(set(orders), key=str)
    if not wanted:
        return QuickVoidReceipts({}, {}, {})
    rows = conn.execute(
        "select kind, id, received_at from app.pos_push_quick_void_receipts(%s, %s)",
        (device_id, wanted),
    ).fetchall()
    found: dict[str, dict[UUID, dt.datetime]] = {"sent": {}, "void": {}, "event": {}}
    for kind, row_id, at in rows:
        found[kind][row_id] = at
    return QuickVoidReceipts(found["sent"], found["void"], found["event"])


def load_left_received(
    conn: Conn, device_id: UUID, closed_shifts: Iterable[UUID]
) -> dict[tuple[UUID, UUID], int]:
    """#1496: by (closed shift, waiter), what the stored receipts of these closed shifts received
    (`PushContext.left_received`): a new receipt above what the close left with her is flagged
    `duplicate_hand_in`. #1527: never a held receipt or correction (`table_cash.left_stands`)."""
    wanted = sorted(set(closed_shifts))
    if not wanted:
        return {}
    rows = conn.execute(
        "select from_shift_id, from_staff_id, received from app.pos_push_left_received(%s, %s)",
        (device_id, wanted),
    ).fetchall()
    return {(shift_id, staff_id): int(received) for shift_id, staff_id, received in rows}


def load_cross_receipts(
    conn: Conn, device_id: UUID, shifts: Iterable[UUID]
) -> dict[UUID, CashMovement]:
    """#1521: by id, the stored receipts of a waiter's cash charged into these shifts made in
    other shifts of the location, and the corrections of them (`PushContext.cross_receipts`):
    what a close of such a shift left with her is read with them (`left_cash.left_by_close`)."""
    wanted = sorted(set(shifts), key=str)
    if not wanted:
        return {}
    rows = conn.execute(
        "select id from app.pos_push_cross_receipts(%s, %s)", (device_id, wanted)
    ).fetchall()
    ids = [movement_id for (movement_id,) in rows]
    if not ids:
        return {}
    return load_documents(
        conn, device_id, orders=(), shifts=(), cash_movements=ids, pin_sessions=()
    ).cash_movements


def load_covered(conn: Conn, device_id: UUID, payment_ids: Iterable[UUID]) -> dict[UUID, UUID]:
    """TM-1511: by payment, the earliest stored receipt covering it
    (`PushContext.covered_payments`): a new receipt of a payment another receipt covers is
    flagged `duplicate_hand_in`."""
    wanted = sorted(set(payment_ids))
    if not wanted:
        return {}
    rows = conn.execute(
        "select payment_id, movement_id from app.pos_push_covered(%s, %s)", (device_id, wanted)
    ).fetchall()
    return {payment_id: movement_id for payment_id, movement_id in rows}


def load_stations(conn: Conn, device_id: UUID) -> frozenset[UUID]:
    """#1811: every station of the device's location, archived ones too
    (`PushContext.station_ids`): a dish moved with "Pasar a…" to any other station is stored and
    held `sync_conflict`."""
    rows = conn.execute("select station_id from app.pos_push_stations(%s)", (device_id,)).fetchall()
    return frozenset(station_id for (station_id,) in rows)


CHAIN_HOPS = 16
"""#1760: how many links of a chain of corrections a push reads past each correction's own
target (one query per link, for every correction of the push at once). A tablet corrects no
correction, so an honest push reads none; past the limit a forged chain is only left unflagged
(it still counts in no drawer: `correction_chain.uncounted_corrections`)."""


def load_corrected(conn: Conn, device_id: UUID, aims: Iterable[UUID]) -> dict[UUID, CashMovement]:
    """#1524: the stored movements a push's corrections point at (`aims`), by id, with their
    flags; #1760: and, for each that is itself a correction, the movements its chain points at
    in turn, up to `CHAIN_HOPS` links, so a correction of a payout through a chain is flagged
    (`PushContext.corrected`)."""
    found: dict[UUID, CashMovement] = {}
    wanted = sorted(set(aims), key=str)
    for _ in range(CHAIN_HOPS + 1):
        if not wanted:
            break
        got = load_documents(
            conn, device_id, orders=(), shifts=(), cash_movements=wanted, pin_sessions=()
        ).cash_movements
        found |= got
        nexts = {m.corrects_id for m in got.values() if m.corrects_id is not None}
        wanted = sorted(nexts - found.keys(), key=str)
    return found


MAX_TIP_PAYMENTS = 2000
MAX_TIP_ORDERS = 1000
MAX_TIP_PAYOUTS = 500
"""#1591: at most this many payments a push's payouts name, orders of them and stored payouts
naming them are read (a tablet's payouts name its waiters' card payments of a day), so a forged
push cannot make the push read more. A payment left unread is in `TipChecks.unread`: a payout
naming one is flagged `tip_amount_mismatch` (security review: made-up ids never hide a real
one). Past the stored-payout limit every payment the push names counts as unread, so every
payout of that push is flagged (false flags, never a hidden tip)."""


@dataclass(frozen=True, slots=True)
class TipChecks:
    """#1591: what the push reads for the payments its payouts name (`PushContext.tip_payouts`,
    `tip_orders`, `tips_elsewhere`, `tips_unread`)."""

    payouts: dict[UUID, CashMovement] = field(default_factory=dict)
    orders: dict[UUID, Order] = field(default_factory=dict)
    elsewhere: frozenset[UUID] = frozenset()
    unread: frozenset[UUID] = frozenset()


def load_tip_checks(conn: Conn, device_id: UUID, payment_ids: Iterable[UUID]) -> TipChecks:
    """#1591: for the payments a push's payouts name, the stored payouts naming any of them,
    the order of each held at the device's location (by payment id), those held in another
    location of the tenant, and those left unread past the limits."""
    named = sorted(set(payment_ids))
    if not named:
        return TipChecks()
    wanted = named[:MAX_TIP_PAYMENTS]
    unread = set(named[MAX_TIP_PAYMENTS:])
    payouts = [
        movement_id
        for (movement_id,) in conn.execute(
            "select movement_id from app.pos_push_tip_payouts(%s, %s) limit %s",
            (device_id, wanted, MAX_TIP_PAYOUTS + 1),
        ).fetchall()
    ]
    if len(payouts) > MAX_TIP_PAYOUTS:  # some unread: no payment of these can be told apart
        payouts, unread = payouts[:MAX_TIP_PAYOUTS], set(named)
    rows = conn.execute(
        "select payment_id, order_id, here from app.pos_push_tip_orders(%s, %s)",
        (device_id, wanted),
    ).fetchall()
    elsewhere = frozenset(payment_id for payment_id, _, here in rows if not here)
    order_ids = sorted({order_id for _, order_id, here in rows if here}, key=str)
    kept = set(order_ids[:MAX_TIP_ORDERS])
    unread |= {payment_id for payment_id, order_id, here in rows if here and order_id not in kept}
    if unread:
        log.warning("pos push: device %s payouts name %d payments; %d left unread",
                    device_id, len(named), len(unread))  # fmt: skip
    docs = load_documents(
        conn, device_id, orders=sorted(kept, key=str), shifts=(), cash_movements=payouts,
        pin_sessions=(),
    )  # fmt: skip
    by_payment = {pay.id: o for o in docs.orders.values() for pay in o.payments}
    return TipChecks(docs.cash_movements, by_payment, elsewhere, frozenset(unread))


def permissions_of_role(role: str, *, waiters_collect: bool = False) -> frozenset[Permission]:
    """What the role holds for the push's checks. #1250 (proposed): a waiter of a location that
    lets its waiters collect (`Location.waiters_collect`) also holds `pos.pay`, and only that."""
    try:
        known = Role(role)
    except ValueError:  # a role the contract does not know may do nothing
        return frozenset()
    held = ROLE_PERMISSIONS[known]
    if waiters_collect and known is Role.waiter:
        return held | {Permission.pos_pay}
    return held


def load_known(
    conn: Conn,
    device_id: UUID,
    menu_item_ids: Iterable[UUID],
    since: dt.datetime,
    until: dt.datetime,
    waiters_collect: bool = False,
) -> Known:
    """What the push's checks know of the location. `waiters_collect` (#1250): its setting."""
    rows = conn.execute(
        "select kind, id, value from app.pos_push_context(%s, %s, %s, %s)",
        (device_id, list(menu_item_ids), since, until),
    ).fetchall()
    found: dict[str, dict[UUID, str]] = {
        "menu_item": {},
        "staff": {},
        "pin": {},
        "pin_session": {},
        "table": {},
        "former_staff": {},  # #1485: deactivated, with their POS role
        "sold_out": {},  # #1626: agotado at the location, with the instant of the mark
        "sold_out_until": {},  # #1728: when a mark "Por hoy" of those ends by itself
        "joined_table": {},  # TM-1830: `<holding bill> <instant of the join>` by table
    }
    unknown: set[str] = set()
    for kind, row_id, value in rows:
        if kind not in found:  # a migration may add a kind before this API knows it (TM-922)
            unknown.add(kind)
            continue
        found[kind][row_id] = value
    if unknown:
        log.warning("pos_push_context: skipped unknown row kinds %s", sorted(unknown))
    sessions: list[PinSession] = []
    for value in found["pin_session"].values():
        try:
            sessions.append(PinSession.model_validate_json(value))
        except ValidationError:  # one outside the models stands behind nothing
            continue
    collect = waiters_collect
    return Known(
        menu_item_ids=frozenset(found["menu_item"]),
        staff={
            k: permissions_of_role(v, waiters_collect=collect) for k, v in found["staff"].items()
        },
        table_ids=frozenset(found["table"]),
        # #1485: a waiter deactivated before her phone synced still hands over what she took
        # TODO: #1490 cash taken after she was deactivated is plain drawer cash
        table_cash_staff=frozenset(
            k
            for k, v in (found["staff"] | found["former_staff"]).items()
            if collect and v == Role.waiter.value
        ),
        former_staff=frozenset(found["former_staff"]),
        sold_out={
            # a null instant (a dish marked before the column was kept) counts for any send
            k: dt.datetime.fromisoformat(v) if v else None
            for k, v in found["sold_out"].items()
        },
        sold_out_ends={k: dt.datetime.fromisoformat(v) for k, v in found["sold_out_until"].items()},
        joined_tables={
            k: (UUID(holder), dt.datetime.fromisoformat(since))
            for k, (holder, since) in (
                (table, value.split(" ", 1)) for table, value in found["joined_table"].items()
            )
        },
        sealed_pin_keys={k: base64.b64decode(v) for k, v in found["pin"].items()},
        pin_sessions=sessions,
        station_ids=load_stations(conn, device_id),
    )


_KIND = {Order: "order", Shift: "shift", CashMovement: "cash_movement", PinSession: "pin_session"}


@dataclass(frozen=True, slots=True)
class Refusal:
    """What the database said when it refused a document or its facts: the SQLSTATE, the
    constraint (None when the error names none) and the primary message, as `psycopg.Error.diag`
    gives them."""

    sqlstate: str
    constraint: str | None
    message: str


@dataclass(frozen=True, slots=True)
class ToWrite:
    document: BaseModel
    facts: TicketFacts | None = None
    """An order's sales facts (`sales_facts.project`; None removes them). Ignored for the other
    kinds."""


@dataclass(frozen=True, slots=True)
class Written:
    refused: Refusal | None
    """Set when the database refused the document: nothing of it was stored."""
    facts_gap: str | None = None
    """A stored order's gap reason (`project`), `refused` when its facts were, else None."""
    facts_refused: Refusal | None = None


def write_all(
    conn: Conn, device_id: UUID, tenant_id: UUID, items: Sequence[ToWrite]
) -> list[Written]:
    """TM-523: store merged documents, in this order, with their audit rows, and project each
    stored order's sales facts (TM-291), in one round trip (`app.pos_push_write_all`). Each
    document, and each order's facts, in a subtransaction of its own: what the database refuses
    of one (an integrity or data error, or our own 42501 `pos_document_refused`) drops it alone
    and is answered in its `Written`; facts refused leave the order the durable gap `refused`.
    Any other error fails the call and is raised. `tenant_id` is the device's
    (`PushDevice.tenant_id`). An id that is another location's document is refused with the
    constraint `pos_push_id_elsewhere`; an id inside it that belongs to another document,
    `pos_push_id_taken`."""
    if not items:
        return []
    # Each document as its own JSON text, made jsonb inside its own subtransaction: one that no
    # jsonb can hold (a NUL character, 22P05) is refused alone, not the whole call.
    kinds = [_KIND[type(item.document)] for item in items]
    documents = [json.dumps(item.document.model_dump(mode="json")) for item in items]
    facts = [None if item.facts is None else json.dumps(item.facts.as_json()) for item in items]
    rows = conn.execute(
        "select doc_no, write_state, write_constraint, write_message, facts_gap, facts_state,"
        " facts_constraint, facts_message"
        " from app.pos_push_write_all(%s, %s, %s::text[], %s::text[], %s::text[])",
        (device_id, tenant_id, kinds, documents, facts),
    ).fetchall()
    by_no = {row[0]: row[1:] for row in rows}
    if sorted(by_no) != list(range(1, len(items) + 1)):  # the SQL answers one row per document
        raise RuntimeError("pos_push_write_all did not answer every document")

    def refusal(state: str | None, constraint: str | None, message: str | None) -> Refusal | None:
        return None if state is None else Refusal(state, constraint, message or "")

    return [
        Written(
            refused=refusal(*by_no[n][0:3]),
            facts_gap=by_no[n][3],
            facts_refused=refusal(*by_no[n][4:7]),
        )
        for n in range(1, len(items) + 1)
    ]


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
