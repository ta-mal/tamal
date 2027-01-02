"""#1539 items 7d and 9 (proposed, recommended default): a void carried on to a copy on a paid
check is not taken with no PIN (`carried_voids.carried_voids` leaves these lines out)."""

from uuid import UUID

from tamal_contracts.pos import Order, SplitMode


def on_paid_checks(order: Order, held: Order | None) -> set[UUID]:
    """#1539 item 7d: the voided lines of `order` whose check, as the server held it or as this
    push leaves it (security round 1: a push that moves the copy to another check of a split and
    carries the void is still on the paid one), took a payment stamped at or before the void and
    not reversed by then. A void carried on to one is not taken with no PIN: the dish would leave
    a paid check with money nobody is told to give back, so a manager looks (the tablet already
    carries nothing there). Read by the stamps, so a payment that reaches the server after the
    carry ends the same as one sent with it; a payment after the take-off holds nothing.

    #1539 item 9: a dish every check of a split shares (any dish of an equal split, a dish with no
    seat in a split by seat, by the split as the server held it or as this push leaves it) is on
    every check, so a payment on any check of the order holds it, as on the tablet
    (`foldCopies.ts` `racedTakeOffs`).

    #1618 (proposed): a dish some checks share (`share_check_ids`, as held or as pushed) is on
    each of them, so a payment on any of those checks holds it.

    TM-2295 (security round 1): a dish's seat can change, so a dish with no seat as the server held
    it is shared too, even when this push moves it to a seat along with the carried void."""
    payments = {x.id: x for x in (*(held.payments if held is not None else ()), *order.payments)}
    was = {x.id: {x.check_id, *x.share_check_ids} for x in held.lines} if held is not None else {}
    seatless = {x.id for x in held.lines if x.seat is None} if held is not None else set()
    modes = {order.split_mode, *((held.split_mode,) if held is not None else ())}
    found: set[UUID] = set()
    for line in order.lines:
        void = line.void
        if void is None:
            continue
        no_seat = line.seat is None or line.id in seatless
        shared = SplitMode.equal in modes or (SplitMode.by_seat in modes and no_seat)
        checks = {line.check_id, *line.share_check_ids, *was.get(line.id, ())}
        if any(
            (shared or x.check_id in checks)
            and x.created_at <= void.at
            and (x.reversal is None or x.reversal.at > void.at)
            for x in payments.values()
        ):
            found.add(line.id)
    return found
