"""TM-182: the background job that takes a sale from the inventory (`app.deplete_sales`).

Every ~30 s (`mermia_api.hourly`, same env switch) one call to the SQL function, which takes the
lines sent to the kitchen and not yet depleted (the recipe of record x qty, plus the modifier
effects), gives back or wastes the ones voided since, takes each remake ("Rehacer") as waste
(TM-1605), and counts the lines with no recipe. The sale path (`pos/push_apply.py`) does nothing
for it: a push never waits on stock. Rules of the work are in
`migrations/20261213180000_sale_depletion.sql` and `20261227180000_remake_uses_stock.sql`.

One run at a time: the function holds a job-wide transaction lock (a second worker gets None).
It runs as service_role on its own connection; a bad line is skipped in SQL and its id logged here
(ids and counts only, never names or quantities). Raises ServiceRoleError when the session cannot
become service_role, and psycopg errors when the database cannot be reached.
"""

from __future__ import annotations

import datetime as dt
import logging
import threading
from typing import Any
from uuid import UUID

import psycopg

from mermia_api.confirm.backfill import failure_reason
from mermia_api.costing.nightly import ServiceRoleError, become_service_role

BATCH = 500
"""Lines a tenant gets per kind of work per run; the rest wait for the next run."""
LOCK_TIMEOUT = "5s"
"""For the row locks of a run; a tenant whose inventory lock is held is skipped (`busy_tenants`)."""

log = logging.getLogger(__name__)


def run_job(
    db_url: str,
    stop: threading.Event | None = None,
    *,
    tenant: UUID | None = None,
    since: dt.datetime | None = None,
) -> dict[str, Any] | None:
    """One run. The summary the function returns, or None when another run holds the job lock.
    `stop` is the runner's (unused: a run is one short transaction). `tenant` and `since` narrow
    the run (tests, a rerun by hand)."""
    with psycopg.connect(db_url, autocommit=False) as conn:
        try:
            become_service_role(conn)
        except psycopg.Error as error:
            raise ServiceRoleError(
                f"cannot switch to service_role: {failure_reason(error)}"
            ) from None
        with conn.transaction():
            conn.execute("select set_config('lock_timeout', %s, true)", (LOCK_TIMEOUT,))
            row = conn.execute(
                "select app.deplete_sales(%s::int, %s::uuid, %s::timestamptz)",
                (BATCH, tenant, since),
            ).fetchone()
    result: dict[str, Any] | None = None if row is None else row[0]
    if result is None:
        log.warning("another sale depletion holds the job lock; skipping this run")
        return None
    failed, no_recipe = result["failed_ids"], result["no_recipe"]
    if failed:
        log.warning("sale depletion: %d lines skipped, ids %s", len(failed), failed)
    if result["parked"]:
        # parked lines leave the batch for an hour; the reason is in sale_depletion_failure
        log.warning(
            "sale depletion: %d lines parked after failing (see sale_depletion_failure)",
            result["parked"],
        )
    if result["busy_tenants"]:
        log.info("sale depletion: %d tenants busy, left for the next run", result["busy_tenants"])
    busy = any(result[k] for k in ("sold", "returned", "wasted", "remade"))
    if busy or no_recipe:
        # lines with no recipe are counted every run (they may get one): INFO only with news
        log.log(
            logging.INFO if busy else logging.DEBUG,
            "sale depletion: %d lines depleted, %d given back, %d wasted, %d remade,"
            " %d with no recipe%s",
            result["sold"], result["returned"], result["wasted"], result["remade"], no_recipe,
            f" (first ids {result['no_recipe_ids']})" if no_recipe else "",
        )  # fmt: skip
    return result
