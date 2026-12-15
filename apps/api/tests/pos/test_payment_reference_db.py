"""#862: a payment's reference never keeps a card number or a CLABE, whatever the client sends.

An old tablet (or a changed one) pushes a transfer whose reference is a card number with a stray
number beside it. The push stores the sale, the document and the payment row hold the number masked,
the order is flagged `reference_redacted`, and the sale still counts (the flag holds nothing)."""

import pytest
from push_rig import Rig
from review_rig import DAY, Review, review
from sales_rig import edited, gap, on, paid_order, ticket

from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["review"]

RAW = "99 4242 4242 4242 4242"
MASKED = "99 **** **** **** 4242"  # the stray 99 is no card number (#867)


def _sent(rig: Rig, reference: str) -> p.Order:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2000)
    pay = order.payments[0].model_copy(
        update={"method": p.PaymentMethod.transfer, "reference": reference}
    )
    return edited(order, payments=[pay])


def test_a_card_number_in_a_transfer_reference_is_stored_masked_and_flagged(
    review: Review,
) -> None:
    rig = review.rig
    order = _sent(rig, RAW)
    answer = rig.push(rig.devices[-1], orders=[order])

    assert p.SyncFlag.reference_redacted in answer.results[0].flags
    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.payments[0].reference == MASKED
    assert p.SyncFlag.reference_redacted in stored.flags
    assert gap(rig, order.id) is None  # the flag holds nothing: the sale counts
    sale = ticket(rig, order.id)
    assert sale is not None
    assert [x["provider_ref"] for x in sale["payments"]] == [MASKED]
    row = rig.conn.execute(
        "select reference from public.pos_payment where id = %s", (order.payments[0].id,)
    ).fetchone()
    rig.conn.rollback()
    assert row == (MASKED,)


def test_a_number_stored_before_the_rule_is_masked_by_the_next_push(review: Review) -> None:
    """A row written before this rule holds the raw text; pushing its order again masks it."""
    rig = review.rig
    order = _sent(rig, "MBAN01002312140012")
    rig.push(rig.devices[-1], orders=[order])
    # a row written before the rule: only the owner, with the guard lifted, can leave a raw value
    rig.conn.execute("set local role postgres")
    rig.conn.execute("alter table public.pos_payment disable trigger guard_fact_update")
    rig.conn.execute(
        "update public.pos_payment set reference = %s where id = %s", (RAW, order.payments[0].id)
    )
    rig.conn.execute("alter table public.pos_payment enable trigger guard_fact_update")
    rig.conn.commit()

    answer = rig.push(rig.devices[-1], orders=[order])

    assert p.SyncFlag.reference_redacted in answer.results[0].flags
    row = rig.conn.execute(
        "select reference from public.pos_payment where id = %s", (order.payments[0].id,)
    ).fetchone()
    rig.conn.rollback()
    assert row == (MASKED,)
    stored = rig.stored(order.id)
    assert stored is not None and stored.payments[0].reference == MASKED


def test_a_clean_reference_is_stored_as_sent(review: Review) -> None:
    rig = review.rig
    order = _sent(rig, "MBAN01002312140012")
    answer = rig.push(rig.devices[-1], orders=[order])
    assert p.SyncFlag.reference_redacted not in answer.results[0].flags
    stored = rig.stored(order.id)
    assert stored is not None and stored.payments[0].reference == "MBAN01002312140012"
