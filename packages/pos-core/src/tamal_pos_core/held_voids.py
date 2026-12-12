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

A proven replacement (dated earlier) stands, as the earliest void would, and is flagged like a
first void: `permission_missing` when neither its `by` nor its `authorized_by` may void a sent
line. A void with no `authorized_by` is proven by any PIN session of its `by` on the pushing
device that covers its instant, so a session already open is enough (#626).

Not asked when the server checks no PIN proofs (`UNCHECKED`: the mock's demo device and tests).
"""

from collections.abc import Callable
from uuid import UUID

from tamal_contracts import pin
from tamal_contracts.pos import LineVoid, Order
from tamal_pos_core.identity import Act, void_act


def _stands(now: LineVoid | None, mine: LineVoid) -> bool:
    """The merged void is the pushed one, or the pushed one with `was_prepared` the server's
    rules changed (a table merge's void is no waste, #612)."""
    return now is not None and now.model_copy(update={"was_prepared": mine.was_prepared}) == mine


def _same_void(held: LineVoid, now: LineVoid | None) -> bool:
    """`now` is the held void with its `at` or its proof spelled another way: a device that
    keeps times to the millisecond sends it back cut, or in another offset. Nothing changed, so
    the held one stays and nothing is flagged."""
    if now is None or pin.instant_ms(now.at) != pin.instant_ms(held.at):
        return False
    mine, theirs = now.authorization_proof, held.authorization_proof
    if (mine is None) != (theirs is None):
        return False
    if mine is not None and theirs is not None and pin.unb64(mine) != pin.unb64(theirs):
        return False
    return now.model_copy(update={"at": held.at, "authorization_proof": theirs}) == held


def _proven_change(
    line_id: UUID,
    held: LineVoid,
    mine: LineVoid | None,
    now: LineVoid | None,
    proven: Callable[[Act], bool],
) -> bool:
    if mine is None or mine == held or not _stands(now, mine):
        return False
    # A proof names the person, the device, the line and the instant in whole milliseconds, not
    # the reason or `was_prepared`; a PIN session covers any instant of its hours. So whatever
    # proves another void at the held void's millisecond also proved the held one (its proof
    # text can be spelled more than one way, and its `at` in another offset): it is no new
    # proof, and such a void never replaces the held one.
    if pin.instant_ms(mine.at) == pin.instant_ms(held.at):
        return False
    # TODO: #626 a proven replacement stands with no record of the void it replaced.
    return proven(void_act(line_id, mine))


def held_voids_kept(
    stored: Order | None, pushed: Order, merged: Order, proven: Callable[[Act], bool]
) -> tuple[Order, bool]:
    """`merged` with every void the server held put back where this push changed it without a
    proven void of its own; and whether to flag it (not when the push only sent the held void
    back spelled otherwise). `pushed` is the document as the merge read it.
    Amounts do not change: a line counts or not by whether it has a void, not by which."""
    if stored is None:
        return merged, False
    held = {line.id: line.void for line in stored.lines if line.void is not None}
    sent = {line.id: line.void for line in pushed.lines if line.void is not None}
    put_back = flagged = False
    lines = []
    for line in merged.lines:
        before = held.get(line.id)
        if before is not None and line.void != before:
            if _same_void(before, line.void):  # the held void sent back, spelled otherwise
                line = line.model_copy(update={"void": before})
                put_back = True
            elif not _proven_change(line.id, before, sent.get(line.id), line.void, proven):
                line = line.model_copy(update={"void": before})
                put_back = flagged = True
        lines.append(line)
    if not put_back:
        return merged, False
    return merged.model_copy(update={"lines": lines}), flagged
