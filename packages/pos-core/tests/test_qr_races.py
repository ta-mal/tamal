"""#879: a QR payment the server records and what devices push converge in any order, and the
two races of the plan: cash taken while the guest pays, and a tablet that pushes old totals."""

import datetime as dt
import os
from collections.abc import Callable
from itertools import permutations

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import MANAGER, OPS, Op, act, edit, event, line, order, payment, reversal
from qr_documents import KNOWS, qr_event, qr_payment

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order, merge_server_facts

EXAMPLES = int(os.environ.get("MERGE_EXAMPLES", "100"))
PROPERTY = settings(
    deadline=None,
    database=None,
    max_examples=EXAMPLES,
    derandomize="MERGE_EXAMPLES" not in os.environ,
)
BASE = order([line(1)])
DUE = BASE.totals.total
Step = Callable[[p.Order | None], p.Order]


def _device(doc: p.Order) -> Step:
    def run(stored: p.Order | None) -> p.Order:
        merged = merge_order(stored, doc, KNOWS).document
        assert merged is not None
        return merged

    return run


def _server(**facts: object) -> Step:
    def run(stored: p.Order | None) -> p.Order:
        assert stored is not None  # the order exists before a guest can pay it
        merged = merge_server_facts(stored, KNOWS, **facts).document  # type: ignore[arg-type]
        return merged if merged is not None else stored

    return run


def _end(steps: tuple[Step, ...]) -> p.Order:
    stored: p.Order | None = merge_order(None, BASE, KNOWS).document
    for step in steps:
        stored = step(stored)
    assert stored is not None
    return stored


ops = st.lists(
    st.tuples(st.sampled_from(OPS), st.integers(0, 999), st.integers(0, 999)), max_size=6
)


@PROPERTY
@given(ops, ops)
def test_a_qr_payment_and_random_device_pushes_end_the_same_in_any_order(
    ops_a: list[Op], ops_b: list[Op]
) -> None:
    a, b = act(BASE, 1, ops_a, start=100), act(BASE, 2, ops_b, start=102)
    qr = _server(payments=[qr_payment(50, DUE)], events=[qr_event(60)])
    steps = (_device(a), _device(b), qr, qr, _device(a))
    expected = _end(steps)
    assert any(x.method is p.PaymentMethod.qr for x in expected.payments)
    for arrival in permutations(steps):
        assert _end(arrival) == expected


def test_cash_taken_while_the_guest_pays_is_two_payments_and_held_in_any_order() -> None:
    cash = edit(BASE, 10, payments=[payment(1, DUE, method="cash", t=10, device=1)])
    qr = _server(payments=[qr_payment(50, DUE, t=11)])
    one, other = _end((_device(cash), qr)), _end((qr, _device(cash)))
    assert one == other
    assert len(one.payments) == 2 and one.totals.paid == 2 * DUE and one.totals.due == -DUE
    assert SyncFlag.sync_conflict in one.flags


def test_a_tablet_with_old_totals_pushed_after_a_qr_payment_keeps_it() -> None:
    stale = edit(BASE, 30)  # never saw the QR payment: no payments, old totals
    after = _end((_server(payments=[qr_payment(50, DUE)]), _device(stale)))
    assert [x.method for x in after.payments] == [p.PaymentMethod.qr]
    assert after.totals.paid == DUE and after.totals.due == 0
    assert after.flags == []


def test_closing_an_order_a_qr_payment_covered_counts_it_once() -> None:
    covered = _end((_server(payments=[qr_payment(50, DUE)]),))
    closing = edit(
        covered, 40, status=p.OrderStatus.closed, closed_at=qr_payment(50, DUE).created_at
    )
    done = _end((_server(payments=[qr_payment(50, DUE)]), _device(closing), _device(closing)))
    assert done.status is p.OrderStatus.closed
    assert len(done.payments) == 1 and done.totals.paid == DUE and done.totals.due == 0
    assert done.flags == []


def test_a_device_reversal_of_the_qr_payment_and_the_servers_refund_end_the_same() -> None:
    """The earliest reversal stands whichever arrives first. A device's own one that stood for a
    while keeps the order held; one that arrives after the refund lost the merge and left
    nothing to flag (the same as a pulled copy sent back)."""
    paid = qr_payment(50, DUE)
    forged = edit(BASE, 30, payments=[paid.model_copy(update={"reversal": reversal(9)})])
    refund = p.PaymentReversal(
        at=reversal(7).at, by=MANAGER, authorized_by=MANAGER, reason_code="qr_refund"
    )
    pay, server_refund, device = (
        _server(payments=[paid]),
        _server(reversals={paid.id: refund}),
        _device(forged),
    )
    for arrival in permutations((pay, server_refund, device)):
        if arrival.index(pay) > arrival.index(server_refund) and (
            arrival.index(device) > arrival.index(server_refund)
        ):
            continue  # the server refunds only a payment it holds
        end = _end(arrival)
        assert end.payments[0].reversal == refund  # the earlier one
        held = arrival.index(device) < arrival.index(server_refund)
        assert (SyncFlag.permission_missing in end.flags) == held


def test_a_device_cannot_wash_the_flag_of_its_qr_payment_by_removing_the_other_cause() -> None:
    pushed = edit(order([line(1)], payments=[qr_payment(50, DUE)]), 3, reopen_count=1)
    held = _end((_device(pushed),))
    assert SyncFlag.permission_missing in held.flags
    covering = edit(held, 10, events=[*held.events, event(80, "reopened", t=9, by=MANAGER)])
    assert SyncFlag.permission_missing in _end((_device(pushed), _device(covering))).flags


def test_the_same_refund_written_with_another_offset_is_the_same_fact() -> None:
    paid = qr_payment(50, DUE)
    refund = p.PaymentReversal(
        at=reversal(7).at, by=MANAGER, authorized_by=MANAGER, reason_code="qr_refund"
    )
    done = _end((_server(payments=[paid]), _server(reversals={paid.id: refund})))
    other_clock = refund.at.astimezone(dt.timezone(dt.timedelta(hours=-7)))
    back = done.payments[0].model_copy(
        update={"reversal": refund.model_copy(update={"at": other_clock})}
    )
    again = merge_order(done, done.model_copy(update={"payments": [back]}), KNOWS)
    assert SyncFlag.permission_missing not in again.result.flags
