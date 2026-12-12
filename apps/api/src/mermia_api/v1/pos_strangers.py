"""#335: device tokens the server does not know, limited by the caller's address on `/v1/pos/*`
(docs/tamal/03-api-contract.md section 2: any operation may answer `429 rate_limited` with
`Retry-After`; the client waits that long and sends the same request again).

A well-formed token the server does not know costs a connection slot and a lookup before it is
`401`; a flood of them takes the slots (`TAMAL_POS_DB_CONNECTIONS`) and real tablets get `503`.
`pos_limits` cannot help: it counts per token, and a flood brings a new token every time.

- **Counted by address.** Each such `401` (`unauthenticated`, and `device_revoked`: a stolen
  tablet's token once un-paired) counts against the caller's address, as uvicorn sets it from
  the proxy headers it trusts (`render.yaml`: `--proxy-headers` and `--forwarded-allow-ips`
  limited to Render's and Cloudflare's hops, #151, #508). The app never reads a forwarding
  header itself. IPv6 counts per /64, what one subscriber usually holds.
- **Past the limit, before a slot.** An address with `MOST` such tokens in any `WINDOW_S`
  seconds gets `429` with `Retry-After` for a token this process does not know, before a
  connection is taken (and, for a push, before its body is read). `Retry-After` is when the
  oldest counted one leaves the window. A refused request is not counted, so a tablet with a
  stale token gets its `401` (and goes back to pairing) within a minute.
- **A paired tablet is never held back but for one short wait.** The check is skipped for a
  token this process minted (pairing, `pos_device.new_device_token`) or has seen find a paired
  device. A token it knows nothing of (paired before a restart) is checked against every paired
  token hash in the database before it is refused: they are loaded when such a token comes
  from an address over the limit, at most once every `RELOAD_S` seconds. Only while that load
  runs or after it failed (no free connection, the database down: its own lookup would fail
  too) is such a tablet refused, with a `Retry-After` of at most `RELOAD_S`. No request waits
  for a load: under a flood that would hold the thread pool.
- **Not against many addresses.** A botnet, or one IPv6 /48 going through its /64s, gets
  `MOST` lookups a minute per address and can still fill the connection cap.
  TODO: #583 a cap on the connections unknown tokens may hold, whatever the address.
- **In this process.** As `pos_limits`: one Render instance runs the API with one worker
  (`scripts/tests/test_deploy_config.py` keeps `--workers 1`). With more, each keeps its own
  windows and its own set of known tokens, and a token paired on another is found by the load;
  one paired there just after a load here succeeded waits out the address's window (up to
  `WINDOW_S`). Render's old and new instances overlap for a moment during a deploy.

Memory: an address is kept while it has a counted request in its window (each one cost a real
lookup, under the connection cap); the known set holds at most every hash the database had
since the start; minted tokens are capped at `MINTED_KEPT`, the newest kept.
"""

import ipaddress
import math
import threading
import time
from collections import OrderedDict, deque
from collections.abc import Callable, Iterable
from dataclasses import dataclass, field

from tamal_contracts.common import ErrorCode

from .errors import ApiError

MOST = 20
"""Unknown tokens one address may have looked up in any `WINDOW_S` seconds. A whole restaurant
of tablets with stale tokens (a database reset) sends a few each before they go back to pairing;
a flood gets 20 lookups a minute per address."""
WINDOW_S = 60
RELOAD_S = 2
"""At most one load of every token hash per this many seconds, however long a flood lasts."""
MINTED_KEPT = 10_000
"""Tokens minted by pairing, kept until a load has them: far more than pair in `RELOAD_S`."""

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
        # TODO: #583 a total per /48 too, with a higher limit
        return str(ipaddress.IPv6Network((int(ip) >> 64 << 64, 64)))
    return str(ip)


@dataclass(frozen=True, slots=True)
class Refusal:
    seconds: int
    first: bool
    """The first refusal since the address went over: logged once, not per request."""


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
        self._known: set[str] = set()
        self._minted: OrderedDict[str, None] = OrderedDict()
        self._lock = threading.Lock()
        self._next_load = -math.inf
        self._loading = False
        self._last_load_ok = False
        self._next_sweep = 0.0

    def _wait(self, entry: _Address, at: float) -> int:
        """0 if the address is under the limit, else seconds until its oldest leaves."""
        times = entry.times
        while times and times[0] <= at - WINDOW_S:
            times.popleft()
        if len(times) < MOST:
            return 0
        return max(1, math.ceil(times[0] + WINDOW_S - at))

    def _knows(self, token_hash: str) -> bool:
        return token_hash in self._known or token_hash in self._minted

    def mint(self, token_hash: str) -> None:
        with self._lock:
            self._minted[token_hash] = None
            while len(self._minted) > MINTED_KEPT:
                self._minted.popitem(last=False)

    def known(self, token_hash: str) -> None:
        with self._lock:
            self._known.add(token_hash)

    def count(self, host: str, token_hash: str | None = None) -> None:
        """A lookup found no paired device for a token from `host` (unknown or un-paired)."""
        at = now()
        with self._lock:
            if token_hash is not None:
                self._known.discard(token_hash)
                self._minted.pop(token_hash, None)
            self._sweep(at)
            entry = self._addresses.setdefault(address_key(host), _Address())
            if not self._wait(entry, at):  # lookups that raced past the limit are not kept
                entry.times.append(at)
                entry.warned = False

    def check(
        self, host: str, token_hash: str, load: Callable[[], Iterable[str] | None]
    ) -> Refusal | None:
        """Before the connection: `None` to go on, or how long this token must wait."""
        at = now()
        with self._lock:
            if self._knows(token_hash):
                return None
            entry = self._addresses.get(address_key(host))
            if entry is None:
                return None
            seconds = self._wait(entry, at)
            if not seconds:
                return None
            load_now = not self._loading and at >= self._next_load
            if load_now:
                self._loading = True
                self._next_load = at + RELOAD_S
        if load_now:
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
        with self._lock:
            if self._knows(token_hash):
                return None
            first = not entry.warned
            entry.warned = True
            if self._loading or not self._last_load_ok:
                # the load that could find it runs now or failed: come back for the next one
                seconds = min(seconds, math.ceil(self._next_load - at))
        return Refusal(max(1, seconds), first)

    def _sweep(self, at: float) -> None:
        """Forget addresses with nothing left in their window, at most once a window."""
        if at < self._next_sweep:
            return
        self._next_sweep = at + WINDOW_S
        for key, entry in list(self._addresses.items()):
            self._wait(entry, at)
            if not entry.times:
                del self._addresses[key]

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
    """Forget every address and token (tests)."""
    global _strangers, pin_strangers
    _strangers = Strangers()
    pin_strangers = Strangers(keep_loaded=False)


def mint(token_hash: str) -> None:
    _strangers.mint(token_hash)


def known(token_hash: str) -> None:
    _strangers.known(token_hash)


def count(host: str, token_hash: str | None = None) -> None:
    _strangers.count(host, token_hash)


def check(host: str, token_hash: str, load: Callable[[], Iterable[str] | None]) -> Refusal | None:
    return _strangers.check(host, token_hash, load)


def tracked() -> int:
    return _strangers.tracked()


def minted() -> int:
    return _strangers.minted()
