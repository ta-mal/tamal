"""Apply an approved pending change (MR-32; C5 `apply_pending_change`, MR-10 spec 7.5.7).

The seam the confirmation service (MR-37) calls when a person taps Confirmar. It runs on a
service-role connection: `app.apply_pending_change` is executable by service_role only and does
every check in the database (membership, authorization, status, expiry, version), the write, the
dish-cost recompute and the audit rows, in one transaction. `args.user_id` is the approver's
`app_user.id`, resolved by the caller from the channel identity.

Business outcomes come back as an `ApplyResult` (never raised). With no transaction open on
`conn` the call owns the transaction: it commits on its own and, since a price or recipe write
locks the sync counter of every location of the tenant at commit (TM-161), retries the whole
transaction on a deadlock (40P01), a few times with jitter. A retry is safe: the aborted attempt
rolled back every write, and the database re-checks the change's status each time, so one that
is no longer pending comes back `already_applied` and writes nothing. Inside a caller's
transaction the call is a savepoint, never retried (the deadlock only shows at the caller's
commit, and a retry would not undo what the caller already did): the caller retries there.
"""

from __future__ import annotations

import random
import time
from typing import Any

import psycopg
from psycopg import pq

from mermia_contracts.pending import ApplyPendingChangeArgs, ApplyResult

APPLY_MAX_ATTEMPTS = 4
RETRY_BASE_SECONDS = 0.05  # the pause before attempt n+1 is random up to this times 2**n


def _sleep(seconds: float) -> None:  # a seam for tests
    time.sleep(seconds)


def apply_pending_change(
    conn: psycopg.Connection[Any], args: ApplyPendingChangeArgs
) -> ApplyResult:
    owns_transaction = conn.info.transaction_status == pq.TransactionStatus.IDLE
    attempts = APPLY_MAX_ATTEMPTS if owns_transaction else 1
    for attempt in range(1, attempts + 1):
        try:
            return _apply_once(conn, args)
        except psycopg.errors.DeadlockDetected:
            if attempt == attempts:
                raise
            if conn.info.transaction_status != pq.TransactionStatus.IDLE:
                conn.rollback()  # the server aborted it; make sure nothing is left open
            _sleep(random.uniform(0, RETRY_BASE_SECONDS * 2**attempt))
    raise AssertionError("unreachable")  # pragma: no cover


def _apply_once(conn: psycopg.Connection[Any], args: ApplyPendingChangeArgs) -> ApplyResult:
    with conn.transaction():
        row = conn.execute(
            "select app.apply_pending_change(%s, %s)", (args.id, args.user_id)
        ).fetchone()
    if row is None:  # a function call always returns one row
        raise RuntimeError("app.apply_pending_change returned no row")
    return ApplyResult.model_validate(row[0])
