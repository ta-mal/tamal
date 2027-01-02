"""TM-330: per-tablet rate limits on `/v1/pos/*` (docs/tamal/03-api-contract.md section 2: any
operation may answer `429 rate_limited` with `Retry-After`; the client waits that long and
sends the same request again).

**Keyed by the tablet, never by the address.** The key is the SHA-256 of the device token: a
paired tablet has exactly one, and pairing again gives a new one (the old one stops working).
Every tablet sits behind the host's proxy and shares its address until #151, so an address
limit would put a whole city's tablets in one budget.

**The same sliding window as the pairing limits** (`app.pairing_wait`, the mock's
`DevicesStore._limited`): at most `most` requests in any `window_s` seconds; past it the answer
is `429` and `Retry-After` is when the oldest of them leaves the window. A refused request is not
counted, so a tablet that keeps asking still gets through once its wait is over. In this
process's memory, not in the database: a counter row per request would spend a connection and a
write on every request, the very thing the limit protects. One Render instance runs the API;
with more, each holds its own window and a tablet gets that many times the budget.

**When.** Before a connection is opened (and, for a push, before its body is read) a tablet
already over its limit is answered at once: it costs no connection, no token lookup and no lock.
A request is counted only after its token has found a paired device, so random tokens (`401`
each, under the connection cap) never fill this memory.

**The numbers** (the app on the TM-143 branch: a push at most once a second while people work,
`PUSH_LATEST_MS`, up to 20 batches in a row when it drains a backlog, a pull after every push
cycle and every 5 s while in front, pages of 100 back to back to catch up). Each limit is at
least twice what that app can send, so a busy restaurant never meets one:

- push: 120 a minute. The app's ceiling is about 60 (pushes are one at a time and a cycle waits
  up to 1 s for more changes); a rush is several a minute per tablet.
- pull: 300 a minute. At most 60 after pushes, 12 polls, and catch-up pages (a day of a busy
  location is a few thousand changed rows, 20 to 40 pages).
- snapshot: 10 in 10 minutes. Once after pairing and after a `reset_required`; it is the
  heaviest read, and a client that keeps failing to store it retries well under this.

A flooding tablet gets at most these, each still under the other guards: one push at a time
(TM-327), 8 s under the location's lock (TM-294), the connection cap.
"""

import logging
import math
import threading
import time
from collections import deque
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Annotated
from uuid import UUID

from fastapi import Depends

from tamal_contracts.common import ErrorCode

from .errors import ApiError
from .pos_device import PosDevice, ThisDevice, device_token, token_hash

log = logging.getLogger(__name__)

now: Callable[[], float] = time.monotonic
"""The limiter's clock (a test moves it)."""


@dataclass(frozen=True, slots=True)
class Limit:
    name: str
    most: int
    window_s: int


SNAPSHOT = Limit("snapshot", most=10, window_s=600)
PULL = Limit("pull", most=300, window_s=60)
PUSH = Limit("push", most=120, window_s=60)
REPORT = Limit("report", most=30, window_s=60)
"""TM-176: a shift report is read when a cashier closes or reprints a shift: a few a minute at
most."""
SESSIONS = Limit("sessions", most=30, window_s=60)
"""#590: a token for a PIN session, when a person opens the back office or a token runs out
(every 10 minutes): a few a minute even with people taking turns on the tablet."""


AVAILABILITY = Limit("availability", most=60, window_s=60)
"""#1244: a manager's "agotado" mark from a tablet; a tablet that was offline sends the marks it
kept one after the other when it is back."""
TABLE_MARKS = Limit("table_marks", most=60, window_s=60)
"""#1923: a table held or put out of service from a tablet; the same budget as a dish's mark."""


FACTURA = Limit("factura", most=60, window_s=60)
"""#1904: a guest's request for a factura (a waiter types it, the tablet sends it); a tablet that
was offline sends the ones it kept one after the other when it is back."""

FACTURA_DONE = Limit("factura_done", most=60, window_s=60)
"""#1904: a manager's "Hecha". Its own budget: a tablet flushing many saved requests must not
answer 429 to the manager's tap."""


def rate_limited(retry_after: int) -> ApiError:
    """`429`: nothing was read or stored; send the same request again after `retry_after`."""
    return ApiError(
        429,
        ErrorCode.rate_limited,
        f"Too many requests from this device. Retry in {retry_after} seconds.",
        "Demasiadas solicitudes de este dispositivo. Se intentará de nuevo en un momento.",
        headers={"Retry-After": str(retry_after)},
    )


