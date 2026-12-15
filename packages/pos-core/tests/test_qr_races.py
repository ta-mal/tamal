"""#879: a QR payment the server records and what devices push converge in any order, and the
two races of the plan: cash taken while the guest pays, and a tablet that pushes old totals."""

import os
from collections.abc import Callable
from itertools import permutations

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import OPS, Op, act, edit, line, order, payment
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
