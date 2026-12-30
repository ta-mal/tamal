"""#1714 (proposed, recommended default "en-espera", waiter loop r29): a dish held back stays held.

A waiter holds the main course while the starters go ("Enviar (2) · 2 en espera"). The hold is a
fact of the line (`OrderLine.held`) with its own clock (`changed_at.hold`): the later change wins,
fact by fact, so it survives leaving the table, another tablet and a restart, and any order of
arrival ends the same (`merge._LINE_FACTS`). It holds nothing once the line is sent (the earliest
`sent_at` stands), voided or superseded: a send on one tablet and a hold on another end sent.

The kitchen never sees a held dish: it is unsent. Nothing here refuses anything; a hold is no
sale and needs no person. #2170 (proposed, recommended default, waiter loop r134): a closed bill
never sends a held dish, and one a tablet sends anyway is flagged `held_sent_after_close`
(`sent_after_close`, from `flags.state_flags_of_order`).

`on_hold`, `waiting_lines` and `ready_lines` are the rules every screen reads; the tablet's copy
(`apps/app/src/local/lineHold.ts`) is held to them by `tests/vectors/line_hold.json`.
"""

from tamal_contracts.pos import Order, OrderEventKind, OrderLine


def counts(line: OrderLine) -> bool:
    """The line is on the order: not voided and not replaced by a changed version of it."""
    return line.void is None and line.superseded_by is None


def on_hold(line: OrderLine) -> bool:
    """The dish waits to be sent later ("En espera")."""
    return line.held and line.sent_at is None and counts(line)


def waiting_lines(order: Order) -> list[OrderLine]:
    """The dishes on hold: what "Enviar en espera" sends."""
    return [line for line in order.lines if on_hold(line)]


def ready_lines(order: Order) -> list[OrderLine]:
    """The unsent dishes not on hold: what a plain Enviar sends."""
    return [line for line in order.lines if counts(line) and line.sent_at is None and not line.held]


def sent_after_close(order: Order) -> bool:
    """#2170: a line held "En espera" was sent while the order was closed (`held_sent_after_close`).

    Closed from each `closed` event (and from `closed_at`, the earliest close) until the next
    `reopened` event. A send at or after a close with no reopen between them was made on a closed
    bill: the guests had paid and the table was free. Read from the document alone (events are
    added by id and never rewritten), so any order of arrival ends the same. A void or a later
    change of the line clears nothing: the kitchen got the dish either way."""
    held = [line.sent_at for line in order.lines if line.held and line.sent_at is not None]
    if not held:
        return False
    closes = [e.at for e in order.events if e.kind is OrderEventKind.closed]
    if order.closed_at is not None:
        closes.append(order.closed_at)
    reopens = [e.at for e in order.events if e.kind is OrderEventKind.reopened]
    return any(
        close <= sent and not any(close <= again <= sent for again in reopens)
        for sent in held
        for close in closes
    )
