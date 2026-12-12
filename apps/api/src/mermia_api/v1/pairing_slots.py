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
- **In this process.** As `pos_strangers`: one Render instance runs the API with one worker.
"""

import logging
import math
import threading
import time
from collections.abc import Iterator
from contextlib import contextmanager

from . import pos_config, pos_device
from .errors import unavailable
from .pos_strangers import stranger_connections

log = logging.getLogger(__name__)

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


def reset() -> None:
    """Size the share again and forget the last log line (tests)."""
    global _slots, _full_logged
    with _slots_lock:
        _slots = None
    _full_logged = -math.inf


@contextmanager
def pairing_slot() -> Iterator[None]:
    """One of the connections kept for pairing, or `503` with `Retry-After` at once when all are
    in use, logged at most once a minute (never an address)."""
    global _full_logged
    # TODO: #598 a per-address check in memory before the share: one address sending back to
    # back can hold it alone (`pairing_wait` is checked in the database, after the slot).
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


def pairing_connection() -> Iterator[pos_device.Conn]:
    """The POS connection for one pairing request, inside the pairing share: the share is taken
    first, so a request past it opens nothing."""
    with pairing_slot():
        yield from pos_device.pos_connection()