@dataclass
class _Tablet:
    device: UUID
    times: deque[float] = field(default_factory=deque)
    warned: bool = False


class DeviceLimiter:
    """One limit for every tablet. Thread-safe: the routes run in FastAPI's thread pool."""

    def __init__(self, limit: Limit) -> None:
        self.limit = limit
        self._tablets: dict[str, _Tablet] = {}
        self._lock = threading.Lock()
        self._next_sweep = 0.0

    def _wait(self, tablet: _Tablet, at: float) -> int:
        """0 if it may go now, else the whole seconds until its oldest request leaves."""
        times = tablet.times
        while times and times[0] <= at - self.limit.window_s:
            times.popleft()
        if len(times) < self.limit.most:
            return 0
        return max(1, math.ceil(times[0] + self.limit.window_s - at))

    def wait(self, key: str) -> int:
        """Before the connection: how long this key must wait, counting nothing."""
        at = now()
        with self._lock:
            tablet = self._tablets.get(key)
            if tablet is None:
                return 0
            seconds = self._wait(tablet, at)
            first = seconds > 0 and not tablet.warned
            if first:
                tablet.warned = True  # one line per tablet each time it goes over, not a flood
        if first:
            log.warning(
                "pos: device %s is over its %s limit (%d in %d s), answered 429",
                tablet.device,
                self.limit.name,
                self.limit.most,
                self.limit.window_s,
            )
        return seconds

    def take(self, key: str, device: UUID) -> int:
        """After the token found `device`: count the request, or how long it must wait."""
        at = now()
        with self._lock:
            self._sweep(at)
            tablet = self._tablets.setdefault(key, _Tablet(device))
            seconds = self._wait(tablet, at)
            if not seconds:
                tablet.times.append(at)
                tablet.warned = False
        return seconds

    def _sweep(self, at: float) -> None:
        """Forget tablets with nothing left in their window, at most once a window."""
        if at < self._next_sweep:
            return
        self._next_sweep = at + self.limit.window_s
        for key, tablet in list(self._tablets.items()):
            self._wait(tablet, at)  # drops what left the window
            if not tablet.times:
                del self._tablets[key]

    def tracked(self) -> int:
        with self._lock:
            return len(self._tablets)


_LIMITERS = {
    limit.name: DeviceLimiter(limit)
    for limit in (
        SNAPSHOT,
        PULL,
        PUSH,
        REPORT,
        SESSIONS,
        AVAILABILITY,
        TABLE_MARKS,
        FACTURA,
        FACTURA_DONE,
    )
}


def reset() -> None:
    """Forget every tablet (tests)."""
    for name, limiter in _LIMITERS.items():
        _LIMITERS[name] = DeviceLimiter(limiter.limit)


def tracked() -> int:
    return sum(limiter.tracked() for limiter in _LIMITERS.values())


def refuse_if_over(limit: Limit, token: str) -> None:
    """`429` for a tablet already over `limit`, before anything else is spent on it."""
    seconds = _LIMITERS[limit.name].wait(token_hash(token))
    if seconds:
        raise rate_limited(seconds)


def _limited_device(limit: Limit) -> Callable[..., PosDevice]:
    """The route's device, as `pos_device.this_device` finds it, inside `limit`: refused before
    the connection when already over (`early` is resolved before `this_device` opens one),
    counted once the token has found a paired device."""

    def early(token: Annotated[str, Depends(device_token)]) -> str:
        refuse_if_over(limit, token)
        return token

    def device(token: Annotated[str, Depends(early)], found: ThisDevice) -> PosDevice:
        seconds = _LIMITERS[limit.name].take(token_hash(token), found.id)
        if seconds:
            raise rate_limited(seconds)
        return found

    device.__name__ = f"{limit.name}_device"
    return device


SnapshotDevice = Annotated[PosDevice, Depends(_limited_device(SNAPSHOT))]
PullDevice = Annotated[PosDevice, Depends(_limited_device(PULL))]
PushingDevice = Annotated[PosDevice, Depends(_limited_device(PUSH))]
ReportDevice = Annotated[PosDevice, Depends(_limited_device(REPORT))]
SessionsDevice = Annotated[PosDevice, Depends(_limited_device(SESSIONS))]
AvailabilityDevice = Annotated[PosDevice, Depends(_limited_device(AVAILABILITY))]
TableMarksDevice = Annotated[PosDevice, Depends(_limited_device(TABLE_MARKS))]
FacturaDevice = Annotated[PosDevice, Depends(_limited_device(FACTURA))]
FacturaDoneDevice = Annotated[PosDevice, Depends(_limited_device(FACTURA_DONE))]
