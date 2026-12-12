"""#593: the hourly job that deletes old PIN session token rows (`public.pos_session_token`).

`POST /v1/pos/sessions` deletes a tablet's long-expired rows each time it gives that tablet a
token, so a tablet that stops asking (put away, broken, never un-paired) kept its rows. This job
deletes every row that expired `FORGET_AFTER` ago, whatever its tablet. By then its PIN session is
over (`SESSION_MAX`), so a deleted row never turns an old session into one that may get a first
token again (`pos_sessions`, "had a token").

One short statement as service_role on its own connection (`mermia_api.hourly`), at most `BATCH`
rows a run so a backlog never holds a long lock; the next hour deletes the rest. Two workers
running it at once do no harm: each deletes what the other has not. Logs a count only.
"""

from __future__ import annotations

import datetime as dt
import logging
import threading

import psycopg

from mermia_api.confirm.backfill import failure_reason
from mermia_api.costing.nightly import ServiceRoleError, become_service_role
from tamal_pos_core.context import DEFAULT_PIN_SESSION_MAX

SESSION_MAX = DEFAULT_PIN_SESSION_MAX
"""A PIN session gets tokens until `started_at` plus this (12 hours)."""
FORGET_AFTER = SESSION_MAX + dt.timedelta(hours=1)
"""A token row is deleted once it expired this long ago: its session is over by then."""
BATCH = 50_000
STATEMENT_TIMEOUT = "30s"

log = logging.getLogger(__name__)


def run_job(db_url: str, stop: threading.Event | None = None) -> int:
    """One run: the number of rows deleted. `stop` is the runner's (unused: one statement)."""
    with psycopg.connect(db_url, autocommit=False) as conn:
        try:
            become_service_role(conn)
        except psycopg.Error as error:
            raise ServiceRoleError(
                f"cannot switch to service_role: {failure_reason(error)}"
            ) from None
        with conn.transaction():
            conn.execute(f"set local statement_timeout = '{STATEMENT_TIMEOUT}'")
            deleted = conn.execute(
                """delete from public.pos_session_token
                   where id in (select id from public.pos_session_token
                                where expires_at < now() - %s
                                order by expires_at limit %s)""",
                (FORGET_AFTER, BATCH),
            ).rowcount
    if deleted:
        log.info("pin token cleanup: %d old token rows deleted", deleted)
    return deleted
