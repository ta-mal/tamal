"""TM-2111 (proposed, recommended default, waiter loop r118): a manager's PIN for a percent off the
whole bill allows the pesos shown (`Discount.cap`). The mock's push holds the cap like the real
one: a sale whose amounts took more is stored and flagged `totals_mismatch`, never refused; a
PIN-backed percent with no cap (an older app) that grew after the PIN is held `permission_missing`.
"""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
PASTOR = demo.ITEM[demo.item_id("P001")]


def _push(*orders: p.Order) -> list[PushResult]:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(list(orders)),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json"},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json()).results


def _line(check: UUID, at: dt.datetime) -> p.OrderLine:
    return p.OrderLine(
        id=uuid4(),
        check_id=check,
        menu_item_id=PASTOR.id,
        name=PASTOR.name,
        qty=Decimal(1),
        price=PASTOR.price,
        tax_rate=PASTOR.tax_rate,
        created_at=at,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )


def _bill(folio: str, cap: int | None, *, later: int = 2) -> p.Order:
    """One dish, then Ana's 50 % with Marisol's PIN, then `later` more dishes."""
    now = dt.datetime.now(dt.UTC)
    opened = now - dt.timedelta(minutes=30)
    given = now - dt.timedelta(minutes=20)
    check = uuid4()
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio=folio,
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now - dt.timedelta(minutes=10),
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[
                _line(check, opened),
                *(_line(check, now - dt.timedelta(minutes=10)) for _ in range(later)),
            ],
            discount=p.Discount(
                kind=p.DiscountKind.percent,
                percent=Decimal(50),
                cap=cap,
                reason_code="promo",
                at=given,
                by=demo.ANA,
                authorized_by=demo.MARISOL,
            ),
            totals=ZERO,
        )
    )


def test_a_capped_bill_that_grew_is_stored_at_its_cap_with_no_flag() -> None:
    half = PASTOR.price // 2
    bill = _bill("T-2111-1", half)
    assert bill.totals.discount == half
    [result] = _push(bill)
    assert result.outcome is PushOutcome.applied
    assert result.flags == []


def test_a_sale_over_its_cap_is_stored_and_flagged_never_refused() -> None:
    half = PASTOR.price // 2
    honest = _bill("T-2111-2", half)
    assert honest.discount is not None
    loose = compute_order(honest.model_copy(update={"discount": None}))
    loose = compute_order(
        loose.model_copy(update={"discount": honest.discount.model_copy(update={"cap": None})})
    )
    sent = loose.model_copy(update={"discount": honest.discount})  # the cap, amounts past it
    assert sent.totals.discount > half
    [result] = _push(sent)
    assert result.outcome is PushOutcome.applied
    assert SyncFlag.totals_mismatch in result.flags


def test_an_uncapped_pin_percent_that_grew_is_held_for_a_manager() -> None:
    [result] = _push(_bill("T-2111-3", None))
    assert result.outcome is PushOutcome.applied
    assert SyncFlag.permission_missing in result.flags


def test_an_uncapped_pin_percent_that_did_not_grow_is_clean() -> None:
    [result] = _push(_bill("T-2111-4", None, later=0))
    assert result.outcome is PushOutcome.applied
    assert result.flags == []
