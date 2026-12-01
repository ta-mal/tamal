"""What must hold for any orders and any devices, not just for the examples we thought of.

Each test lets pretend devices (`pos_documents.act`) do random things to an order, pushes
their copies and checks a promise of docs/tamal/03-api-contract.md section 5.

The runs are the same every time. To search harder: `MERGE_EXAMPLES=5000 uv run pytest
packages/pos-core` (random, and as many examples as you ask for).
"""

import os

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import CTX, OPS, act, order

from tamal_contracts.money import totals_match
from tamal_contracts.pos import Order, OrderStatus, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order

PROPERTY = settings(
    deadline=None,
    database=None,
    max_examples=int(os.environ.get("MERGE_EXAMPLES", "300")),
    derandomize="MERGE_EXAMPLES" not in os.environ,
)
ops = st.lists(
    st.tuples(st.sampled_from(OPS), st.integers(0, 999), st.integers(0, 999)), max_size=8
)
_RANK = {OrderStatus.open: 0, OrderStatus.cancelled: 1, OrderStatus.closed: 2}

# A line or a payment is the same sale whatever happened to it later.
_LINE_LATER = {"sent_at", "void", "check_id", "discount", "amounts"}
_PAYMENT_LATER = {"reversal"}


def server(*pushes: Order) -> Order:
    """What the server holds after these pushes, in this order."""
    stored: Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def facts(document: Order) -> Order:
    """The document without its flags: flags record what the server went through, so they
    can depend on the order of arrival."""
    return document.model_copy(update={"flags": []})


@PROPERTY
@given(ops, ops)
def test_one_device_alone_gets_back_exactly_what_it_sent(
    first: list[tuple[str, int, int]], then: list[tuple[str, int, int]]
) -> None:
    v1 = act(order(), 1, first, start=0)
    v2 = act(v1, 1, then, start=100)
    stored = merge_order(None, v1, CTX)
    assert stored.document is not None and facts(stored.document) == v1
    assert SyncFlag.totals_mismatch not in stored.result.flags or v1.totals.due != 0
    merged = merge_order(stored.document, v2, CTX)
    assert merged.document is not None and facts(merged.document) == v2


@PROPERTY
@given(ops, ops, ops)
def test_pushing_the_same_document_again_changes_nothing(
    base_ops: list[tuple[str, int, int]],
    ops_a: list[tuple[str, int, int]],
    ops_b: list[tuple[str, int, int]],
) -> None:
    base = act(order(), 0, base_ops, start=0)
    a = act(base, 1, ops_a, start=100)
    b = act(base, 2, ops_b, start=101)
    stored: Order | None = None
    for pushed in (base, a, b, a, base):
        first = merge_order(stored, pushed, CTX)
        again = merge_order(first.document, pushed, CTX)
        assert again.result.outcome is PushOutcome.unchanged
        assert again.document == first.document
        assert again.result.flags == first.result.flags
        stored = first.document


@PROPERTY
@given(ops, ops, ops)
def test_two_devices_can_arrive_in_either_order(
    base_ops: list[tuple[str, int, int]],
    ops_a: list[tuple[str, int, int]],
    ops_b: list[tuple[str, int, int]],
) -> None:
    """Both devices start from what the server has and work offline. Unless they set the same
    set-once field (the contract gives that to whoever arrives first), the server ends with
    the same document whichever pushes first."""
    base = server(act(order(), 0, base_ops, start=0))
    a = act(base, 1, ops_a, start=100, polite=True)
    b = act(base, 2, ops_b, start=101, polite=True)
    assert facts(server(base, a, b)) == facts(server(base, b, a))


@PROPERTY
@given(ops, ops, ops, ops, st.permutations([0, 1, 2]), st.booleans())
def test_nothing_sold_or_paid_is_ever_lost(
    base_ops: list[tuple[str, int, int]],
    ops_a: list[tuple[str, int, int]],
    ops_b: list[tuple[str, int, int]],
    ops_c: list[tuple[str, int, int]],
    arrival: list[int],
    repeat: bool,
) -> None:
    """Three devices, with every conflict allowed, arriving in any order and maybe twice."""
    base = server(act(order(), 0, base_ops, start=0))
    a = act(base, 1, ops_a, start=100)
    b = act(base, 2, ops_b, start=101)
    c = act(server(base, a), 3, ops_c, start=300)  # the third one pulled after A pushed
    devices = [a, b, c]
    pushes = [devices[i] for i in arrival] * (2 if repeat else 1)

    stored = base
    for pushed in pushes:
        merged = merge_order(stored, pushed, CTX)
        assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
        before = (stored.reopen_count, _RANK[stored.status])
        after = (merged.document.reopen_count, _RANK[merged.document.status])
        assert after >= before  # the status never goes back
        stored = merged.document
    final = stored

    lines = {line.id: line for line in final.lines}
    payments = {payment.id: payment for payment in final.payments}
    events = {event.id: event for event in final.events}
    for document in (base, a, b, c):
        for line in document.lines:
            kept = lines[line.id]
            assert kept.model_dump(exclude=_LINE_LATER) == line.model_dump(exclude=_LINE_LATER)
            assert kept.void is not None or line.void is None  # once voided, voided
            assert kept.sent_at is not None or line.sent_at is None
        for payment in document.payments:
            paid = payments[payment.id]
            assert paid.model_dump(exclude=_PAYMENT_LATER) == payment.model_dump(
                exclude=_PAYMENT_LATER
            )
            assert paid.reversal is not None or payment.reversal is None
        for event in document.events:
            assert events[event.id] == event
    known = (base, a, b, c)
    assert len(final.lines) == len({line.id for document in known for line in document.lines})
    assert len(final.payments) == len({x.id for document in known for x in document.payments})
    assert len(final.events) == len({x.id for document in known for x in document.events})

    # the money is the money rules applied to those facts, and the document is still valid
    live = [payment for payment in final.payments if payment.reversal is None]
    assert final.totals.paid == sum(payment.amount for payment in live)
    assert final.totals.total == sum(x.amounts.net for x in final.lines if x.void is None)
    assert sum(check.totals.total for check in final.checks) == final.totals.total
    assert totals_match(final)
    assert Order.model_validate(final.model_dump(mode="json")) == final
    assert len({check.seq for check in final.checks}) == len(final.checks)


@PROPERTY
@given(ops, st.integers(1, 5000))
def test_wrong_amounts_are_stored_and_flagged_never_rejected(
    some_ops: list[tuple[str, int, int]], off: int
) -> None:
    right = act(order(), 1, some_ops, start=0)
    wrong = right.model_copy(
        update={"totals": right.totals.model_copy(update={"total": right.totals.total + off})}
    )
    merged = merge_order(None, wrong, CTX)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.totals_mismatch in merged.result.flags
    assert merged.document is not None and merged.document.totals == right.totals
