"""#175 (proposed, "recontar-pin"): the shared corte cases of a recount beside the first count
(see `build_shift_vectors.py`), so the tablet's corte names who counted again and who allowed
it, as the server's does."""

import datetime as dt
from typing import Any
from uuid import UUID

from pos_documents import CASHIER, MANAGER, WAITER, at, shift, shift_close, uid

from tamal_contracts import pos as p

S1 = uid(8, 1)
TABLET = UUID(int=20)


def _recount(t: float, counted: int, by: UUID, approver: UUID | None) -> p.ShiftReceived:
    close = shift_close(t, counted, by=by).model_copy(
        update={"recount_reason": "Faltó contar un billete", "authorized_by": approver}
    )
    return p.ShiftReceived(
        device_id=TABLET, received_at=at(t) + dt.timedelta(seconds=2), close=close
    )


def recount_pin() -> list[tuple[Any, ...]]:
    """An approved recount that stands; a recount with no PIN held beside the first count."""
    first = shift_close(60, 150000)
    approved = _recount(120, 150200, CASHIER, MANAGER)
    stands = shift(1, t=120, close=first, recount=approved,
                   received=[p.ShiftReceived(device_id=TABLET, received_at=at(61), close=first),
                             approved])  # fmt: skip
    bare = _recount(130, 150500, CASHIER, None)
    other = _recount(140, 150400, WAITER, None)
    held = shift(1, t=140, close=first, flags=[p.SyncFlag.sync_conflict],
                 received=[p.ShiftReceived(device_id=TABLET, received_at=at(61), close=first),
                           bare, other])  # fmt: skip
    return [
        (
            "recount_pin_approved",
            "The cashier's recount, allowed by a manager's PIN, stands beside the first count; "
            "the corte names the manager who allowed it (#175).",
            S1, [stands], [], [], [],
        ),
        (
            "recount_pin_held",
            "Recounts with no PIN are kept beside the first count, which stands while the shift "
            "is held; the corte names who counted again (#175).",
            S1, [held], [], [], [],
        ),
    ]  # fmt: skip
