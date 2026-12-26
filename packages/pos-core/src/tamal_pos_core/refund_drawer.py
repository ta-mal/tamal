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

from collections.abc import Iterable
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
    # TODO: #1560 `at` is the device's clock: a closed shift should pay only a reversal the
    # server stored by the time it stored the close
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
