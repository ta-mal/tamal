"""#1838 (proposed, recommended default "nota-en-cortesia", waiter loop r55): a change that does
not touch the price keeps a line's discount.

A line nobody sent is changed by a new line that names it (`replaces_line_id`). A manager's proof
of a discount signs the line's id, so a new version that carried the discount would carry one no
proof stands behind. Since #1838 a tablet lets a waiter change the kitchen's words and the line's
place on a line with a discount or courtesy (its note, allergy marks, seat, an option that costs
nothing) with no PIN, and the new version carries the discount as it was. The server takes that
carried discount as the one of the line it replaces, so it asks no new proof, only when the chain
of such versions ends at a discount the server checked: one it already holds (checked, or flagged,
when it arrived), or one this push brings with its own proof. A new version that charges something
else (another count, dish, price or priced option), a chain that ends nowhere (lines naming one
another), or one whose device's own copy of the line it replaces was sent or voided, is no carry:
its discount needs a proof of its own, so an older or modified tablet's push is stored as sent and
flagged `identity_unverified`, never refused and never repriced. A carry from a line another device
sent or voided meanwhile is read from the merged order and raises `sync_conflict` (the same in any
order of arrival). The tablet reads the same rule
(`apps/app/src/local/discountCarry.ts`); shared vectors in
`packages/api-contracts/vectors/discount_carry.json`.
"""

import datetime as dt
from collections import Counter
from collections.abc import Sequence
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine


def _priced_options(line: OrderLine) -> list[tuple[str, int, int]]:
    """The options that cost something, in one order: option, amount and how many times."""
    return sorted(
        (str(m.option_id), m.price_delta, m.qty) for m in line.modifiers if m.price_delta != 0
    )


def keeps_price(before: OrderLine, after: OrderLine) -> bool:
    """Whether `after` charges what `before` charged: the same dish, count or kilos, price, IVA
    and options that cost something, and no manager's price approval on either (that proof is for
    a line's own id). The note, the allergy marks, the seat (and so its check) and the options
    that cost nothing may differ."""
    return (
        before.menu_item_id == after.menu_item_id
        and bool(before.sold_by_weight) == bool(after.sold_by_weight)
        and before.qty == after.qty
        and before.price == after.price
        and before.tax_rate == after.tax_rate
        and before.price_approval is None
        and after.price_approval is None
        and _priced_options(before) == _priced_options(after)
    )


def carried_past_removal(order: Order) -> bool:
    """A line that counts carries a discount given before someone took it off a line it replaces
    (a `discount_removed` event of that line at or after the discount's `at`): one tablet took the
    courtesy off while another, offline, changed the note and carried it. Each was right about
    what it knew; the merge keeps the carried discount, so a person looks (`sync_conflict`). Read
    from the merged document, so any order of arrival ends the same."""
    by_id = {line.id: line for line in order.lines}
    removed: dict[str, list[dt.datetime]] = {}
    for event in order.events:
        if event.kind is OrderEventKind.discount_removed and "line_id" in event.data:
            removed.setdefault(str(event.data["line_id"]).lower(), []).append(event.at)
    for line in order.lines:
        if line.discount is None or line.void is not None or line.superseded_by is not None:
            continue
        given, seen, source = line.discount.at, {line.id}, line.replaces_line_id
        while source is not None and source not in seen:
            if any(at >= given for at in removed.get(str(source).lower(), [])):
                return True
            seen.add(source)
            before = by_id.get(source)
            source = None if before is None else before.replaces_line_id
    return False


def carried_past_void(order: Order) -> bool:
    """A line that counts carries, unchanged, the discount of a line it replaces that was voided:
    a voided dish (sent and taken back, or one that fell) came back with its courtesy. No tablet
    replaces a voided line; two crossing (one takes the dish off, the other changes its note) or
    a modified one do, so a person looks (`sync_conflict`). Every line it replaces is walked,
    whatever discount the merge left on it (a push can move a line's clocked discount, so a
    walk that stopped at the first different one could be dodged): a discount given before a
    void of any of them is flagged. A table merge's copies sign their own discount after the
    copies were taken off, so they are not. Read from the merged document, so any order of
    arrival ends the same (a carry the server took before the void arrived included)."""
    by_id = {line.id: line for line in order.lines}
    for line in order.lines:
        if line.discount is None or line.void is not None or line.superseded_by is not None:
            continue
        given = line.discount.at
        current, seen = line, {line.id}
        while current.replaces_line_id is not None and current.replaces_line_id not in seen:
            before = by_id.get(current.replaces_line_id)
            if before is None:
                break
            if before.void is not None and given < before.void.at:
                return True
            seen.add(before.id)
            current = before
    return False


def carried_lines(
    stored: Sequence[OrderLine], pushed: Sequence[OrderLine], typed: Sequence[OrderLine]
) -> frozenset[UUID]:
    """The ids of the lines new in `pushed` whose discount is carried from a discount the server
    checks: following `replaces_line_id` through versions that each keep the price and the very
    same discount and are each born after the line they replace, the chain reaches a line the
    server holds (`stored`) or a new line of this push whose own discount is checked. A line the
    push itself says was sent or voided breaks it (what the server holds of another device's send
    or void is the merged order's `sync_conflict`, so the answer does not depend on which push
    came first); so does a loop. `typed`: `pushed` as the device sent it (before masking, #862),
    line for line; a discount is compared as the server holds it and, within this push, as it was
    typed. An id named twice in the push lends nothing and takes nothing."""
    had = {line.id: line for line in stored}
    named = Counter(line.id for line in pushed)
    pairs = zip(pushed, typed if len(typed) == len(pushed) else pushed, strict=True)
    mine = {line.id: (line, written) for line, written in pairs if named[line.id] == 1}

    def step(line: OrderLine, written: OrderLine) -> UUID | None:
        """The line `line` carries its discount from, when it may; None when it may not. The
        version matched is the server's when it holds that discount, else this push's: a pushed
        discount the server does not hold makes an act of its own (`new_acts_of_order`), so it is
        checked either way."""
        if line.discount is None or line.replaces_line_id is None:
            return None
        source = line.replaces_line_id
        if named[source] > 1:
            return None  # a source the push names twice could hide its void or send
        held, pair = had.get(source), mine.get(source)
        sent, sent_typed = pair if pair is not None else (None, None)
        versions = [v for v in (held, sent) if v is not None]
        # The device's own copy: it replaced a line it knew was sent or voided. One another
        # device sent or voided meanwhile is read from the merged order, the same in any order
        # of arrival (`carried_past_void`, `replaced.families_with_two_standing`).
        if not versions or (sent is not None and (sent.void is not None or sent.sent_at)):
            return None
        same = [v for v in versions if v.discount == line.discount]
        if not same:
            return None
        before = same[0]
        if not keeps_price(before, line) or before.created_at >= line.created_at:
            return None
        if before is sent and (sent_typed is None or sent_typed.discount != written.discount):
            return None
        return source

    carried: set[UUID] = set()
    for line_id, (line, written) in mine.items():
        if line_id in had:
            continue
        seen = {line_id}
        current, typed_now = line, written
        while (source := step(current, typed_now)) is not None:
            if source in had:
                carried.add(line_id)
                break
            if source in seen:
                break  # a loop reaches no checked discount
            seen.add(source)
            current, typed_now = mine[source]
        else:
            # The chain stops at a new line of this push that carries nothing: its own discount
            # is checked, so the lines after it carry a checked one.
            if current is not line:
                carried.add(line_id)
    return frozenset(carried)
