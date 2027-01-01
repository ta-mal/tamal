"""TM-162: what `POST /v1/pos/sync/push` does, short of HTTP (docs/tamal/03-api-contract.md
sections 5.1, 5.2 and 5.5).

`apply_push` is what the route will call with the device its token names. One transaction per
push, as service_role, with a statement and a lock time limit:

0. Before any lock (TM-330): the token must be the device's and the device paired
   (`push_store.identify`), and the proof keys are derived (`_EarlyKeys`).
1. `app.pos_push_begin`: the device's tenant and location (never the body's), and the location's
   sync lock, so two pushes of one location run one after the other, with their read, merge and
   write of the same order. An unknown or un-paired device raises before anything is read.
2. With an Idempotency-Key: the same key and the same documents (`sent_at` left out) replay the
   first answer and write nothing; other documents raise `IdempotencyConflict` (409).
3. Each document is checked on its own (`push_prepare`): one that does not pass the models
   comes back `rejected` / `invalid`; one with an instant outside any calendar is stored at the
   calendar's edge and flagged `clock_skew` (#1009). New facts take
   the pushing device as theirs.
4. Read what the push names, merge with `tamal_pos_core.merge_push` (it recomputes every amount
   with the money rules and flags `totals_mismatch` when the device's differ: the server's
   amounts are stored, the sale is never refused), and write what changed through the
   database's SECURITY DEFINER functions, each with its audit row, each document in its own
   subtransaction: one that the database refuses is answered `rejected` alone and the rest of the
   push is stored. Every row written takes the location's next sync number (TM-161's triggers),
   so the next pull of every device brings it.
5. Each written order's sales facts (`sale_ticket`, `sale_line`, `payment`) follow it, in their
   own subtransaction (TM-291): what the MermIA readers and the costing engine count. Facts the
   database refuses or holds never refuse the sale: the order gets a durable gap that
   `sales_reproject.gaps` lists and `sales_reproject.reproject` heals.
   Steps 4 and 5 run in one call for all the documents (`push_store.write_all`, TM-523): on
   staging each statement is a network round trip, and one per document and per order's facts
   took a push of 200 orders past PUSH_TIMEOUT.
6. `duplicate_folio`, which needs the other orders of the day, is added after the writes.

The connection must have no transaction open, and its login must be allowed to `set role
service_role` (the backend's is).

The route (`mermia_api.v1.pos_push`) counts the bytes it reads and answers 413 over
MAX_PUSH_BYTES before it parses the body.
"""

import datetime as dt
import hashlib
import json
import logging
from collections.abc import Callable, Mapping, Set
from dataclasses import dataclass, replace
from functools import partial
from uuid import UUID

import psycopg
from psycopg.pq import TransactionStatus
from pydantic import BaseModel

from mermia_api.pos import (
    menu_prices,
    push_prepare,
    push_store,
    remake_costs,
    sales_facts,
    sales_reproject,
)
from mermia_api.pos.push_store import Conn, PushDevice
from tamal_contracts.pos import CashMovementKind, Order, SyncFlag
from tamal_contracts.sync import (
    MAX_DOCUMENT_BYTES,
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResponse,
    PushResult,
    document_size,
)
from tamal_pos_core import PushContext, PushMerge, StoredDocuments, business_date, merge_push
from tamal_pos_core.carried_voids import fold_sources_needed
from tamal_pos_core.change_fix import fix_shift_ids
from tamal_pos_core.context import DEFAULT_PIN_SESSION_MAX
from tamal_pos_core.dish_refund import refund_shift_ids
from tamal_pos_core.fold_receipts import receipts_needed
from tamal_pos_core.held_takeout import hold_receipts_needed
from tamal_pos_core.undo_charge import UNDO_CHARGE_REASON

log = logging.getLogger(__name__)

