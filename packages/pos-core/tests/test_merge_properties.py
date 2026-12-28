"""What must hold for any orders and any devices, not just for the examples we thought of.

Each test lets pretend devices (`pos_documents.act`) do random things to an order, with every
conflict the app allows: two devices void the same line, close the same order, split it two
ways, pay the same check, change the same table, with clocks that can be equal. Then it pushes
their copies and checks a promise of docs/tamal/03-api-contract.md section 5.

The runs are the same every time. To search harder: `MERGE_EXAMPLES=5000 uv run pytest
packages/pos-core` (random, and as many examples as you ask for).
"""

import os
from dataclasses import replace
from itertools import permutations

from hypothesis import given, settings
from hypothesis import strategies as st
from pos_documents import CTX, ITEMS, OPS, STAFF, Op, act, order

from tamal_contracts.money import totals_match
from tamal_contracts.pos import Order, OrderStatus, SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.kitchen_words import priced_options

EXAMPLES = int(os.environ.get("MERGE_EXAMPLES", "300"))
PROPERTY = settings(
    deadline=None,
    database=None,
    max_examples=EXAMPLES,
    derandomize="MERGE_EXAMPLES" not in os.environ,
)
FEWER = settings(PROPERTY, max_examples=max(EXAMPLES // 3, 50))  # for the 24-way tests
ops = st.lists(
    st.tuples(st.sampled_from(OPS), st.integers(0, 999), st.integers(0, 999)), max_size=8
)
# Device clocks: close together on purpose, so two devices often write at the same instant.
clock = st.sampled_from([100, 100, 102, 104, 131])
KNOWS = replace(CTX, staff=STAFF, menu_item_ids=ITEMS)
_RANK = {OrderStatus.open: 0, OrderStatus.cancelled: 1, OrderStatus.closed: 2}

# A line or a payment is the same sale whatever happened to it later.
_LINE_LATER = {
    "sent_at",
    "void",
    "check_id",
    "discount",
    "held",  # #1714
    "note",  # #1838: the kitchen's words of an unsent line change in place
    "allergy",
    "seat",
    "modifiers",
    "sent_words_at",  # #1838: the server's, kept when a change in place crossed the send
    "changed_at",
    "amounts",
    "superseded_by",
}
_PAYMENT_LATER = {"reversal"}


def server(*pushes: Order) -> Order:
    """What the server holds after these pushes, in this order: the whole document, flags
    included."""
    stored: Order | None = None
    for pushed in pushes:
        merged = merge_order(stored, pushed, KNOWS)
        assert merged.result.outcome is not PushOutcome.rejected
        stored = merged.document
    assert stored is not None
    return stored


def facts(document: Order) -> Order:
    return document.model_copy(update={"flags": []})


def stamped(document: Order) -> Order:
    """What the device sent, with each reversal on the device that pushed it: the server says
    which (#1485, `PaymentReversal.device_id`)."""
    payments = [
        pay.model_copy(
            update={"reversal": pay.reversal.model_copy(update={"device_id": KNOWS.device_id})}
        )
        if pay.reversal is not None
        else pay
        for pay in document.payments
    ]
    return document.model_copy(update={"payments": payments})


@PROPERTY
@given(ops, ops)
def test_one_device_alone_gets_back_exactly_what_it_sent(first: list[Op], then: list[Op]) -> None:
    v1 = act(order(), 1, first, start=0)
    v2 = act(v1, 1, then, start=100)
    stored = merge_order(None, v1, KNOWS)
    assert stored.document is not None and facts(stored.document) == stamped(v1)
    assert SyncFlag.totals_mismatch not in stored.result.flags
    merged = merge_order(stored.document, v2, KNOWS)
    assert merged.document is not None and facts(merged.document) == stamped(v2)
    assert SyncFlag.totals_mismatch not in merged.result.flags


@PROPERTY
@given(ops, ops, ops, clock, clock)
def test_pushing_the_same_document_again_changes_nothing(
    base_ops: list[Op], ops_a: list[Op], ops_b: list[Op], clock_a: int, clock_b: int
) -> None:
    base = act(order(), 0, base_ops, start=0)
    a = act(base, 1, ops_a, start=clock_a)
    b = act(base, 2, ops_b, start=clock_b)
    stored: Order | None = None
    for pushed in (base, a, b, a, base):
        first = merge_order(stored, pushed, KNOWS)
        again = merge_order(first.document, pushed, KNOWS)
        assert again.result.outcome is PushOutcome.unchanged
        assert again.document == first.document
        assert again.result.flags == first.result.flags
        stored = first.document


@PROPERTY
@given(ops, ops, ops, ops, clock, clock, clock)
def test_three_devices_end_the_same_in_every_order_of_arrival(
    base_ops: list[Op],
    ops_a: list[Op],
    ops_b: list[Op],
    ops_c: list[Op],
    clock_a: int,
    clock_b: int,
    clock_c: int,
) -> None:
    """Three devices start from what the server has and work offline, conflicts and all. The
    server ends with one document, flags included, whichever of the 6 orders they arrive in."""
    base = server(act(order(), 0, base_ops, start=0))
    devices = [
        act(base, 1, ops_a, start=clock_a),
        act(base, 2, ops_b, start=clock_b),
        act(base, 3, ops_c, start=clock_c),
    ]
    expected = server(base, *devices)
    for arrival in permutations(devices):
        assert server(base, *arrival) == expected


@FEWER
@given(ops, ops, ops, ops, ops, clock, clock, clock, clock)
def test_four_devices_end_the_same_in_every_order_of_arrival(
    base_ops: list[Op],
    ops_a: list[Op],
    ops_b: list[Op],
    ops_c: list[Op],
    ops_d: list[Op],
    clock_a: int,
    clock_b: int,
    clock_c: int,
    clock_d: int,
) -> None:
    """Four devices, 24 orders of arrival. The fourth one starts from what the server had
    after the first one pushed, so it carries someone else's work in its own document."""
    base = server(act(order(), 0, base_ops, start=0))
    a = act(base, 1, ops_a, start=clock_a)
    b = act(base, 2, ops_b, start=clock_b)
    c = act(base, 3, ops_c, start=clock_c)
    d = act(server(base, a), 4, ops_d, start=clock_d)
    expected = server(base, a, b, c, d)
    for arrival in permutations([a, b, c, d]):
        assert server(base, *arrival) == expected


@FEWER
@given(ops, ops, ops, ops, clock, clock, clock)
def test_the_first_push_can_be_any_of_them(
    base_ops: list[Op],
    ops_a: list[Op],
    ops_b: list[Op],
    ops_c: list[Op],
    clock_a: int,
    clock_b: int,
    clock_c: int,
) -> None:
    """The server need not have the order first: the device that opened it can arrive last."""
    base = act(order(), 0, base_ops, start=0)
    documents = [
        base,
        act(base, 1, ops_a, start=clock_a),
        act(base, 2, ops_b, start=clock_b),
        act(base, 3, ops_c, start=clock_c),
    ]
    expected = server(*documents)
    for arrival in permutations(documents):
        assert server(*arrival) == expected


@PROPERTY
@given(ops, ops, ops, ops, clock, clock, clock)
def test_merging_merged_documents_gives_the_same_order(
    base_ops: list[Op],
    ops_a: list[Op],
    ops_b: list[Op],
    ops_c: list[Op],
    clock_a: int,
    clock_b: int,
    clock_c: int,
) -> None:
    """A device pushes back what it pulled, merged with its own work. So the server merges
    merges, grouped in any way: (a + b) + c must be a + (b + c)."""
    base = server(act(order(), 0, base_ops, start=0))
    a = act(base, 1, ops_a, start=clock_a)
    b = act(base, 2, ops_b, start=clock_b)
    c = act(base, 3, ops_c, start=clock_c)
    expected = facts(server(a, b, c))
    assert facts(server(a, server(b, c))) == expected
    assert facts(server(server(a, c), server(c, b), a)) == expected
    assert facts(server(server(a, b, c), a, b, c)) == expected


@PROPERTY
@given(ops, ops, ops, ops, st.permutations([0, 1, 2]), st.booleans(), clock, clock)
def test_nothing_sold_or_paid_is_ever_lost(
    base_ops: list[Op],
    ops_a: list[Op],
    ops_b: list[Op],
    ops_c: list[Op],
    arrival: list[int],
    repeat: bool,
    clock_a: int,
    clock_b: int,
) -> None:
    """Three devices, with every conflict allowed, arriving in any order and maybe twice."""
    base = server(act(order(), 0, base_ops, start=0))
    a = act(base, 1, ops_a, start=clock_a)
    b = act(base, 2, ops_b, start=clock_b)
    c = act(server(base, a), 3, ops_c, start=300)  # the third one pulled after A pushed
    devices = [a, b, c]
    pushes = [devices[i] for i in arrival] * (2 if repeat else 1)

    stored = base
    for pushed in pushes:
        merged = merge_order(stored, pushed, KNOWS)
        assert merged.result.outcome is not PushOutcome.rejected and merged.document is not None
        before = (stored.reopen_count, _RANK[stored.status])
        after = (merged.document.reopen_count, _RANK[merged.document.status])
        assert after >= before  # the status never goes back
        stored = merged.document
    final = stored

    lines = {line.id: line for line in final.lines}
    payments = {payment.id: payment for payment in final.payments}
    events = {event.id: event for event in final.events}
    checks = {check.id for check in final.checks}
    for document in (base, a, b, c):
        for line in document.lines:
            kept = lines[line.id]
            assert kept.model_dump(exclude=_LINE_LATER) == line.model_dump(exclude=_LINE_LATER)
            # #1838: the words change in place, what the options charge never does
            assert priced_options(kept.modifiers) == priced_options(line.modifiers)
            assert kept.void is not None or line.void is None  # once voided, voided
            assert kept.sent_at is not None or line.sent_at is None
            assert kept.check_id in checks
        for payment in document.payments:
            paid = payments[payment.id]  # a payment stays on the check it was taken for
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
    assert sum(check.totals.due for check in final.checks) == final.totals.due
    assert totals_match(final)
    assert Order.model_validate(final.model_dump(mode="json")) == final


@PROPERTY
@given(ops, st.integers(1, 5000))
def test_wrong_amounts_are_stored_and_flagged_never_rejected(some_ops: list[Op], off: int) -> None:
    right = act(order(), 1, some_ops, start=0)
    wrong = right.model_copy(
        update={"totals": right.totals.model_copy(update={"total": right.totals.total + off})}
    )
    merged = merge_order(None, wrong, KNOWS)
    assert merged.result.outcome is PushOutcome.applied
    assert SyncFlag.totals_mismatch in merged.result.flags
    assert merged.document is not None and merged.document.totals == right.totals
