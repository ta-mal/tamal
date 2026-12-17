"""#335: device tokens the server does not know, limited by the caller's address on `/v1/pos/*`
(docs/tamal/03-api-contract.md section 2: any operation may answer `429 rate_limited` with
`Retry-After`; the client waits that long and sends the same request again).

A well-formed token the server does not know costs a connection slot and a lookup before it is
`401`; a flood of them takes the slots (`TAMAL_POS_DB_CONNECTIONS`) and real tablets get `503`.
`pos_limits` cannot help: it counts per token, and a flood brings a new token every time.

- **Counted by address.** Each such `401` (`unauthenticated`, and `device_revoked`: a stolen
  tablet's token once un-paired) counts against the caller's address (`caller_address`: what
  Render's and Cloudflare's hops say, never what the caller wrote, #508, #583). IPv6 counts
  per /64, what one subscriber usually holds.
- **Past the limit, before a slot.** An address with `MOST` such tokens in any `WINDOW_S`
  seconds gets `429` with `Retry-After` for a token this process does not know, before a
  connection is taken (and, for a push, before its body is read). `Retry-After` is when the
  oldest counted one leaves the window. A refused request is not counted, so a tablet with a
  stale token gets its `401` (and goes back to pairing) within a minute.
- **A paired tablet is never held back but for one short wait.** The check is skipped for a
  token this process minted (a stored pairing, `pos_device.paired`) or has seen find a paired
  device. A token it knows nothing of (paired before a restart) is checked against every paired
  token hash in the database before it is refused: they are loaded when such a token comes
  from an address over the limit, at most once every `RELOAD_S` seconds. Only while that load
  runs or after it failed (no free connection, the database down: its own lookup would fail
  too) is such a tablet refused, with a `Retry-After` of at most `RELOAD_S`. No request waits
  for a load: under a flood that would hold the thread pool.
- **Many addresses: a share of the connections** (#583). A botnet, or one IPv6 /48 going
  through its /64s, gets `MOST` lookups a minute per address. So a token this process does not
  know also needs one of the few connections kept for such tokens (`stranger_connections`,
  `STRANGER_SHARE_PCT` of the cap), whatever the address, held until its lookup ends
  (`pos_device.stranger_slot`); the rest stay for tablets it knows. When they are all in use,
  such a token is checked against every paired token hash first (the same load, at most once
  every `RELOAD_S`), so a tablet paired before a restart gets through; anything else gets `503`
  with `Retry-After`, as when every connection is in use. On top of that an IPv6 /48 has a total
  of `MOST_SITE` lookups a minute over all its /64s (#583), so a neighbour rotating through them
  gets 40 a minute, not 20 each; its /64s are refused with `429` like any over the limit. A
  tablet the server knows is never held back by it. The pairing routes, which
  take no token, have a share of their own (`pairing_slots`, #594).
- **In this process.** As `pos_limits`: one Render instance runs the API with one worker
  (`scripts/tests/test_deploy_config.py` keeps `--workers 1`). With more, each keeps its own
  windows and its own set of known tokens, and a token paired on another is found by the load;
  one paired there just after a load here succeeded waits out the address's window (up to
  `WINDOW_S`). Render's old and new instances overlap for a moment during a deploy.

Memory: an address is kept while it has a counted request in its window (each one cost a real
lookup, under the connection cap); the known set holds at most every hash the database had
since the start; minted tokens are capped at `MINTED_KEPT`, the newest kept, one per device
(a repeat of one pairing replaces its device's earlier token, #599).
"""

import ipaddress
import logging
import math
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field
from functools import cache

from tamal_contracts.common import ErrorCode

from . import pos_config
from .errors import ApiError

log = logging.getLogger(__name__)

