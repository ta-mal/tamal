"""TM-1399 (proposed): a card payment names the terminal the cashier said was used.

The push stores it with the payment and the order's document gives it back; an id the server has
never heard of is stored all the same (a sale that already happened is never refused). A later push
of the same order never changes it."""

from uuid import uuid4

import pytest
from push_rig import Rig
from review_rig import DAY, Review, review
from sales_rig import edited, on, paid_order

from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["review"]


def _card(rig: Rig, terminal: object) -> p.Order:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2000)
    pay = order.payments[0].model_copy(
        update={"method": p.PaymentMethod.card, "terminal_id": terminal}
    )
    return edited(order, payments=[pay])


def test_the_terminal_is_stored_with_the_payment_and_comes_back(review: Review) -> None:
    rig = review.rig
    terminal = uuid4()  # unknown to the server: stored all the same
    order = _card(rig, terminal)
    answer = rig.push(rig.devices[-1], orders=[order])
    assert answer.results[0].code is None  # never refused

    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.payments[0].terminal_id == terminal
    row = rig.conn.execute(
        "select terminal_id from public.pos_payment where id = %s", (order.payments[0].id,)
    ).fetchone()
    rig.conn.rollback()
    assert row == (terminal,)


def test_a_later_push_never_changes_it_and_a_payment_with_none_stays_none(review: Review) -> None:
    rig = review.rig
    first = uuid4()
    order = _card(rig, first)
    rig.push(rig.devices[-1], orders=[order])
    changed = edited(
        order, payments=[order.payments[0].model_copy(update={"terminal_id": uuid4()})]
    )
    rig.push(rig.devices[-1], orders=[changed])
    stored = rig.stored(order.id)
    assert stored is not None
    assert stored.payments[0].terminal_id == first

    plain = _card(rig, None)
    rig.push(rig.devices[-1], orders=[plain])
    stored = rig.stored(plain.id)
    assert stored is not None
    assert stored.payments[0].terminal_id is None
