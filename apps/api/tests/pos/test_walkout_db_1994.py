"""#1994 (proposed, recommended default "fuga-gerente"), in the database: "Se fue sin pagar".

The bill is `test_dish_refund_db_1679._bill` ($156 with IVA: 2 Cokes at $30 and 2 quesadillas at
$48, the rig's one dish) with only its card payment: $75 (a $7.50 tip) was paid and the guest left
owing $81. A manager's PIN closes it as a walkout (a `closed` and a `walked_out` event):

- it is stored closed with nothing for a person to look at, and its sales facts are written: the
  $75 paid is the sale (IVA by hand: the bill's 2152 less round(2152 * 8100 / 15600) = 1117, so
  1035, and 7500 - 1035 = 6465 without IVA), the $81 is no sale and the 4 dishes stay cooked;
- the corte and today's sales list it apart, naming the waiter and the manager, and so do the
  database's by-day totals;
- one no manager with `pos.void` allowed is stored, marked, and held for a person.
Fixed clocks (`push_rig.at`); the migration is 20261230240000.
"""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import uuid4

import pytest
from pairing_rig import CENTRO, OWNER
from push_rig import at, verifier_key
from sales_rig import edited, gap
from test_dish_refund_db_1679 import CARD, CARD_TIP, CASH, _bill
from test_sales_facts_refund_db import THU, Shop, shop

from mermia_api.pos import sales_reproject
from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.sync import PushResult

__all__ = ["shop"]  # the fixture, shared with the #1687 tests
pytestmark = pytest.mark.db

WALKED = 8100
"""What the guest left owing: the cash part of `_bill`, never paid."""


def _walked_out(
    shop: Shop, *, manager: Any = "manager", t: float = 40, cancel_style: bool = False
) -> p.Order:
    """The bill, paid $75 by card, closed at minute `t` as a walkout allowed by `manager`, whose
    PIN signs the walkout's own message (its amount too); `cancel_style`: the v3 event message a
    cancel's proof uses instead, which never checks for a walkout."""
    bill = _bill(shop.rig, shop.tablet, shop.cashier, shop.shift.id, 0, opened_at=at(0),
                 business_date=at(0).date(), guests=2)  # fmt: skip
    card = [x for x in bill.payments if x.method is p.PaymentMethod.card]
    who = shop.manager if manager == "manager" else manager
    event_id = uuid4()
    proof = None
    if who is not None:
        key = pin.proof_key(verifier_key(shop.rig.salts[shop.tablet]), shop.rig.pin_keys[who])
        if cancel_style:
            message = pin.event_authorization_message(
                who, shop.tablet, event_id, at(t), "walked_out", bill.id, 0
            )
        else:
            message = pin.walkout_authorization_message(
                who, shop.tablet, event_id, at(t), order_id=bill.id, cycle=0, amount=WALKED
            )
        proof = pin.prove(key, message)
    closing = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.closed, at=at(t), by=shop.cashier,
        device_id=shop.tablet,
    )  # fmt: skip
    walk = p.OrderEvent(
        id=event_id, kind=p.OrderEventKind.walked_out, at=at(t), by=shop.cashier,
        authorized_by=who, authorization_proof=proof, device_id=shop.tablet,
        data={"cycle": 0, "amount": WALKED}, note="Se fue sin pagar",
    )  # fmt: skip
    done = edited(bill, payments=card, events=[closing, walk], closed_at=at(t), updated_at=at(t))
    assert (done.totals.total, done.totals.paid, done.totals.due) == (CARD + CASH, CARD, WALKED)
    return done


def _push(shop: Shop, order: p.Order, t: float = 40) -> PushResult:
    rig = shop.rig
    who = [rig.session(shop.tablet, x, at(t - 5)) for x in (shop.cashier, shop.manager)]
    answer = rig.push(shop.tablet, orders=[order], sessions=who, sent=at(t + 30))
    (result,) = [r for r in answer.results if r.id == order.id]
    assert isinstance(result, PushResult) and result.code is None, result
    return result


def _flags(result: PushResult) -> set[str]:
    return {f.value for f in result.flags}


def test_a_walkout_is_stored_closed_and_only_what_was_paid_is_a_sale(shop: Shop) -> None:
    bill = _walked_out(shop)
    result = _push(shop, bill)

    assert _flags(result) & {"sync_conflict", "permission_missing", "identity_unverified"} == set()
    stored = shop.rig.stored(bill.id)
    assert stored is not None and stored.status is p.OrderStatus.closed
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.walked_out]
    assert not kept.unproven
    # never refused nor parked: the ticket is written and nothing is listed for a person
    assert gap(shop.rig, bill.id) is None
    assert shop.day(THU) == (CARD, 1, 2, 0)  # with IVA: the $75 paid, one ticket
    assert shop.sales(THU) == (6465, 1)  # without IVA
    lines = shop.statement(THU, THU)["total"]["lines"]
    assert (lines["net_sales"], lines["tips"]) == (6465, CARD_TIP)
    # the 4 dishes were cooked: units stay, only the money paid is their sale
    assert shop.mix(THU) == (D(4), CARD, D(0))
    ((units, net),) = shop.rows(
        "select sum(units), sum(net) from app.item_cost_rows(%s, %s, %s)",
        [CENTRO], THU, THU,
    )  # fmt: skip
    assert (units, net) == (D(4), CARD)