MOST = 20
"""Unknown tokens one address may have looked up in any `WINDOW_S` seconds. A whole restaurant
of tablets with stale tokens (a database reset) sends a few each before they go back to pairing;
a flood gets 20 lookups a minute per address."""
MOST_SITE = 40
"""Unknown tokens all the /64s of one IPv6 /48 together may have looked up in any `WINDOW_S`
seconds (#583): twice one /64's, so a neighbour needs two /64s to hold the /48 back, and rotating
through its 65,536 /64s gets 40 lookups a minute, not 20 each. IPv4 has no such total."""
WINDOW_S = 60
RELOAD_S = 2
"""At most one load of every token hash per this many seconds, however long a flood lasts."""
MINTED_KEPT = 10_000
"""Tokens minted by pairing, kept until a load has them: far more than pair in `RELOAD_S`."""
STRANGER_SHARE_PCT = 30
"""The share of the POS connections, in percent, that tokens this process does not know may
hold at once."""


def stranger_connections(connections: int) -> int:
    """How many of `connections` tokens this process does not know may hold at once: 3 of 10.
    At least one (a tablet paired before a restart must get its lookup), and one fewer than
    all when there are two or more, so they never take every connection."""
    if connections < 2:
        return connections
    return max(1, min(connections - 1, connections * STRANGER_SHARE_PCT // 100))


now: Callable[[], float] = time.monotonic
"""The limiter's clock (a test moves it)."""


def rate_limited(retry_after: int) -> ApiError:
    """`429`: nothing was read or stored; send the same request again after `retry_after`."""
    return ApiError(
        429,
        ErrorCode.rate_limited,
        f"Too many requests with unknown device tokens from this network. "
        f"Retry in {retry_after} seconds.",
        "Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento.",
        headers={"Retry-After": str(retry_after)},
    )


def address_key(host: str) -> str:
    """What one caller is counted under: an IPv4 address (an IPv4-mapped IPv6 one too), an IPv6
    /64, or the text as it came when it is no address."""
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return host
    if isinstance(ip, ipaddress.IPv6Address):
        if ip.ipv4_mapped is not None:
            return str(ip.ipv4_mapped)
        return str(ipaddress.IPv6Network((int(ip) >> 64 << 64, 64)))
    return str(ip)


def _site_key(host: str) -> str | None:
    """The IPv6 /48 of `host`, or `None` for an IPv4 address (an IPv4-mapped one too) and for
    text that is no address."""
    try:
        ip = ipaddress.ip_address(host.partition("%")[0])
    except ValueError:
        return None
    if not isinstance(ip, ipaddress.IPv6Address) or ip.ipv4_mapped is not None:
        return None
    return str(ipaddress.IPv6Network((int(ip) >> 80 << 80, 48)))


@dataclass(frozen=True, slots=True)
class Refusal:
    seconds: int
    first: bool
    """The first refusal since the address went over: logged once, not per request."""
    limit: str = "address"
    """Which limit refused: `"64"` (the caller's IPv6 /64), `"address"` (an IPv4 caller's own) or
    `"48"` (its /48's total, #1055)."""
    site: str | None = field(default=None, repr=False)
    """The caller's IPv6 /48 (`None` for IPv4), for the log (hash it first)."""


@dataclass
class _Address:
    times: deque[float] = field(default_factory=deque)
    warned: bool = False


class Strangers:
    """Thread-safe: the routes run in FastAPI's thread pool."""

    def __init__(self, *, keep_loaded: bool = True) -> None:
        self._keep_loaded = keep_loaded
        """False: a load replaces what the last one found (tokens that expire, #590)."""
        self._addresses: dict[str, _Address] = {}
        self._sites: dict[str, _Address] = {}
        """IPv6 /48 -> its lookups in the window, all its /64s together (#583)."""
        self._known: set[str] = set()
        self._minted: OrderedDict[str, str | None] = OrderedDict()
        """Minted token hash -> the device it was minted for, oldest first."""
        self._newest: dict[str, str] = {}
        """Device -> its newest minted token hash (#599), for the devices in `_minted`."""
        self._lock = threading.Lock()
        self._next_load = -math.inf
        self._loading = False
        self._last_load_ok = False
        self._next_sweep = 0.0

    def _wait(self, entry: _Address, at: float, most: int = MOST) -> int:
        """0 if the address is under the limit, else seconds until its oldest leaves."""
        times = entry.times
        while times and times[0] <= at - WINDOW_S:
            times.popleft()
        if len(times) < most:
            return 0
        return max(1, math.ceil(times[0] + WINDOW_S - at))

    def _knows(self, token_hash: str) -> bool:
        return token_hash in self._known or token_hash in self._minted

    def mint(self, token_hash: str, device: str | None = None) -> None:
        """A token whose pairing was stored. With its `device`, it replaces that device's
        earlier one: a repeat of one pairing (same code, `device_id` and retry secret) stores a
        new token in place of the old (#599), so repeats never push other tablets out. Two
        repeats at once may land here in the other order than in the database: the device's
        live token is then not kept, and it goes through the unknown-token path (a lookup),
        which still finds it. Only the device itself can repeat (it holds the retry secret)."""
        with self._lock:
            if device is not None:
                earlier = self._newest.get(device)
                if earlier is not None:
                    self._minted.pop(earlier, None)
                    self._known.discard(earlier)
                self._newest[device] = token_hash
            self._minted[token_hash] = device
            while len(self._minted) > MINTED_KEPT:
                self._forget_minted(*self._minted.popitem(last=False))

    def _forget_minted(self, token_hash: str, device: str | None) -> None:
        """Under the lock, once `token_hash` has left `_minted`."""
        if device is not None and self._newest.get(device) == token_hash:
            del self._newest[device]

    def known(self, token_hash: str) -> None:
        with self._lock:
            self._known.add(token_hash)

    def count(self, host: str, token_hash: str | None = None) -> None:
        """A lookup found no paired device for a token from `host` (unknown or un-paired)."""
        at = now()
        with self._lock:
            if token_hash is not None:
                self._known.discard(token_hash)
                if token_hash in self._minted:
                    self._forget_minted(token_hash, self._minted.pop(token_hash))
            self._sweep(at)
            entry = self._addresses.setdefault(address_key(host), _Address())
            site_key = _site_key(host)
            site = self._sites.setdefault(site_key, _Address()) if site_key else None
            # lookups that raced past either limit are not kept
            if not self._wait(entry, at) and not (site and self._wait(site, at, MOST_SITE)):
                entry.times.append(at)
                entry.warned = False
                if site:
                    site.times.append(at)
                    site.warned = False

    def check(
        self, host: str, token_hash: str, load: Callable[[], Iterable[str] | None]
    ) -> Refusal | None:
        """Before the connection: `None` to go on, or how long this token must wait."""
        at = now()
        with self._lock:
            if self._knows(token_hash):
                return None
            # the /64's own limit, and its /48's total (#583): the one that waits longer binds
            entry = self._addresses.get(address_key(host))
            site_key = _site_key(host)
            site = self._sites.get(site_key) if site_key else None
            seconds = self._wait(entry, at) if entry else 0
            site_seconds = self._wait(site, at, MOST_SITE) if site else 0
            limit = "64" if site_key else "address"
            if site and site_seconds > seconds:
                entry, seconds, limit = site, site_seconds, "48"
            if entry is None or not seconds:
                return None
            load_now = self._load_due(at)
        if load_now:
            self._load(load)
        with self._lock:
            if self._knows(token_hash):
                return None
            first = not entry.warned
            entry.warned = True
            if self._loading or not self._last_load_ok:
                # the load that could find it runs now or failed: come back for the next one
                seconds = min(seconds, math.ceil(self._next_load - at))
        return Refusal(max(1, seconds), first, limit, site_key)

    def knows(self, token_hash: str) -> bool:
        with self._lock:
            return self._knows(token_hash)

    def recognise(self, token_hash: str, load: Callable[[], Iterable[str] | None]) -> bool:
        """Whether this process knows the token, after a load of every hash if one is due (at
        most one every `RELOAD_S`, as for `check`); nobody waits for a load another one runs."""
        with self._lock:
            if self._knows(token_hash):
                return True
            load_now = self._load_due(now())
        if load_now:
            self._load(load)
        return self.knows(token_hash)

    def _load_due(self, at: float) -> bool:
        """Under the lock: whether this caller runs the next load (and so marks it as running)."""
        if self._loading or at < self._next_load:
            return False
        self._loading = True
        self._next_load = at + RELOAD_S
        return True

    def _load(self, load: Callable[[], Iterable[str] | None]) -> None:
        hashes: Iterable[str] | None = None
        try:
            hashes = load()
        finally:
            with self._lock:
                self._loading = False
                self._last_load_ok = hashes is not None
                if hashes is not None and self._keep_loaded:
                    self._known.update(hashes)
                elif hashes is not None:
                    self._known = set(hashes)

    def _sweep(self, at: float) -> None:
        """Forget addresses with nothing left in their window, at most once a window."""
        if at < self._next_sweep:
            return
        self._next_sweep = at + WINDOW_S
        for table in (self._addresses, self._sites):
            for key, entry in list(table.items()):
                self._wait(entry, at, MOST_SITE)  # only drops what left the window
                if not entry.times:
                    del table[key]

    def tracked(self) -> int:
        with self._lock:
            return len(self._addresses)

    def minted(self) -> int:
        with self._lock:
            return len(self._minted)


_strangers = Strangers()
pin_strangers = Strangers(keep_loaded=False)
"""#590: PIN session tokens that failed where `userAuth` is asked, by address, with the same
numbers (`pin_tokens`). An instance of their own: a device token's count never holds back a PIN
token, nor the other way round. Its load is the tokens that have not expired, and replaces the
last one's. Read it as `pos_strangers.pin_strangers` (`reset` replaces it)."""


def reset() -> None:
    """Forget every address and token, and size the kept connections again (tests)."""
    global _strangers, pin_strangers, _full_logged
    _strangers = Strangers()
    pin_strangers = Strangers(keep_loaded=False)
    stranger_slots.cache_clear()
    _full_logged = -math.inf


def mint(token_hash: str, device: str | None = None) -> None:
    _strangers.mint(token_hash, device)


def known(token_hash: str) -> None:
    _strangers.known(token_hash)


def count(host: str, token_hash: str | None = None) -> None:
    _strangers.count(host, token_hash)


def check(host: str, token_hash: str, load: Callable[[], Iterable[str] | None]) -> Refusal | None:
    return _strangers.check(host, token_hash, load)


def knows(token_hash: str) -> bool:
    return _strangers.knows(token_hash)


def recognise(token_hash: str, load: Callable[[], Iterable[str] | None]) -> bool:
    return _strangers.recognise(token_hash, load)


@cache
def stranger_slots() -> threading.BoundedSemaphore:
    return threading.BoundedSemaphore(stranger_connections(pos_config.max_connections()))


_FULL_LOG_S = 60.0
_full_logged = -math.inf


def _nothing() -> None:
    return None


def take_slot(
    token_hash: str, load: Callable[[], Iterable[str] | None]
) -> Callable[[], None] | None:
    """One of the connections kept for tokens this process does not know, before a connection
    is opened: its release (safe to call twice), or a no-op for a token it knows. All in use:
    every paired token hash is loaded first if a load is due, and a token found there goes on
    without one; `None` for any other (the caller answers `503`)."""
    global _full_logged
    if knows(token_hash):
        return _nothing
    slots = stranger_slots()
    if not slots.acquire(blocking=False):
        if recognise(token_hash, load):
            return _nothing
        at = time.monotonic()
        if at - _full_logged >= _FULL_LOG_S:  # once a minute, not once a request
            _full_logged = at
            log.warning("pos.token_unknown_slots_full: unknown device tokens answered 503")
        return None
    held = [True]

    def release() -> None:
        if held:
            held.clear()
            slots.release()

    return release


def tracked() -> int:
    return _strangers.tracked()


def minted() -> int:
    return _strangers.minted()
