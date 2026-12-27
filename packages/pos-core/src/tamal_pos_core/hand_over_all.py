"""#1718 (proposed, recommended default "pasar-todas", waiter loop r30, design addition): at shift
change a manager hands every open order a waiter holds to another in one tap ("Pasar todas sus
mesas a…"), where the approved design took one hand-over per table.

It writes no new kind of fact: each order gets its own hand-over (`waiter_changed`, with its own
id, `from` and `to`) and its `assigned_to` under its own clock (`changed_at.assigned_to`), exactly
what "Cambiar mesero" writes for one table. So the server merges each order fact by fact (any
number of devices in any order of arrival end the same) and checks each hand-over as #1602 does
(`event_proofs.unbacked_hand_overs`): one whose maker is not its giver, its receiver or a manager
(`pos.reopen`) is stored and marked, flags the order and moves no tip; never refused. A tip stays
with whoever held the table when it was paid (`hand_overs.waiter_at`, #1640).

No server code calls it: the rules below are the tablet's, pinned here so both sides read them
the same. The tablet's twin is `apps/app/src/local/handOverAll.ts`; both read the cases in
`packages/pos-core/tests/vectors/hand_over_all.json`. Pure."""

from collections.abc import Collection, Iterable
from uuid import UUID

from tamal_contracts.permissions import Permission
from tamal_contracts.pos import Order, OrderStatus


def held_orders(orders: Iterable[Order], holder: UUID) -> list[Order]:
    """The orders a bulk hand-over takes: the open ones the floor shows as `holder`'s
    (`assigned_to`), oldest first (`opened_at`, then id). The app's `heldOrders`."""
    return sorted(
        (o for o in orders if o.status is OrderStatus.open and o.assigned_to == holder),
        key=lambda o: (o.opened_at, str(o.id)),
    )


def may_hand_over_all(permissions: Collection[Permission], me: UUID, holder: UUID) -> bool:
    """Whether the tablet offers "Pasar todas sus mesas a…" to `me` for `holder`'s orders: a
    person who may sell (`pos.sell`, as "Cambiar mesero") who is the holder herself (each
    hand-over's giver) or a manager (`pos.reopen`). Both are makers #1602's maker check accepts
    (`event_proofs.unbacked_hand_overs`); a hand-over can still be marked for its date
    (`ahead_hand_overs`), and the order flagged when another tablet took the table meanwhile. A
    screen rule, not a permission: the server checks each hand-over again. The app's
    `mayHandOverAll`."""
    if Permission.pos_sell not in permissions:
        return False
    return me == holder or Permission.pos_reopen in permissions