BACKEND_ROLE = "service_role"
STATEMENT_TIMEOUT = "15s"
"""One statement of a push. The biggest writes all of a push's documents (TM-523,
`push_store.write_all`); PUSH_TIMEOUT, below it, stops the whole push first."""
LOCK_TIMEOUT = "10s"
"""How long a push waits for its location's lock (another push of the location) or a row. Past
it the push fails whole (55P03), writes nothing, and the device sends it again. It must stay
below STATEMENT_TIMEOUT: the wait for the lock is inside one statement, and that limit counts
it, so a longer lock limit never fires and a busy location answers 57014 instead."""
PUSH_TIMEOUT = "8s"
"""TM-294: the whole push from the moment it holds its location's lock (Postgres 17's
`transaction_timeout`, armed after `pos_push_begin`, so the wait for the lock does not count).
`statement_timeout` limits one statement only; a push runs hundreds, and merges in Python
between them. Past the cap the server ends the transaction and its connection: everything rolls
back, the lock is free even while Python is still busy, and psycopg raises `TransactionTimeout`
(the route's retryable 503). 8 s because:

- below LOCK_TIMEOUT (10 s): the next push of the location waits that long for the lock, so one
  push alone can never make it time out;
- about 9 times the biggest push measured locally (200 orders of 9 lines, 1.4 MB, 0.9 s), for a
  slower host and a network between the API and the database. A push the cap stops is sent again
  whole, so a cap a real push cannot meet would stop that device's sync for good;
- the un-pairing (`device_admin.LOCK_TIMEOUT`, 5 s) waits for the one push its device may have
  in flight (TM-327). A normal push ends far inside that; a hostile one stretched toward this cap
  can make an un-pairing attempt answer 503, and each retry again waits for one push only (pushes
  the device starts while it waits queue behind it). A cap under 5 s would close that gap, at the
  cost of the margin above for real pushes."""
DOCUMENT_REFUSED = "pos_document_refused"
"""The constraint name our own checks give their 42501 (the fact guards, a document of another
location). Another 42501, such as a grant lost in a deploy, is not the document's: it fails the
whole push."""

ProofKeySource = Callable[[PushDevice, Mapping[UUID, bytes]], Mapping[UUID, bytes]]
"""Each person's proof key on the pushing device (`tamal_contracts.pin.proof_key`), from the
device's verifier key material and each person's sealed pin key. Both need the server secret
(docs/tamal/02-data-model.md section 3.6). A person left out has every proof fail:
`identity_unverified`, never a refusal. It must answer a mapping: `apply_push` refuses
`tamal_pos_core.UNCHECKED` (no identity checks), which is only for the mock and the merge tests.
The real one is `mermia_api.server_secret.ServerSecrets.proof_keys`, the only one the route
passes."""


class IdempotencyConflict(Exception):
    """The Idempotency-Key was used for other documents: the route answers 409
    `idempotency_conflict`."""


_ELSEWHERE = "the document's id, or its shift, belongs to another location"
_CLASH = "an id inside the document already belongs to another document"
# TODO: 03 section 5.2 rejects only a document that fails the models or is another location's;
# a line, payment, check or event id that another order of this location already holds is
# neither (only a client that reuses ids reaches it). It is answered `invalid`, since storing
# it would move another sale's line. Confirm the reading (both devs approve contract text).
_TOO_BIG = f"the merged document would be larger than {MAX_DOCUMENT_BYTES} bytes"
_BROKEN = "the document the server holds is outside the contract's limits"
MAX_UNDONE_PASSES = 3
"""#670: after this many passes undone, no order merges into another any more (the last pass)."""

type Refused = dict[tuple[PushEntity, UUID], tuple[PushRejection, str]]
"""The documents a push refuses, by kind and id, and why: the code and message of the answer."""


def push_fingerprint(request: PushRequest) -> str:
    """What an Idempotency-Key stands for: the documents, without `sent_at` (new on every
    attempt). The same documents always give the same text, as the mock compares them."""
    documents = json.dumps(request.model_dump(mode="json", exclude={"sent_at"}), sort_keys=True)
    return hashlib.sha256(documents.encode("utf-8")).hexdigest()


def key_hash(idempotency_key: str) -> str:
    return hashlib.sha256(idempotency_key.encode("utf-8")).hexdigest()


def _derive(
    proof_keys: ProofKeySource, device: PushDevice, sealed: Mapping[UUID, bytes]
) -> Mapping[UUID, bytes]:
    keys = proof_keys(device, sealed)
    if not isinstance(keys, Mapping):  # UNCHECKED would turn every identity check off
        raise TypeError("apply_push needs the proof keys: UNCHECKED is for the mock and tests")
    return keys