def test_projecting_a_walkout_again_writes_nothing(shop: Shop) -> None:
    bill = _walked_out(shop)
    _push(shop, bill)
    facts = shop.facts()
    again = sales_reproject.reproject(shop.rig.conn, shop.rig.tenant, order_id=bill.id)
    assert again.held == {}
    assert shop.facts() == facts


def test_the_corte_and_todays_sales_list_the_walkout_and_name_its_people(shop: Shop) -> None:
    bill = _walked_out(shop)
    _push(shop, bill)

    got = shop.qr.api.get(f"/v1/shifts/{shop.shift.id}", headers=shop.qr.bearer(OWNER))
    assert got.status_code == 200, got.text
    corte = p.ShiftReport.model_validate(got.json())
    assert (corte.net_sales, corte.walkouts_count, corte.walkouts_amount) == (CARD, 1, WALKED)
    (row,) = corte.walkout_items
    assert (row.amount, row.paid, row.authorized_by) == (WALKED, CARD, shop.manager)
    # named for the manager's information (nothing is charged to the waiter)
    assert {row.waiter_id, shop.manager} <= set(corte.staff_names)

    sales = shop.get("/v1/reports/sales", THU, THU, group_by="hour")["total"]
    assert (sales["net_sales"], sales["walkouts_count"], sales["walkouts_amount"]) == (
        CARD, 1, WALKED,
    )  # fmt: skip


def test_by_day_the_database_totals_leave_the_walkout_out(shop: Shop) -> None:
    """Eight days or more by `day` add plain bills up in SQL (`sales_report._BY_DAY`); a walkout is
    read whole instead (its `walked_out` event puts it in `need`), so the day's net is what was
    paid and the amount left is reported, never the bill's whole total."""
    week_before = str(dt.date.fromisoformat(THU) - dt.timedelta(days=7))
    keys = ("net_sales", "tickets", "walkouts_count", "walkouts_amount")

    def thu() -> tuple[Any, ...]:
        report = shop.get("/v1/reports/sales", week_before, THU, group_by="day")
        assert len(report["rows"]) == 8  # the database path (`MAX_DAYS` is 7)
        (day,) = [r for r in report["rows"] if r["key"] == THU]
        return tuple(day[k] for k in keys)

    net, tickets, walkouts, left = thu()
    _push(shop, _walked_out(shop))
    # the day's net grows by what was paid, one ticket, and the walkout is counted with what it owes
    assert thu() == (net + CARD, tickets + 1, (walkouts or 0) + 1, (left or 0) + WALKED)
    hours = shop.get("/v1/reports/sales", THU, THU, group_by="hour")["total"]
    assert thu() == tuple(hours[k] for k in keys)  # as the day's bills read one by one


@pytest.mark.parametrize("case", ["cashier_allows", "nobody_allows"])
def test_a_walkout_no_manager_allowed_is_stored_marked_and_held(shop: Shop, case: str) -> None:
    who = shop.cashier if case == "cashier_allows" else None
    bill = _walked_out(shop, manager=who)
    result = _push(shop, bill)

    stored = shop.rig.stored(bill.id)
    assert stored is not None and stored.status is p.OrderStatus.closed  # stored, never refused
    if case == "cashier_allows":
        assert "permission_missing" in _flags(result), result
        (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.walked_out]
        assert kept.unproven
    # it counts for nothing until vouched: a closed bill with money due, for a person to look at
    assert "sync_conflict" in _flags(result), result
    assert (gap(shop.rig, bill.id) or "").startswith("held: ")
    assert shop.day(THU) is None


def test_a_manager_proof_that_does_not_sign_the_amount_never_checks(shop: Shop) -> None:
    """Security review round 1: a cancel-style proof (kind, order, cycle, no amount) is unproven."""
    bill = _walked_out(shop, cancel_style=True)
    result = _push(shop, bill)
    stored = shop.rig.stored(bill.id)
    assert stored is not None and stored.status is p.OrderStatus.closed
    assert {"identity_unverified", "sync_conflict"} <= _flags(result), result
    (kept,) = [e for e in stored.events if e.kind is p.OrderEventKind.walked_out]
    assert kept.unproven
    assert (gap(shop.rig, bill.id) or "").startswith("held: ")
    assert shop.day(THU) is None
