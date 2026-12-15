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
- **One request at a time per network** (#598, #603). The share alone lets one address sending
  back to back hold all of it. So before the share, a network (`network_key`: an IPv4 address,
  an IPv6 /48, so one site's /64s count as one) with a pairing request still running gets `429
  rate_limited` with `Retry-After` at once; the rest of the share stays for other networks. A
  restaurant pairing two tablets at the same moment behind one router (or a carrier's shared
  address or /48): the second retries after `Retry-After`.
- **A budget per network** (#603). Two networks sending back to back would still hold both
  connections. So a network may start `PER_MINUTE` pairing requests that took a connection in
  any `WINDOW_S` seconds; past it, `429` with `Retry-After` (when its oldest leaves the window)
  before the share. Two addresses then hold the share for 40 requests a minute; holding it all
  the time takes about 6 / (the seconds one request holds its connection, a new connection
  each) networks: some 20 to 60 at 0.1 to 0.3 s (an IPv6 /48 may start 40 a minute since #958,
  see below: 10 to 30 /48s). A request turned away (by this, or by the full
  share) or that got no connection (the POS cap full, the database down) is not counted.
  Someone sharing a carrier's /48 or IPv4 address can spend its budget (a known risk, in the
  decision log). `PER_MINUTE` is ten tablets' lookup and pair a minute behind
  one address; the wrong-code wait (`pairing_wait`, #272) still applies in the database. Not
  mirrored here: it counts only wrong codes; this budget counts every request.
- **Per /64 inside a ceiling per /48** (#958, the shape of #949). An IPv6 caller has its own
  `PER_MINUTE` (its /64, `pos_strangers.address_key`) and the /48 a ceiling of
  `PER_MINUTE_SITE` over all its /64s; a request is turned away when either is spent, and
  counts toward both. A neighbour in the restaurant's /48 then needs `PER_MINUTE_SITE` (40)
  requests a minute through at least two /64s, not 20 from one, to hold the /48 back. Still
  one request at a time per /48, so rotating through /64s never takes more than one pairing
  connection. The ceiling is twice a caller's, not more, because it also sets how long a
  /48 may keep its one connection busy: 40 requests at 0.1 to 0.3 s is 7 to 20 % of the time,
  so filling the share takes about 10 to 30 /48s (20 to 60 with 20 a minute). A neighbour using
  all 40 a minute, steadily, keeps the /48's ceiling spent for as long as it lasts: no tablet
  of that /48 pairs meanwhile (one on another network still does). Below the ceiling its
  requests keep the one-at-a-time turn busy 7 to 20 % of the time, so now and then a
  restaurant's request gets `429` and retries (a known risk, in the decision log).
- **The re-count after a first pairing is inside the share** (#599, `recount_after_pairing`).
  It takes one of the pairing connections once the pairing has answered, or none when all are
  in use: then the hourly job re-counts within the hour.
- **In this process.** As `pos_strangers`: one Render instance runs the API with one worker.
"""

import ipaddress
import logging
import math
import threading
import time
from collections import deque
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from uuid import UUID

from mermia_api.pos import sales_approvals
from tamal_contracts.common import ErrorCode

from . import pos_config, pos_device
from .errors import ApiError, unavailable
from .pos_strangers import address_key, stranger_connections
from .session import db_url

log = logging.getLogger(__name__)

PER_ADDRESS = 1
"""Pairing requests one network may have running at once (#598, #603)."""

PER_MINUTE = 20
"""Pairing requests one caller (an IPv4 address, an IPv6 /64) may start in any `WINDOW_S`
seconds (#603, #958)."""
PER_MINUTE_SITE = 40
"""Pairing requests all the /64s of one IPv6 /48 together may start in any `WINDOW_S` seconds
(#958)."""
WINDOW_S = 60

now: Callable[[], float] = time.monotonic
"""The budget's clock (a test moves it)."""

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


def network_key(host: str) -> str:
    """What the pairing limits in this process count one caller under (#603): an IPv4 address
    (an IPv4-mapped IPv6 one too), an IPv6 /48 (one site's: a subscriber's /64s are in it), or
    the text as it came when it is no address. The wrong-code wait in the database keeps the same
    key (#843: it was `address_key`'s /64 until then)."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is None:
        return str(ipaddress.IPv6Network((int(ip) >> 80 << 80, 48)))
    return address_key(host)


_FULL_LOG_S = 60.0
_full_logged = -math.inf
_busy_logged = -math.inf
_over_logged = -math.inf

_running: dict[str, int] = {}
"""Network -> its pairing requests running now: at most one entry per running request."""
_started: dict[str, deque[float]] = {}
"""Key (an IPv4 address, an IPv6 /64 or its /48) -> when its requests that got a connection
started, those in the last `WINDOW_S` seconds (at most `PER_MINUTE`, a /48 `PER_MINUTE_SITE`):
a key is forgotten at the first sweep (at the next
counted request, at most once a window) after its last one leaves the window, and each one held
a pairing connection, so the share bounds how many there are."""
_next_sweep = -math.inf
_running_lock = threading.Lock()


def reset() -> None:
    """Size the share again, forget the running requests, the budgets and the last log lines
    (tests)."""
    global _slots, _full_logged, _busy_logged, _over_logged, _next_sweep
    with _slots_lock:
        _slots = None
    with _running_lock:
        _running.clear()
        _started.clear()
        _next_sweep = -math.inf
    _full_logged = _busy_logged = _over_logged = -math.inf


def addresses_in_flight() -> int:
    with _running_lock:
        return len(_running)


def networks_tracked() -> int:
    with _running_lock:
        return len(_started)


def _turned_away(why: str, retry_after: int) -> ApiError:
    return ApiError(
        429,
        ErrorCode.rate_limited,
        f"{why}: retry after Retry-After seconds",
        "Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento.",
        headers={"Retry-After": str(retry_after)},
    )


def _budgets(network: str, caller: str) -> list[tuple[str, int]]:
    """The counts one request is held to: (key, most in a window). An IPv6 caller has its /64
    and its /48; an IPv4 address (caller == network) has just its own."""
    if caller == network:
        return [(network, PER_MINUTE)]
    return [(caller, PER_MINUTE), (network, PER_MINUTE_SITE)]


def _wait(key: str, at: float, most: int) -> int:
    """0 if `key` may start one more (`most` in a window), else whole seconds until its oldest
    leaves the window. Under `_running_lock`."""
    times = _started.get(key)
    if times is None:
        return 0
    while times and times[0] <= at - WINDOW_S:
        times.popleft()
    if len(times) < most:
        return 0
    return max(1, math.ceil(times[0] + WINDOW_S - at))


def _sweep(at: float) -> None:
    """Forget networks with nothing left in their window, at most once a window. Under
    `_running_lock`."""
    global _next_sweep
    if at < _next_sweep:
        return
    _next_sweep = at + WINDOW_S
    for network in list(_started):
        _wait(network, at, PER_MINUTE_SITE)  # drops what left the window
        if not _started[network]:
            del _started[network]


def _started_one(network: str, caller: str) -> None:
    """Counts a request that took a pairing connection toward its caller's and its network's
    budgets. The network's turn is held, so no other request of it was checked in between."""
    at = now()
    with _running_lock:
        _sweep(at)
        for key, _ in _budgets(network, caller):
            _started.setdefault(key, deque()).append(at)


def _log_once(last: float, line: str) -> float:
    at = time.monotonic()
    if at - last < _FULL_LOG_S:
        return last
    log.warning(line)
    return at


@contextmanager
def address_slot(network: str, caller: str | None = None) -> Iterator[None]:
    """The network's turn (`PER_ADDRESS` running at once, within its caller's and its own
    budget), or `429` with `Retry-After` at once while its other request runs or when a budget
    is spent, logged at most once a minute (never an address). The turn is kept only while the
    request runs."""
    global _busy_logged, _over_logged
    with _running_lock:
        running = _running.get(network, 0)
        at = now()
        wait = max(_wait(key, at, most) for key, most in _budgets(network, caller or network))
        if running < PER_ADDRESS and not wait:
            _running[network] = running + 1
    if wait:
        _over_logged = _log_once(_over_logged, "pairing.network_over_budget: answered 429")
        raise _turned_away("too many pairing requests from this network", wait)
    if running >= PER_ADDRESS:
        _busy_logged = _log_once(
            _busy_logged, "pairing.address_busy: pairing requests answered 429"
        )
        raise _turned_away(
            "a pairing request from this network is still running", pos_device.RETRY_AFTER
        )
    try:
        yield
    finally:
        with _running_lock:
            left = _running.get(network, 1) - 1  # 1: a `reset` (tests) cleared it meanwhile
            if left:
                _running[network] = left
            else:
                _running.pop(network, None)


@contextmanager
def pairing_slot() -> Iterator[None]:
    """One of the connections kept for pairing, or `503` with `Retry-After` at once when all are
    in use, logged at most once a minute (never an address)."""
    global _full_logged
    slots = pairing_slots()
    if not slots.acquire(blocking=False):
        _full_logged = _log_once(_full_logged, "pairing.slots_full: pairing requests answered 503")
        raise unavailable(pos_device.RETRY_AFTER)
    try:
        yield
    finally:
        slots.release()


def pairing_connection(host: str) -> Iterator[pos_device.Conn]:
    """The POS connection for one pairing request from `host` (`caller_address`): its
    network's turn and budget, then the pairing share, are taken first, so a request refused by
    either opens nothing and is not counted. Counted once the connection is open: a request
    the full POS cap or an unreachable database answers `503` spends no budget."""
    network, caller = network_key(host), address_key(host)
    connection = contextmanager(pos_device.pos_connection)
    with address_slot(network, caller), pairing_slot(), connection() as conn:
        _started_one(network, caller)
        yield conn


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