@dataclass(frozen=True, slots=True)
class _EarlyKeys:
    """TM-330: the proof keys, derived before the push takes any lock, so the time under the
    location's lock and its cap (PUSH_TIMEOUT) covers only the reads, the merge and the writes,
    and a server secret the device's key cannot be made with (`UnknownSecretVersion`) is raised
    holding nothing. They stand only if what they came from is what the push reads under the
    lock: the same pairing (salt and secret version) and the same sealed pin keys. A PIN set
    while the push waited for its location makes them be derived again there."""

    device: PushDevice
    sealed: Mapping[UUID, bytes]
    keys: Mapping[UUID, bytes]

    def still_good(self, device: PushDevice, sealed: Mapping[UUID, bytes]) -> bool:
        def made_of(d: PushDevice) -> tuple[object, ...]:
            return d.device_id, d.tenant_id, d.verifier_key_salt, d.verifier_key_version

        return made_of(self.device) == made_of(device) and dict(self.sealed) == dict(sealed)


def apply_push(
    conn: Conn,
    device_id: UUID,
    request: PushRequest,
    *,
    token_hash: str,
    received_at: dt.datetime,
    proof_keys: ProofKeySource,
    idempotency_key: str | None = None,
) -> PushResponse:
    """Merge and store one push from the device `device_id` (the token's, never the body's),
    found by the token whose hash is `token_hash`.

    Raises `push_store.UnknownDevice`, `push_store.DeviceRevoked` (401) and
    `IdempotencyConflict` (409), and `push_store.PushInFlight` while another push of the device
    runs (TM-327, the route's 503); nothing is written then. A database error that is not one
    document's (a lock or statement time limit, `TransactionTimeout` past PUSH_TIMEOUT, a lost
    connection) also writes nothing and propagates: the device sends the push again. After
    `TransactionTimeout` the connection is closed. `received_at` is the server's clock:
    `clock_skew` and the answer's `server_time`."""
    if conn.autocommit or conn.info.transaction_status != TransactionStatus.IDLE:
        raise ValueError("needs a connection that is not autocommit and has no transaction open")
    push_store.forget_outbox_report(conn, device_id, token_hash)  # #904, committed on its own
    with conn.transaction():
        conn.execute(f"set local role {BACKEND_ROLE}")
        conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
        conn.execute(f"set local lock_timeout = '{LOCK_TIMEOUT}'")
        conn.execute("set local transaction_timeout = 0")  # a role's default would start it now
        # TM-330: who sends it, and the proof keys, before any lock (see `_EarlyKeys`).
        early = push_store.identify(conn, device_id, token_hash)
        sealed = push_store.sealed_pin_keys(conn, device_id)
        early_keys = _EarlyKeys(early, sealed, _derive(proof_keys, early, sealed))
        device = push_store.begin(conn, device_id, token_hash)
        # Armed only now, once the locks are held: the timer starts when the setting changes
        # inside a transaction that had none (Postgres 17, `assign_transaction_timeout`).
        conn.execute(f"set local transaction_timeout = '{PUSH_TIMEOUT}'")
        hashed = fingerprint = None
        if idempotency_key is not None:
            hashed, fingerprint = key_hash(idempotency_key), push_fingerprint(request)
            kept = push_store.find_key(conn, device_id, hashed)
            if kept is not None:
                if kept[0] != fingerprint:
                    raise IdempotencyConflict("this Idempotency-Key was used for other documents")
                return kept[1]
        answer = PushResponse(
            results=_merge_and_write(conn, device, request, received_at, proof_keys, early_keys),
            server_time=received_at,
        )
        if hashed is not None and fingerprint is not None:
            push_store.keep_key(conn, device_id, hashed, fingerprint, answer)
    return answer


def _rejected(result: PushResult, code: PushRejection, message: str) -> PushResult:
    return PushResult(
        entity=result.entity, id=result.id, outcome=PushOutcome.rejected, code=code, message=message
    )


# The errors of one document, which `app.pos_push_write_all` answers instead of raising: class
# 23 (integrity), class 22 (data), and a 42501 only with DOCUMENT_REFUSED. Any other error,
# another 42501 included, fails the whole push.
_OUT_OF_RANGE = {"22003", "22008"}  # a number or an instant the column cannot hold


