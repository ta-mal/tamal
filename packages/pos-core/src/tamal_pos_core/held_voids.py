"""#620: a void the server holds changes only with a new proof behind it.

A line's void is set once, and of two the earliest stands (at the same instant, the one whose
JSON sorts first). So a pushed void dated before the one the server holds, or at its instant
with other words (another reason, another person, `was_prepared`), would replace it: a dish a
manager booked as waste could go back to stock with nobody's PIN behind the change.

A first void is a new act: its `by` needs a PIN session on the pushing device and its
`authorized_by` the proof of exactly that void (`identity`, contract section 5.7). A void that
would replace a held one is asked the same. One at the held void's own millisecond never
counts as proven: a proof names the person, the device, the line and the instant, not the
reason or `was_prepared`, so whatever proved the held void would prove it too. Two honest
voids of a line by different people in one millisecond are held back the same way, so for
them the first to arrive stays (contract section 5.1 rule 2c says so).

When the merged order holds another void for a line than the server held, and what changed it
is not a proven void of this push (it is unproven, at the held void's millisecond, or no pushed
void stands there: the server's own rules changed it), the held void is put back and the order
is flagged `identity_unverified`. Nothing is refused: the rest of the push is merged, and the
sale is kept. A pushed void dated after the held one never stood, so it is asked nothing.

Since #626 (proposed) a replacement that would change `was_prepared` (waste into a dish back in
stock, or the reverse) is proven only by a PIN typed for exactly that void: its `authorized_by`
and the proof of it (`authorized_by` may be its `by`). A PIN session covers any act of its
person on the device for up to 12 hours, so it would vouch for any earlier void of hers. One
that keeps `was_prepared` (two tablets voided the line offline, the reason differs) is proven by
a session as before: inventory comes out the same. And its `by` or its `authorized_by` must hold
`pos.void` when the line was sent, as any void of a sent line needs (`flags.may_void`): a
waiter's own proven void does not replace a manager's waste. A proven replacement by someone who
may void the line stands, as the earliest void would; the void it replaced is not kept.

Not asked when the server checks no PIN proofs (`UNCHECKED`: the mock's demo device and tests).
"""

import datetime as dt
from collections.abc import Callable

from tamal_contracts import pin
from tamal_contracts.pos import LineVoid, Order, OrderEventKind, OrderLine
from tamal_pos_core.copy_of import MERGED
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.identity import Act, void_act


def _stands(now: LineVoid | None, mine: LineVoid) -> bool:
    """The merged void is the pushed one, or the pushed one with `was_prepared` the server's
    rules changed (a table merge's void is no waste, #612)."""
    return now is not None and now.model_copy(update={"was_prepared": mine.was_prepared}) == mine


def _same_void(held: LineVoid, now: LineVoid | None) -> bool:
    """`now` is the held void with its `at` anywhere in the held void's millisecond (a device
    that keeps times to the millisecond sends it back cut), in any offset, or its proof spelled
    another way. Nothing changed, so the held one stays and nothing is flagged."""
    if now is None or pin.instant_ms(now.at) != pin.instant_ms(held.at):
        return False
    mine, theirs = now.authorization_proof, held.authorization_proof
    if (mine is None) != (theirs is None):
        return False
    if mine is not None and theirs is not None and pin.unb64(mine) != pin.unb64(theirs):
        return False
    return now.model_copy(update={"at": held.at, "authorization_proof": theirs}) == held


def _proven_change(
    line: OrderLine,
    held: LineVoid,
    mine: LineVoid | None,
    proven: Callable[[Act], bool],
    staff: Staff | None,
) -> bool:
    if mine is None or mine == held or not _stands(line.void, mine):
        return False
    # A proof names the person, the device, the line and the instant in whole milliseconds, not
    # the reason or `was_prepared`; a PIN session covers any instant of its hours. So whatever
    # proves another void at the held void's millisecond also proved the held one (its proof
    # text can be spelled more than one way, and its `at` in another offset): it is no new
    # proof, and such a void never replaces the held one.
    if pin.instant_ms(mine.at) == pin.instant_ms(held.at):
        return False
    # #626: a PIN session vouches for any act of its person on the device for hours, so it is
    # no proof that she meant to turn waste into a dish back in stock, or the reverse: one that
    # changes `was_prepared` needs a PIN typed for exactly that void. And it needs the
    # permission a void of that line needs, or a waiter's own proven void would replace a
    # manager's waste with nothing but `permission_missing` to show it, the waste gone.
    assert line.void is not None  # `_stands` said so
    flips = line.void.was_prepared != held.was_prepared
    if (flips and mine.authorized_by is None) or not may_void(staff, line, mine):
        return False
    return proven(void_act(line.id, mine))


def _fold_move_over_take_off(
    held: LineVoid, mine: LineVoid | None, folded_at: frozenset[dt.datetime]
) -> bool:
    """#1539 items 4 and 7 (proposed, recommended default): the pushed void is a fold's own move
    of the dish (reason `merged`, nobody's authorization, not waste, at an instant the pushed bill
    has a `merged_out` event: security review round 1) and the held one a person's take-off. A
    tablet that still saw the dish live folded its bill after the server stored the take-off
    (stamped later by a faster clock): the take-off is put back and stands, as for any unproven
    change, but that honest race is no forgery to flag `identity_unverified` (that
    sticky flag would also keep the take-off from being carried, `chain_carries.taken_off`).
    Putting the held void back changes nothing, so sparing the flag opens nothing."""
    return (
        mine is not None
        and mine.at in folded_at
        and mine.reason_code == MERGED
        and mine.authorized_by is None
        and not mine.was_prepared
        and held.reason_code != MERGED
    )


def held_voids_kept(
    stored: Order | None,
    pushed: Order,
    merged: Order,
    proven: Callable[[Act], bool],
    staff: Staff | None = None,
) -> tuple[Order, bool]:
    """`merged` with every void the server held put back where this push changed it without a
    proven void of its own, by someone who may void that line (`staff`: who may do what; None
    when unknown); and whether to flag it (not when the push only sent the held void back
    spelled otherwise). `pushed` is the document as the merge read it.
    Amounts do not change: a line counts or not by whether it has a void, not by which."""
    if stored is None:
        return merged, False
    held = {line.id: line.void for line in stored.lines if line.void is not None}
    sent = {line.id: line.void for line in pushed.lines if line.void is not None}
    # TODO: #1617 also require the push's `merged_into_order_id` and a matching `into_order_id`.
    folded_at = frozenset(e.at for e in pushed.events if e.kind is OrderEventKind.merged_out)
    put_back = flagged = False
    lines = []
    for line in merged.lines:
        before = held.get(line.id)
        if before is not None and line.void != before:
            if _same_void(before, line.void):  # the held void sent back, spelled otherwise
                line = line.model_copy(update={"void": before})
                put_back = True
            elif not _proven_change(line, before, sent.get(line.id), proven, staff):
                line = line.model_copy(update={"void": before})
                put_back = True
                flagged = flagged or not _fold_move_over_take_off(
                    before, sent.get(line.id), folded_at
                )
        lines.append(line)
    if not put_back:
        return merged, False
    return merged.model_copy(update={"lines": lines}), flagged
