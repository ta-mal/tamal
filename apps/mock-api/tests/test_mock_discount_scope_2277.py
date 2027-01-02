"""TM-2277 (ERMO, 2027-01-01, "descuento-grupo", waiter loop r155) in the mock: a coupon for 20 %
off the food, not the drinks. Mesa 5 rings a Gringa ($85.00), Tacos de bistec ($75.00) and a
Cerveza Corona ($45.00): $205.00. "Solo comida" takes $32.00 off; the beer keeps its price. The
mock's push holds the same rules as the real one: a waiter's discount with no manager is held
`permission_missing`, a beer said to be a dish `price_changed`, never refused. Several dishes
with one PIN keep a discount each, and a split and a dish refund after the coupon add up."""

import datetime as dt
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.catalog import MenuItem, MenuItemKind
from tamal_contracts.money import compute_order
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, PushResult, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED
from tamal_pos_core.dish_refund import refund_amount

client = TestClient(app)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
NONE = p.LineAmounts(gross=0, discount=0, net=0, tax=0)
GRINGA = next(m for m in demo.ITEM.values() if m.name == "Gringa de pastor")
TACOS = next(m for m in demo.ITEM.values() if m.name.startswith("Tacos de bistec"))
BEER = next(m for m in demo.ITEM.values() if m.name == "Cerveza Corona")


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


def _line(
    item: MenuItem, check: UUID, at: dt.datetime, *, kind: MenuItemKind | None = None
) -> p.OrderLine:
    return p.OrderLine(
        id=uuid4(),
        check_id=check,
        menu_item_id=item.id,
        name=item.name,
        kind=kind or item.kind,
        qty=Decimal(1),
        price=item.price,
        tax_rate=item.tax_rate,
        created_at=at,
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        amounts=NONE,
    )


def _off(at: dt.datetime, *, scope: p.DiscountScope | None, manager: bool = True) -> p.Discount:
    return p.Discount(
        kind=p.DiscountKind.percent,
        percent=Decimal(20),
        scope=scope,
        reason_code="promo",
        at=at,
        by=demo.ANA,
        authorized_by=demo.MARISOL if manager else None,
    )


def _mesa5(
    folio: str,
    *,
    scope: p.DiscountScope | None = p.DiscountScope.food,
    manager: bool = True,
    beer_kind: MenuItemKind | None = None,
    checks: int = 1,
) -> p.Order:
    now = dt.datetime.now(dt.UTC)
    opened = now - dt.timedelta(minutes=30)
    ids = [uuid4() for _ in range(checks)]
    last = ids[-1]
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio=folio,
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.open,
            split_mode=p.SplitMode.by_item if checks > 1 else p.SplitMode.none,
            opened_at=opened,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now - dt.timedelta(minutes=5),
            checks=[
                p.Check(id=c, seq=n, status=p.CheckStatus.open, totals=ZERO)
                for n, c in enumerate(ids, 1)
            ],
            lines=[
                _line(GRINGA, ids[0], opened),
                _line(TACOS, last, opened),
                _line(BEER, last, opened, kind=beer_kind),
            ],
            discount=_off(now - dt.timedelta(minutes=10), scope=scope, manager=manager),
            totals=ZERO,
        )
    )


def test_the_demo_menu_has_the_205_peso_table() -> None:
    assert (GRINGA.price, TACOS.price, BEER.price) == (8500, 7500, 4500)
    assert BEER.kind is MenuItemKind.drink and GRINGA.kind is MenuItemKind.dish


def test_solo_comida_skips_the_aguas_frescas() -> None:
    aguas = [m for m in demo.ITEM.values() if m.name.startswith("Agua de ")]
    assert {m.name for m in aguas} == {"Agua de horchata", "Agua de jamaica", "Agua de tamarindo"}
    assert all(m.kind is MenuItemKind.drink for m in aguas)
    bill = _mesa5("T-2277-9")
    check = bill.checks[0].id
    lines = [*bill.lines, *(_line(m, check, bill.opened_at) for m in aguas)]
    with_aguas = compute_order(bill.model_copy(update={"lines": lines}))
    assert with_aguas.totals.discount == 3200  # the gringa and the tacos only
    assert [x.amounts.discount for x in with_aguas.lines[3:]] == [0, 0, 0]