def _why_not_stored(refusal: push_store.Refusal) -> tuple[PushRejection, str]:
    """The answer for a document the database refused. Messages name constraints and columns,
    never a value the device sent."""
    constraint, sqlstate = refusal.constraint, refusal.sqlstate
    if constraint == "pos_push_id_elsewhere":
        return PushRejection.wrong_location, _ELSEWHERE
    if constraint == "pos_push_id_taken" or (
        sqlstate == "23505" and constraint is not None and constraint.endswith("_pkey")
    ):  # the second: a push of another location stored the same id at the same moment
        return PushRejection.invalid, _CLASH
    if sqlstate in _OUT_OF_RANGE:
        return PushRejection.out_of_range, "a number or an instant is beyond what the server holds"
    if sqlstate == "42501":  # our own refusal: the SQL raises any other again
        reason = refusal.message or "a stored fact cannot change this way"
        return PushRejection.invalid, f"the server refused the change: {reason}"
    rule = constraint or sqlstate or "unknown"
    return PushRejection.invalid, f"the server could not store it ({rule}); report it"


def _too_big(doc: BaseModel) -> bool:
    """An order that grew past what one document may be (contract section 5): every device
    would get it whole on its next pull and could never push it back."""
    return isinstance(doc, Order) and document_size(doc.model_dump(mode="json")) > (
        MAX_DOCUMENT_BYTES
    )


