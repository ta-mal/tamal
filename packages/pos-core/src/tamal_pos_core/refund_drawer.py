"""#1489 (proposed, recommended default): a waiter's cash at the table refunded on another register.

A location may run several registers, each with its own open shift. A waiter's cash at the table
(`table_cash.at_table`) that someone else (a cashier) reversed on a register other than the one of
the payment's drawer, while a shift of that register was open, was paid back from that shift's
drawer: it comes out of that shift's expected cash, never out of the payment's drawer's, and the
waiter still has what she took (it stays hers to hand over in the payment's drawer, or is received
there). The register is the server's stamp (`PaymentReversal.device_id`, set by the push that
brought the reversal); "open" reads the shift's `opened_at` and `close.at` against the reversal's
`at`. One she reverses herself she gave back from her hand, wherever (#1485). Only while the
payment is out of its drawer's money (`shifts.reversed_out_of`): one reversed after its drawer's
close stays in the money that drawer counted (contract 03 section 5.5 rule 3).
"""

import datetime as dt
from collections.abc import Iterable, Mapping
from uuid import UUID

from tamal_contracts.pos import Payment, Shift
from tamal_pos_core.table_cash import at_table


def refund_shift(payment: Payment, drawer: Shift, shifts: Iterable[Shift]) -> UUID | None:
    """The shift whose drawer paid back `payment`, a waiter's cash at the table whose drawer is
    `drawer`, when it is another register's: a shift among `shifts` of `drawer`'s location on the
    register the reversal was made on (not `drawer`'s), open at the reversal's `at` (`opened_at`
    at or before it, and no close or `close.at` at or after it), the latest opened then the lowest
    id, as `shifts.drawer_of` picks. None: not such cash, not reversed, reversed on `drawer`'s
    own register or with no device (before v0.93.0), by the waiter herself, or on a register
    with no shift open then."""
    back = payment.reversal
    if not at_table(payment) or back is None or back.device_id is None:
        return None
    if back.device_id == drawer.device_id or back.by == payment.created_by:
        return None
    # `at` is the device's clock: the server's corte lists a reversal it stored after it stored
    # the paying shift's close after that close (#1560, `late_reversals`)
    then = [
        s
        for s in shifts
        if s.location_id == drawer.location_id
        and s.device_id == back.device_id
        and s.opened_at <= back.at
        and (s.close is None or back.at <= s.close.at)
    ]
    if not then:
        return None
    latest = max(s.opened_at for s in then)
    return min(s.id for s in then if s.opened_at == latest)


def late_reversals(
    shift: Shift,
    close_stored: dt.datetime | None,
    reversals_stored: Mapping[UUID, dt.datetime],
) -> frozenset[UUID]:
    """#1560 (proposed, recommended default): the payment ids whose reversal (the one the payment
    holds now) the server stored after it stored `shift`'s close (`close_stored`, by its own
    clock, as `reversals_stored`). A reversal's `at` is the clock of the device that made it, so a
    register can date one inside its own earlier, closed shift and lower what that close counted;
    the server cannot tell it from an honest offline refund (a tablet pushes its close before its
    orders), so the refund still counts there and the corte lists it after the close
    (`shift_report`). Stored in the same push as the close (one instant) is by the close. Empty
    for an open shift, or with no receipt of the close (a tablet's own sum)."""
    if shift.close is None or close_stored is None:
        return frozenset()
    return frozenset(pay for pay, stored in reversals_stored.items() if stored > close_stored)