def test_twenty_percent_of_only_the_food_is_32_pesos_and_goes_through_clean() -> None:
    bill = _mesa5("T-2277-1")
    assert (bill.totals.discount, bill.totals.total) == (3200, 17300)
    [result] = _push(bill)
    assert result.outcome is PushOutcome.applied
    assert result.flags == []


def test_a_food_coupon_with_no_manager_is_held_never_refused() -> None:
    [result] = _push(_mesa5("T-2277-2", manager=False))
    assert result.outcome is PushOutcome.applied
    assert SyncFlag.permission_missing in result.flags


def test_a_beer_said_to_be_a_dish_is_held_never_refused() -> None:
    bill = _mesa5("T-2277-3", beer_kind=MenuItemKind.dish)
    assert bill.totals.discount == 4100  # the lie would take 20 % of the beer too
    [result] = _push(bill)
    assert result.outcome is PushOutcome.applied
    assert SyncFlag.price_changed in result.flags


def test_a_device_that_took_the_whole_bill_under_a_food_coupon_is_flagged() -> None:
    honest = _mesa5("T-2277-4")
    assert honest.discount is not None
    whole = compute_order(
        honest.model_copy(update={"discount": _off(honest.discount.at, scope=None)})
    )
    sent = whole.model_copy(update={"discount": honest.discount})  # food coupon, $41.00 off
    [result] = _push(sent)
    assert result.outcome is PushOutcome.applied
    assert SyncFlag.totals_mismatch in result.flags


def test_several_dishes_with_one_manager_each_keep_their_own_discount() -> None:
    bill = _mesa5("T-2277-5", scope=None)
    at = bill.opened_at + dt.timedelta(minutes=20)
    off = _off(at, scope=None)
    lines = [
        x.model_copy(update={"discount": off}) if x.kind is not MenuItemKind.drink else x
        for x in bill.lines
    ]
    multi = compute_order(bill.model_copy(update={"lines": lines, "discount": None}))
    assert [x.amounts.discount for x in multi.lines] == [1700, 1500, 0]
    [result] = _push(multi)
    assert result.outcome is PushOutcome.applied
    assert result.flags == []
    unsigned = [
        x.model_copy(update={"discount": _off(at, scope=None, manager=False)}) for x in lines[:2]
    ]
    loose = compute_order(multi.model_copy(update={"id": uuid4(), "folio": "T-2277-6",
                                                   "lines": [*unsigned, lines[2]]}))  # fmt: skip
    [held] = _push(loose)
    assert held.outcome is PushOutcome.applied
    assert SyncFlag.permission_missing in held.flags


def test_a_split_by_dish_after_a_food_coupon_adds_up() -> None:
    bill = _mesa5("T-2277-7", checks=2)
    first, second = sorted(bill.checks, key=lambda c: c.seq)
    assert (first.totals.total, second.totals.total) == (8500 - 1700, 7500 - 1500 + 4500)
    assert first.totals.total + second.totals.total == bill.totals.total == 17300
    [result] = _push(bill)
    assert result.outcome is PushOutcome.applied
    assert result.flags == []


def test_a_dish_refund_after_a_food_coupon_gives_back_what_each_dish_paid() -> None:
    state = PosState()
    base = demo.CLOSED_ORDER
    check = uuid4()
    at = base.opened_at
    beto = {"created_by": demo.BETO, "device_id": demo.DEVICE}
    lines = [_line(item, check, at).model_copy(update=beto) for item in (GRINGA, TACOS, BEER)]
    paid = p.Payment(
        id=uuid4(), check_id=check, shift_id=demo.SHIFT, method=p.PaymentMethod.cash,
        amount=17300, tip=0, tendered=17300, change=0, created_at=base.closed_at or at,
        created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    bill = compute_order(
        base.model_copy(
            update={
                "id": uuid4(), "folio": "T-2277-8", "split_mode": p.SplitMode.none,
                "checks": [p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
                "lines": lines, "payments": [paid], "events": [],
                "discount": _off(at, scope=p.DiscountScope.food).model_copy(
                    update={"by": demo.BETO}
                ),
            }
        )
    )  # fmt: skip
    assert bill.totals.due == 0
    assert refund_amount(bill, [(lines[0].id, Decimal(1))]) == 8500 - 1700
    assert refund_amount(bill, [(lines[2].id, Decimal(1))]) == 4500
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=at, orders=as_json([bill])
    )
    results = state.push(request, at, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    (stored,) = [r for r in results if r.id == bill.id]
    assert SyncFlag.totals_mismatch not in stored.flags