def _merge_and_write(
    conn: Conn,
    device: PushDevice,
    request: PushRequest,
    received_at: dt.datetime,
    proof_keys: ProofKeySource,
    early: _EarlyKeys,
) -> list[PushResult]:
    docs = push_prepare.sort_out(request)
    orders, shifts = list(docs.orders.values()), list(docs.shifts.values())
    cash, sessions = list(docs.cash_movements.values()), list(docs.pin_sessions.values())
    paid_into = {payment.shift_id for order in orders for payment in order.payments}
    # #1810: the drawers the pushed change corrections name, so the server knows which it holds
    # closed even when the push leaves out the payments it stores (`unbacked_change_fixes`)
    fix_named = fix_shift_ids(orders)
    # #1496: the closed shifts receipts name, for what each close left (`duplicate_hand_in`)
    left_from = {m.from_shift_id for m in cash if m.from_shift_id is not None}
    covered_ids = {pid for m in cash for pid in m.covers_payment_ids or ()}
    # #1591: the payments the push's payouts name: the payouts and orders that tell whose tips
    tip_ids = {
        pid
        for m in cash
        if m.kind is CashMovementKind.tip_payout
        for pid in m.covers_payment_ids or ()
    }
    tips = push_store.load_tip_checks(conn, device.device_id, tip_ids)
    # #1524: the stored movements the push's corrections point at, and the shifts they name: a
    # correction of another open shift's receipt once that shift is closed is a manager's;
    # #1760: with the rest of a chain of corrections, to flag a correction of a payout through it
    aims = {m.corrects_id for m in cash if m.corrects_id is not None}
    corrected = push_store.load_corrected(conn, device.device_id, aims)
    aimed_at = {
        t.from_shift_id for i, t in corrected.items() if i in aims and t.from_shift_id is not None
    }
    stored = push_store.load_documents(
        conn,
        device.device_id,
        orders=[order.id for order in orders],
        shifts={shift.id for shift in shifts}
        | paid_into
        | {m.shift_id for m in cash}
        | left_from
        | aimed_at
        | fix_named,
        cash_movements=[movement.id for movement in cash],
        pin_sessions=[session.id for session in sessions],
    )
    # #1689: the drawers the dish refunds of the push's orders (and of their stored copies) name
    # that are not loaded yet: only a shift of this location counts (another location's is in
    # `elsewhere`, an unknown one nowhere), so a refund paid from neither is `sync_conflict`.
    # TODO: #1699 check the named drawers exist without loading them, or cap how many are read.
    refund_named = refund_shift_ids([*orders, *stored.orders.values()]) - stored.shifts.keys()
    refund_held = (
        push_store.load_documents(
            conn, device.device_id, orders=(), shifts=sorted(refund_named, key=str),
            cash_movements=(), pin_sessions=(),
        ).shifts.keys()
        if refund_named
        else set()
    )  # fmt: skip
    # #1444 review: a carried void is exempt only over a fold the server held, so the push reads
    # the bills behind the folds of the copies it may carry onto, at most `MAX_FOLD_SOURCES`, of
    # this location only (`app.pos_push_documents`; another location's is not read, refuses nil).
    folded = fold_sources_needed(orders, stored.orders)
    fold_sources = (
        push_store.load_documents(
            conn, device.device_id, orders=folded, shifts=(), cash_movements=(), pin_sessions=()
        ).orders
        if folded
        else {}
    )
    # #1334: only an order that holds or brings a no-PIN undo needs the server's receipts of its
    # payments and reversals.
    if any(
        x.reversal is not None and x.reversal.reason_code == UNDO_CHARGE_REASON
        for order in [*orders, *stored.orders.values()]
        for x in order.payments
    ):
        paid_at, reversed_at = push_store.load_payment_receipts(
            conn, device.device_id, [order.id for order in orders]
        )
        stored = replace(stored, payments_received=paid_at, reversals_received=reversed_at)
    # #1539 items 4 and 7: only a push near a fold needs the server's receipts of the held voids
    # and `merged_in` events, of the orders it names and the bills behind their folds.
    if wanted := receipts_needed(orders, [*stored.orders.values(), *fold_sources.values()]):
        voids_at, events_at = push_store.load_fold_receipts(conn, device.device_id, wanted)
        stored = replace(stored, voids_received=voids_at, events_received=events_at)
    # TM-2138: a take-out for later needs the server's receipts of its voids and its "Mandar ya"
    # events: a void stored while the order was still held from the kitchen needs no PIN.
    receipts_at: dt.datetime | None = None
    if takeouts := hold_receipts_needed(orders, stored.orders.values()):
        # The clock that stamps this push's own receipts (`void_received_at`, an event's
        # `created_at`: both the transaction's `now()`), so its verdict matches later pushes'.
        receipts_at = push_store.transaction_now(conn)
        voids_at, events_at = push_store.load_hold_receipts(conn, device.device_id, takeouts)
        stored = replace(
            stored,
            voids_received={**stored.voids_received, **voids_at},
            events_received={**stored.events_received, **events_at},
        )
    # #292: a payment into another location's shift is stored as sent: the contract rejects a
    # cash movement for it but never a sale (03 section 5.2). The shift report counts only the
    # payments of its own location, and since contract v0.9 the reports of the order's location
    # list it in `ShiftReport.stray_payments` (`tamal_pos_core.shift_report`).
    for shift_id in paid_into & stored.elsewhere:
        log.warning("pos push: device %s paid into shift %s of another location",
                    device.device_id, shift_id)  # fmt: skip
    owned = push_prepare.own_new_facts(
        docs,
        device.device_id,
        orders=stored.orders,
        shifts=stored.shifts,
        cash_movements=stored.cash_movements,
    )
    orders, shifts, cash = (
        list(docs.orders.values()),
        list(docs.shifts.values()),
        list(docs.cash_movements.values()),
    )
    instants = [at for doc in (*orders, *shifts, *cash) for at in push_prepare.instants(doc)]
    known = push_store.load_known(
        conn,
        device.device_id,
        {line.menu_item_id for order in (*orders, *stored.orders.values()) for line in order.lines},
        min(instants, default=received_at) - DEFAULT_PIN_SESSION_MAX,
        max(instants, default=received_at),
        early.device.waiters_collect,
    )
    keys = early.keys
    if not early.still_good(device, known.sealed_pin_keys):  # a PIN changed while it waited
        keys = _derive(proof_keys, device, known.sealed_pin_keys)
    day_of = partial(business_date, timezone=device.timezone, cutoff=device.business_day_cutoff)
    ctx = PushContext(
        location_id=device.location_id,
        device_id=device.device_id,
        received_at=received_at,
        receipts_at=receipts_at,
        menu_item_ids=known.menu_item_ids,
        menu_prices=menu_prices.load(
            conn, device.device_id, orders, stored.orders, day_of, today=day_of(received_at)
        ),
        # #1626: a dish sent while the location held it agotado is flagged `sold_out_sent`
        sold_out=known.sold_out,
        sold_out_ends=known.sold_out_ends,  # #1728: a mark "Por hoy" that ended raises nothing
        # #1597: the recipe cost of the dishes the push's new remakes throw away
        remake_cost_on=remake_costs.load(conn, device.device_id, orders, stored.orders, day_of),
        staff=known.staff,
        table_cash_staff=known.table_cash_staff,
        former_staff=known.former_staff,
        table_ids=known.table_ids,
        # TM-1830: an order opened on a table another open bill took in is `sync_conflict`
        joined_tables=known.joined_tables,
        # #1496: a receipt of cash another stored receipt received is `duplicate_hand_in`;
        # #1521: a correction names no shift, so the shifts its target names are read too
        left_received=push_store.load_left_received(conn, device.device_id, left_from | aimed_at),
        # TM-1511: a second receipt of a payment another receipt covers is `duplicate_hand_in`
        covered_payments=push_store.load_covered(conn, device.device_id, covered_ids),
        # #1591: a payout is checked against the tips it names, and against other payouts
        tip_payouts=tips.payouts,
        tip_orders=tips.orders,
        tips_elsewhere=tips.elsewhere,
        tips_unread=tips.unread,
        corrected=corrected,
        # #1521: what a close left is read with other drawers' receipts of its cash
        cross_receipts=push_store.load_cross_receipts(conn, device.device_id, left_from | aimed_at),
        business_date_of=day_of,
        proof_keys=keys,
        # TM-2264: who has a PIN on record here, whether or not the key opens, read with the keys
        pin_holders=frozenset(known.sealed_pin_keys),
        # #1689: a dish refund paid from no shift of this location is `sync_conflict`
        refund_shifts=frozenset(stored.shifts) | frozenset(refund_held),
    )
    # Refused before writing: another place's document, a cash movement of another place's
    # shift, a stored document outside the limits.
    named = [
        *((PushEntity.pin_session, doc.id) for doc in sessions),
        *((PushEntity.shift, doc.id) for doc in shifts),
        *((PushEntity.order, doc.id) for doc in orders),
        *((PushEntity.cash_movement, doc.id) for doc in cash),
    ]
    first: Refused = {}
    for entity, doc_id in named:
        if doc_id in stored.elsewhere:
            first[(entity, doc_id)] = (PushRejection.wrong_location, _ELSEWHERE)
        elif doc_id in stored.broken:
            first[(entity, doc_id)] = (PushRejection.out_of_range, _BROKEN)
    for m in cash:
        # TM-1511: a cross receipt (it covers payments) naming another location's shift is refused
        # too (`left_from` is loaded with the rest). A receipt of a closed shift's left cash that
        # names one is stored and flagged (#1496), as before.
        if m.shift_id in stored.elsewhere or (
            m.covers_payment_ids is not None
            and m.from_shift_id is not None
            and m.from_shift_id in stored.elsewhere
        ):
            first[(PushEntity.cash_movement, m.id)] = (PushRejection.wrong_location, _ELSEWHERE)
    # #1524: a correction of one of these is a manager's, though the merge reads it (security)
    ctx = replace(ctx, refused_cash=frozenset(i for e, i in first if e is PushEntity.cash_movement))

    # #655: an order merged into is refused only when written (by the database, or past the
    # document limit). Its copies were never stored, so the merge into it moved no dish: the
    # writes are undone (a savepoint) and the push is merged and written again with that order
    # refused before writing, so the merge's voids are stored as sent. Each pass refuses one
    # more order at least, so it ends. Tested without a database in
    # apps/api/tests/pos/test_push_merge_write_order.py.
    to_merge = push_prepare.for_the_merge(request, docs.refused, owned)
    sent_prepared = {
        x.id for doc in orders for x in doc.lines if x.void is not None and x.void.was_prepared
    }
    late: Refused = {}
    undone = 0
    capped: set[UUID] = set()  # #670: orders no merge moves a line into, though written
    while True:
        merged = merge_push(
            to_merge,
            StoredDocuments(
                orders=stored.orders,
                # refused below, after the merge: their lines are no merge's copies (#626)
                refused_orders=stored.elsewhere | stored.broken | {id for _, id in late} | capped,
                shifts=stored.shifts,
                cash_movements=stored.cash_movements,
                payments_received=stored.payments_received,
                reversals_received=stored.reversals_received,
                voids_received=stored.voids_received,
                events_received=stored.events_received,
                pin_sessions={**{s.id: s for s in known.pin_sessions}, **stored.pin_sessions},
                fold_sources=fold_sources,
            ),
            ctx,
        )
        refused = {**first, **late}
        logs: list[Callable[[], None]] = []
        with conn.transaction():
            held = _write(conn, device, merged, refused, logs)
            again = _targets_refused_when_written(
                merged, refused, before={**first, **late}, sent_prepared=sent_prepared
            )
            if capped:  # #670: the last pass stands, whatever else it shows
                again = {}
            if again:
                undone += 1
                if undone >= MAX_UNDONE_PASSES:  # #670: the next pass is the last
                    capped = _every_target(merged)
                late |= again
                raise psycopg.Rollback()
        if not again:
            break
        why_again = sorted(f"{id} ({why[0].value})" for (_, id), why in again.items())
        log.info(
            "pos push: device %s merged again without %s, refused when written%s",
            device.device_id,
            why_again,
            "; no merge moves a line in the last pass" if capped else "",
        )
    for note in logs:  # the pass that stands
        note()
    for (entity, doc_id), (code, _) in refused.items():
        log.warning("pos push: %s %s of device %s rejected: %s",
                    entity.value, doc_id, device.device_id, code.value)  # fmt: skip

    new_orders = [
        doc.id
        for doc in merged.orders
        if (PushEntity.order, doc.id) not in refused and doc.id not in stored.orders
    ]
    twins = push_store.flag_folio_twins(conn, device.device_id, new_orders)
    answers = [
        _answer(result, refused=refused, twins=twins, held=held) for result in merged.results
    ]
    return push_prepare.in_push_order(request, docs.refused, answers)


