"""#1626 (proposed, recommended default): a dish sent to the kitchen while it was agotado.

A tablet that was offline, or whose copy of the menu had not caught up yet, can send a dish the
location already marked agotado (sold out). The sale already happened: the server stores the
order as sent and flags it `sold_out_sent` for the kitchen and the manager, never refusing it
(docs/tamal/03-api-contract.md section 5.2).

The flag records something that happened (`flags.STICKY`): it is decided when the server first
learns that a line went to the kitchen, against the marks it holds then, and a dish that comes
back later never clears it, like `price_changed`. A void of the line changes nothing (the kitchen
got the dish either way), so a void arriving with the send or after it ends the same.
"""

import datetime as dt
from collections.abc import Mapping
from uuid import UUID

from tamal_contracts.pos import Order


def sold_out_sent(
    stored: Order | None,
    merged: Order,
    sold_out: Mapping[UUID, dt.datetime | None],
    ends: Mapping[UUID, dt.datetime] | None = None,
) -> bool:
    """A line of `merged` the server did not hold as sent (new, or stored unsent) is sent at or
    after the instant its dish was marked agotado (`sold_out`; a mark with no instant counts for
    any send) and (#1728) before the instant a mark "Por hoy" ended (`ends`; a dish not in it is
    held until put back). A line the server already held as sent is never looked at again."""
    ended = ends or {}
    if not sold_out:
        return False
    held = set() if stored is None else {x.id for x in stored.lines if x.sent_at is not None}
    for line in merged.lines:
        if line.sent_at is None or line.id in held or line.menu_item_id not in sold_out:
            continue
        marked = sold_out[line.menu_item_id]
        until = ended.get(line.menu_item_id)
        if (marked is None or line.sent_at >= marked) and (until is None or line.sent_at < until):
            return True
    return False
