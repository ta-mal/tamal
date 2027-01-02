"""#2049 (proposed, recommended default "anulacion-rapida", waiter loop r108): a waiter takes
back a dish she sent seconds ago with no manager's PIN.

A wrong drink caught seconds after Enviar is voided by the waiter who sent it, before the kitchen
or bar started it: no PIN and no "¿Ya se preparó?". The void is the usual `LineVoid`, marked
`quick`, with no `authorized_by` and `was_prepared` false. Voiding a sent line needs `pos.void`;
the server leaves exactly that check out, for exactly that line, only when everything below holds
(any other case keeps the old rule: stored, never refused, and held `permission_missing` for a
manager to look at; section 5.1 rule 2h):

- only the sender, only their own line: the void's `by` made the line (`created_by`) and no
  `sent` event names the line with another person;
- only once per line: a line has one void (the earliest stands), and the line a partial void
  leaves in place of another (`voided_qty.remainder_of`) is never quick-voided again;
- the device's dates: the void is dated from the line's `sent_at` up to `QUICK_VOID.dates` after
  it (the tablet's word);
- the server's clock (CLAUDE.md 2026-12-21: a window that skips a manager's PIN is enforced by
  the server too): the server stored the send in an earlier push (`PushContext.sends_received`)
  and received the void at most `QUICK_VOID.receipt` after it (`PushContext.voids_received` for a
  void it holds, else `received_at`). A send and its void that arrive together (offline: the
  tablet cannot know whether the kitchen got a paper ticket) are not quick: a manager looks;
- not started: no `kitchen_ready`, `served`, `line_remade` or `allergy_checked` event names the
  line that the
  server received no later than the void, or that is dated no later than it (counted or not:
  the kitchen touched it). A "Listo" that only comes after the void (the cook cleared a ticket
  that still listed the struck dish) does not take the exemption back.

Worked out again from the stored receipts on every push, so the verdict does not depend on who
pushes later or in which order. A receipt the server has not got (no clock and nothing stored)
never exempts. The tablet offers the action for `QUICK_VOID.ui`
(`apps/app/src/local/quickVoid.ts`; both read `vectors/quick_void.json`).
"""

import datetime as dt
from dataclasses import dataclass
from uuid import UUID

from tamal_contracts.pos import Order, OrderEvent, OrderEventKind, OrderLine
from tamal_pos_core.context import PushContext
from tamal_pos_core.served import line_ids_of
from tamal_pos_core.voided_qty import remainder_of


@dataclass(frozen=True, slots=True)
class QuickVoidWindow:
    """How long after Enviar its waiter may take a dish back with no PIN."""

    ui: dt.timedelta
    """How long the tablet offers it, from the line's `sent_at`."""
    dates: dt.timedelta
    """The most the void may be dated after the line's `sent_at` (the tablet's word)."""
    receipt: dt.timedelta
    """The most the server may receive the void after it stored the send (its own clock)."""


QUICK_VOID = QuickVoidWindow(
    ui=dt.timedelta(seconds=90),
    dates=dt.timedelta(seconds=120),
    receipt=dt.timedelta(seconds=120),
)
"""The windows (`vectors/quick_void.json`): the screen's 90 s, and 30 s of slack on the server for
a slow tap or a push that waits a few seconds."""

STARTS = frozenset(
    {
        OrderEventKind.kitchen_ready,
        OrderEventKind.served,
        OrderEventKind.line_remade,
        OrderEventKind.allergy_checked,
    }
)
"""The events that say the kitchen or the floor got to a dish (a cook's "Revisado" on an allergy
too: the cook has the ticket in hand)."""


def _names(event: OrderEvent, line_id: UUID) -> bool:
    if event.kind is OrderEventKind.line_remade:
        return line_ids_of([event.data.get("line_id")]) == [line_id]
    return line_id in line_ids_of(event.data.get("line_ids"))


def _shape_holds(order: Order, line: OrderLine) -> bool:
    """What the document alone says: the sender's own sent line, dated inside the window."""
    void = line.void
    if void is None or not void.quick or line.sent_at is None:
        return False
    if void.authorized_by is not None or void.authorization_proof is not None:
        return False  # a manager's void is the PIN path, not this one
    if void.was_prepared or void.by != line.created_by:
        return False
    if not dt.timedelta(0) <= void.at - line.sent_at <= QUICK_VOID.dates:
        return False
    if any(
        event.kind is OrderEventKind.sent and event.by != void.by and _names(event, line.id)
        for event in order.events
    ):
        return False
    # Once per line: the units a partial void left are a new line made by that void.
    return not any(
        other.id != line.id
        and other.void is not None
        and (left := remainder_of(order.lines, other)) is not None
        and left.id == line.id
        for other in order.lines
    )


def quick_void_lines(stored: Order | None, merged: Order, ctx: PushContext) -> frozenset[UUID]:
    """The lines of `merged` whose void is a quick void the server takes with no `pos.void`
    (see the module); every other void keeps the rule."""
    held = {line.id: line for line in stored.lines} if stored is not None else {}
    quick: set[UUID] = set()
    for line in merged.lines:
        void = line.void
        if void is None or not _shape_holds(merged, line):
            continue
        sent_at = ctx.sends_received.get(line.id)
        known = held.get(line.id)
        stored_void = known is not None and known.void == void
        # TODO: #2093 one clock for the void's receipt: the API's in its own push, the
        # database's `void_received_at` later (a few seconds apart at the 120 s edge).
        voided_at = ctx.voids_received.get(line.id) if stored_void else ctx.received_at
        if sent_at is None or voided_at is None:
            continue  # the send came with the void, or no receipt: never exempt
        if not dt.timedelta(0) < voided_at - sent_at <= QUICK_VOID.receipt:
            continue
        started = False
        for event in merged.events:
            if event.kind not in STARTS or not _names(event, line.id):
                continue
            got = ctx.events_received.get(event.id, ctx.received_at)
            if event.at <= void.at or got is None or got <= voided_at:
                started = True
                break
        if not started:
            quick.add(line.id)
    return frozenset(quick)