def _every_target(merged: PushMerge) -> set[UUID]:
    """#670: every order of the push that another order of the push is merged into. They are
    still written; the merge only treats them as not stored, so its voids stand as sent and
    no sale is refused for the cap."""
    into = {doc.merged_into_order_id for doc in merged.orders} - {None}
    return {doc.id for doc in merged.orders if doc.id in into}


def _targets_refused_when_written(
    merged: PushMerge, refused: Refused, *, before: Refused, sent_prepared: Set[UUID]
) -> Refused:
    """#655: the orders refused while writing (not in `before`) that an order of the push, not
    refused, is merged into and moved a line to: it holds a void not prepared for a line the
    push sent voided as prepared (`sent_prepared`; a held void can do that too, which only
    costs a pass)."""
    into = {
        doc.merged_into_order_id
        for doc in merged.orders
        if doc.merged_into_order_id is not None
        and (PushEntity.order, doc.id) not in refused
        and any(
            x.void is not None and not x.void.was_prepared and x.id in sent_prepared
            for x in doc.lines
        )
    }
    return {
        key: why
        for key, why in refused.items()
        if key not in before and key[0] is PushEntity.order and key[1] in into
    }


def _write(
    conn: Conn,
    device: PushDevice,
    merged: PushMerge,
    refused: Refused,
    logs: list[Callable[[], None]],
) -> set[UUID]:
    """Write what `merged` changed, but what `refused` names, and add to `refused` what is
    refused while writing (the sales facts' log lines to `logs`). Answers the orders stored
    `price_changed` because an order merged into them was not stored (#481)."""
    # #481: an order merged into another goes before it: if it is not stored, the other's
    # copies are held (`PushMerge.backed_by`).
    # Tested without a database: apps/api/tests/pos/test_push_merge_write_order.py (#533).
    backing = {source for sources in merged.backed_by.values() for source in sources}
    writes: list[tuple[PushEntity, UUID, BaseModel]] = [
        *((PushEntity.pin_session, doc.id, doc) for doc in merged.pin_sessions),
        *((PushEntity.shift, doc.id, doc) for doc in merged.shifts),
        *((PushEntity.order, doc.id, doc) for doc in merged.orders if doc.id in backing),
        *((PushEntity.order, doc.id, doc) for doc in merged.orders if doc.id not in backing),
        *((PushEntity.cash_movement, doc.id, doc) for doc in merged.cash_movements),
    ]
    stored_now: set[UUID] = set()
    held: set[UUID] = set()
    # TM-523: the documents go to the database together, one round trip for the lot
    # (`push_store.write_all`), in this order. Only an order merged from one still waiting here
    # sends those first, since whether it is held depends on whether they were stored.
    waiting: list[tuple[PushEntity, UUID, push_store.ToWrite]] = []
    waiting_ids: set[UUID] = set()

    def send() -> None:
        _write_waiting(conn, device, waiting, refused, stored_now, logs)
        waiting.clear()
        waiting_ids.clear()

    for entity, doc_id, doc in writes:
        if (entity, doc_id) in refused:
            continue
        backers = merged.backed_by.get(doc_id, frozenset())
        if not waiting_ids.isdisjoint(backers):
            send()
        if isinstance(doc, Order) and not backers <= stored_now:
            # one merged into it is refused (or, merged into each other, not stored yet)
            doc = doc.model_copy(update={"flags": _with_price_changed(doc.flags)})
            held.add(doc_id)
        if _too_big(doc):
            refused[(entity, doc_id)] = (PushRejection.out_of_range, _TOO_BIG)
            continue
        # through the module: tests swap it
        facts = sales_facts.project(doc) if isinstance(doc, Order) else None
        waiting.append((entity, doc_id, push_store.ToWrite(doc, facts)))
        waiting_ids.add(doc_id)
    send()
    return held


