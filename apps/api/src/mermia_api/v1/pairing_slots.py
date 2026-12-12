"""#594: the pairing routes (`POST /v1/devices/pairing-codes/lookup`, `POST /v1/devices/pair`)
share a few of the POS connections, whatever the caller's address.

They take no login and no token, and their wait for wrong codes (`pairing_wait`, #272) is
checked inside the database, so every request, a refused one too, holds a POS connection for
its transaction. A flood from many addresses (a botnet, one IPv6 /48 going through its /64s)
stays under each address's wait and could take every one of the `TAMAL_POS_DB_CONNECTIONS`;
paired tablets would then get `503`.

- **A share of their own.** A pairing request needs one of `pairing_connections` of the cap
  (`PAIRING_SHARE_PCT`: 2 of 10), taken after its body and the server secret are checked and
  before the connection opens, held until its transaction ends. When all are in use it gets
  `503` with `Retry-After` at once (`unavailable`, as when every connection is in use): no
  connection, no `device_pairing_failure` row. The app retries; a real pairing is a few
  requests a day per restaurant.
- **Apart from unknown tokens.** Tokens this process does not know have their own share
  (`pos_strangers.stranger_connections`, 3 of 10, #583), so neither flood holds back the other's
  real callers, and together they leave the rest (5 of 10) to tablets it knows. With fewer
  than 3 connections that cannot hold: each share keeps at least one, so pairing always works.
- **Signed-in people are not in the cap.** A manager's or owner's session (`session.py`,
  creating a pairing QR included) opens its own connection, outside the POS cap; bounding the
  pairing routes inside the cap is what keeps the database's connections for them.
- **One request at a time per address** (#598). The share alone lets one address sending back
  to back hold all of it. So before the share, an address (as `pos_strangers.address_key`
  counts it: IPv6 per /64) with a pairing request still running gets `429 rate_limited` with
  `Retry-After` at once; the rest of the share stays for other addresses. A restaurant pairing
  two tablets at the same moment behind one router (or a carrier's shared address): the second
  retries after `Retry-After`. Not covered: as many addresses as the share has connections (two
  IPv4 addresses, two /64s of one /48) still hold it all (#603).
- **The re-count after a first pairing is inside the share** (#599, `recount_after_pairing`).
  It takes one of the pairing connections once the pairing has answered, or none when all are
  in use: then the hourly job re-counts within the hour.
- **In this process.** As `pos_strangers`: one Render instance runs the API with one worker.
"""

import logging
import math
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager
from uuid import UUID

from mermia_api.pos import sales_approvals
from tamal_contracts.common import ErrorCode

from . import pos_config, pos_device
from .errors import ApiError, unavailable
from .pos_strangers import stranger_connections
from .session import db_url

log = logging.getLogger(__name__)

PER_ADDRESS = 1
"""Pairing requests one address may have running at once (#598)."""

PAIRING_SHARE_PCT = 20
"""The share of the POS connections, in percent, that the pairing routes may hold at once."""


def pairing_connections(connections: int) -> int:
    """How many of `connections` the pairing routes may hold at once: 2 of 10. At least one (a
    tablet must be able to pair), and with the unknown tokens' share never every connection when
    the cap leaves room for one more."""
    room = connections - stranger_connections(connections) - 1
    return max(1, min(room, connections * PAIRING_SHARE_PCT // 100))


_slots: threading.BoundedSemaphore | None = None
_slots_lock = threading.Lock()


def pairing_slots() -> threading.BoundedSemaphore:
    """The share, made once under a lock: requests arriving together at start get the same."""
    global _slots
    with _slots_lock:
        if _slots is None:
            _slots = threading.BoundedSemaphore(pairing_connections(pos_config.max_connections()))
        return _slots


_FULL_LOG_S = 60.0
_full_logged = -math.inf
_busy_logged = -math.inf

_running: dict[str, int] = {}
"""Address key -> its pairing requests running now: at most one entry per running request."""
_running_lock = threading.Lock()


def reset() -> None:
    """Size the share again, forget the running requests and the last log lines (tests)."""
    global _slots, _full_logged, _busy_logged
    with _slots_lock:
        _slots = None
    with _running_lock:
        _running.clear()
    _full_logged = _busy_logged = -math.inf


def addresses_in_flight() -> int:
    with _running_lock:
        return len(_running)


def _one_at_a_time() -> ApiError:
    return ApiError(
        429,
        ErrorCode.rate_limited,
        "a pairing request from this network is still running: retry after Retry-After seconds",
        "Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento.",
        headers={"Retry-After": str(pos_device.RETRY_AFTER)},
    )


@contextmanager
def address_slot(address: str) -> Iterator[None]:
    """The address's turn (`PER_ADDRESS` running at once), or `429` with `Retry-After` at once
    while its other request runs, logged at most once a minute (never an address). Kept only
    while the request runs: memory is bounded by the requests running."""
    global _busy_logged
    # TODO: #603 two addresses still hold the whole share: count IPv6 per /48 here, or mirror
    # the address's wrong-code wait in memory.
    with _running_lock:
        running = _running.get(address, 0)
        if running < PER_ADDRESS:
            _running[address] = running + 1
    if running >= PER_ADDRESS:
        at = time.monotonic()
        if at - _busy_logged >= _FULL_LOG_S:
            _busy_logged = at
            log.warning("pairing.address_busy: pairing requests answered 429")
        raise _one_at_a_time()
    try:
        yield
    finally:
        with _running_lock:
            left = _running.get(address, 1) - 1  # 1: a `reset` (tests) cleared it meanwhile
            if left:
                _running[address] = left
            else:
                del _running[address]


@contextmanager
def pairing_slot() -> Iterator[None]:
    """One of the connections kept for pairing, or `503` with `Retry-After` at once when all are
    in use, logged at most once a minute (never an address)."""
    global _full_logged
    slots = pairing_slots()
    if not slots.acquire(blocking=False):
        at = time.monotonic()
        if at - _full_logged >= _FULL_LOG_S:
            _full_logged = at
            log.warning("pairing.slots_full: pairing requests answered 503")
        raise unavailable(pos_device.RETRY_AFTER)
    try:
        yield
    finally:
        slots.release()


def pairing_connection(address: str) -> Iterator[pos_device.Conn]:
    """The POS connection for one pairing request from `address` (an address key): the
    address's turn, then the pairing share, are taken first, so a request refused by either
    opens nothing."""
    with address_slot(address), pairing_slot():
        yield from pos_device.pos_connection()


def recount_after_pairing(tenant_id: UUID, location_id: UUID) -> None:
    """#599: `sales_approvals.finish_cutover_after` for a location's first pairing, run once the
    pairing has answered, on one of the POS connections inside the pairing share, so tablets the
    process knows keep theirs. None free (the share or the cap): it opens nothing, and the
    hourly job re-counts the days within the hour (the date already stands)."""
    share, cap = pairing_slots(), pos_device.connection_slots()
    if not share.acquire(blocking=False):
        _left_to_the_hourly_job(tenant_id, location_id)
        return
    try:
        if not cap.acquire(blocking=False):
            _left_to_the_hourly_job(tenant_id, location_id)
            return
        try:
            sales_approvals.finish_cutover_after(db_url(), tenant_id, location_id)
        finally:
            cap.release()
    finally:
        share.release()


def _left_to_the_hourly_job(tenant_id: UUID, location_id: UUID) -> None:
    log.warning(
        "pairing.recount_left_to_the_hourly_job: no POS connection free in the pairing share; "
        "tenant %s, location %s",
        tenant_id,
        location_id,
    )