def _write_waiting(
    conn: Conn,
    device: PushDevice,
    waiting: list[tuple[PushEntity, UUID, push_store.ToWrite]],
    refused: Refused,
    stored_now: set[UUID],
    logs: list[Callable[[], None]],
) -> None:
    """Write `waiting` in one call, each document in a subtransaction of its own: what one
    document breaks drops it alone (`refused`). Its log line and those of the sales facts go to
    `logs`, written only for the pass that stands (#655, #670: a pass undone is no history).
    Each stored order's sales facts follow it, in a subtransaction of their own (TM-291): the
    order is stored whatever happens to them. Facts the database refuses, holds (outside the
    window or the bounds) or writes only in part leave the order a durable gap
    (`public.pos_sales_gap`), and only `sales_reproject.reproject` writes them later: a
    re-push of the same order is `unchanged` and projects nothing. A time limit, a lost
    connection or an error that is not one document's fails the whole push."""
    try:
        done = push_store.write_all(
            conn, device.device_id, device.tenant_id, [item for _, _, item in waiting]
        )
    except psycopg.errors.NoDataFound as exc:  # defensive: the push holds its device, so
        # it cannot be un-paired while the push runs (20261208160000_device_admin.sql)
        raise push_store.DeviceRevoked(str(device.device_id)) from exc
    for (entity, doc_id, item), written in zip(waiting, done, strict=True):
        if written.refused is not None:
            refused[(entity, doc_id)] = _why_not_stored(written.refused)
            # #670: like the sales facts' lines, only for the pass that stands
            logs.append(
                partial(
                    log.warning,
                    "pos push: %s %s of device %s not stored: %s %s",
                    entity.value,
                    doc_id,
                    device.device_id,
                    written.refused.sqlstate,
                    written.refused.constraint or written.refused.message,
                )
            )
            continue
        if isinstance(item.document, Order):
            stored_now.add(doc_id)
            # inventory events are the background job's: `mermia_api.depletion` (#182)
            if written.facts_refused is not None:
                why = written.facts_refused
                rule = why.constraint or why.message
                logs.append(partial(sales_reproject.log_refused, doc_id, why.sqlstate, rule))
            else:
                logs.append(partial(sales_reproject.log_gap, doc_id, written.facts_gap))


def _answer(
    result: PushResult,
    *,
    refused: Mapping[tuple[PushEntity, UUID], tuple[PushRejection, str]],
    twins: set[UUID],
    held: set[UUID],
) -> PushResult:
    """`held`: orders this push stored `price_changed` because an order merged into them was
    not stored (#481)."""
    if result.outcome is PushOutcome.rejected:
        return result
    why = refused.get((result.entity, result.id))
    if why is not None:
        return _rejected(result, *why)
    if result.entity is not PushEntity.order:
        return result
    flags = set(result.flags)
    if result.id in twins:
        flags.add(SyncFlag.duplicate_folio)
    if result.id in held:
        flags.add(SyncFlag.price_changed)
    if flags == set(result.flags):
        return result
    return result.model_copy(update={"flags": [flag for flag in SyncFlag if flag in flags]})


def _with_price_changed(flags: list[SyncFlag]) -> list[SyncFlag]:
    return [flag for flag in SyncFlag if flag in {*flags, SyncFlag.price_changed}]
