"""Wire rules and the shape checks the models enforce."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pytest
from build_vectors import DEVICE, SHIFT, STAFF, T0, check, disc, line, order, pay
from pydantic import BaseModel, TypeAdapter, ValidationError

from tamal_contracts import catalog, finance, inventory, pos, purchasing, sync
from tamal_contracts import pos as p
from tamal_contracts.common import Cents, Page, Pct, Qty
from tamal_contracts.inventory import CountLineInput, QtyInUnit
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role, permissions_of

QTY = TypeAdapter(Qty)


def test_decimals_travel_as_strings() -> None:
    assert QTY.validate_json('"1.50"') == D("1.5")
    assert QTY.dump_json(D("1.50")) == b'"1.5"'
    assert QTY.dump_json(D("100")) == b'"100"'
    assert QTY.dump_json(D("0.000")) == b'"0"'
    assert QTY.json_schema()["type"] == "string"


@pytest.mark.parametrize("bad", ["1.5", "true", '"1e3"', '"abc"', '"1.1234567"', "null"])
def test_decimals_reject_floats_and_noise(bad: str) -> None:
    with pytest.raises(ValidationError):
        QTY.validate_json(bad)


def test_percent_keeps_its_scale() -> None:
    assert TypeAdapter(Pct).validate_python("34.1") == D("34.1")


@pytest.mark.parametrize("bad", ["12.5", '"1250"', "true"])
def test_money_is_integer_centavos_only(bad: str) -> None:
    with pytest.raises(ValidationError):
        TypeAdapter(Cents).validate_json(bad)


def test_unknown_fields_are_an_error() -> None:
    with pytest.raises(ValidationError):
        QtyInUnit.model_validate({"qty": "1", "unit": "kg", "extra": 1})


def test_page_is_generic() -> None:
    page = Page[QtyInUnit](items=[QtyInUnit(qty=D("1"), unit="kg")])
    assert page.model_dump(mode="json") == {
        "items": [{"qty": "1", "unit": "kg"}],
        "next_cursor": None,
    }


def test_discount_shape_follows_its_kind() -> None:
    disc("percent", percent="10")
    disc("amount", amount=500)
    disc("courtesy")
    for kind, percent, amount in [
        ("percent", None, 500),
        ("percent", "0", None),
        ("percent", "101", None),
        ("amount", "10", None),
        ("courtesy", "10", None),
        ("courtesy", None, 5),
    ]:
        with pytest.raises(ValidationError):
            disc(kind, percent=percent, amount=amount)


def test_a_line_cannot_have_zero_quantity() -> None:
    with pytest.raises(ValidationError):
        line(1, 1000, "0")


def test_cash_payment_must_add_up() -> None:
    assert pay(1, 1, "cash", 43000, tendered=50000).change == 7000
    with pytest.raises(ValidationError):
        p.Payment(
            id=UUID(int=1),
            check_id=UUID(int=1001),
            shift_id=SHIFT,
            method=p.PaymentMethod.cash,
            amount=43000,
            tendered=50000,
            change=1,
            created_at=T0,
            created_by=STAFF,
            device_id=DEVICE,
        )


def test_order_references_must_be_inside_the_order() -> None:
    with pytest.raises(ValidationError, match="check that is not in the order"):
        order([line(1, 1000, check_n=2)])
    with pytest.raises(ValidationError, match="equal_part"):
        order([line(1, 1000)], checks=[check(1), check(2)], split="equal")
    with pytest.raises(ValidationError, match="equal_part"):
        order([line(1, 1000)], checks=[check(1, (1, 2))])


def test_an_equal_split_numbers_its_checks_1_to_n() -> None:
    # The money rules divide by the number of checks, so `parts` must be that number and the
    # parts, in `seq` order, must be exactly 1..N: what the receipts print ("1 de 3").
    three = [check(1, (1, 3)), check(2, (2, 3)), check(3, (3, 3))]
    order([line(1, 1000)], checks=three, split="equal")
    for bad in [
        [check(1, (1, 3)), check(2, (2, 3)), check(3, (3, 3)), check(4, (3, 3))],  # 4 checks
        [check(1, (1, 3)), check(2, (1, 3)), check(3, (2, 3))],  # parts 1, 1, 2
        [check(1, (2, 3)), check(2, (1, 3)), check(3, (3, 3))],  # not in seq order
        [check(1, (1, 2)), check(2, (2, 2)), check(3, (2, 3))],  # parts disagree
    ]:
        with pytest.raises(ValidationError, match="equal split"):
            order([line(1, 1000)], checks=bad, split="equal")


def test_unit_price_always_means_pesos_without_iva() -> None:
    # Wire rule 3. A price with IVA in centavos is `price`, as on the menu item.
    assert p.OrderLine.model_fields["price"].description == "With IVA, without modifiers."
    for module in (catalog, finance, inventory, pos, purchasing, sync):
        for model in vars(module).values():
            if isinstance(model, type) and issubclass(model, BaseModel):
                field = model.model_fields.get("unit_price")
                assert field is None or field.annotation in (D, D | None), model


def test_a_correction_points_at_what_it_fixes() -> None:
    base: dict[str, Any] = dict(
        shift_id=SHIFT, reason_code="typo", created_at=T0, created_by=STAFF, device_id=DEVICE
    )
    p.CashMovement(id=UUID(int=1), kind=p.CashMovementKind.cash_out, amount=350000, **base)
    p.CashMovement(
        id=UUID(int=2),
        kind=p.CashMovementKind.correction,
        amount=315000,
        corrects_id=UUID(int=1),
        **base,
    )
    with pytest.raises(ValidationError):
        p.CashMovement(id=UUID(int=3), kind=p.CashMovementKind.correction, amount=315000, **base)
    with pytest.raises(ValidationError):
        p.CashMovement(id=UUID(int=4), kind=p.CashMovementKind.cash_out, amount=-5, **base)


def test_a_closed_shift_carries_its_count() -> None:
    base: dict[str, Any] = dict(
        id=UUID(int=1),
        location_id=UUID(int=3),
        device_id=DEVICE,
        business_date=dt.date(2026, 12, 1),
        opened_at=T0,
        opened_by=STAFF,
        opening_float=150000,
        updated_at=T0,
    )
    p.Shift(status=p.ShiftStatus.open, **base)
    with pytest.raises(ValidationError):
        p.Shift(status=p.ShiftStatus.closed, **base)


def test_counts_cannot_be_negative() -> None:
    with pytest.raises(ValidationError):
        CountLineInput(ingredient_id=UUID(int=1), entries=[QtyInUnit(qty=D("-1"), unit="kg")])


def test_every_role_has_a_permission_set() -> None:
    assert set(ROLE_PERMISSIONS) == set(Role)
    assert ROLE_PERMISSIONS[Role.owner] == frozenset(Permission)
    assert permissions_of(Role.waiter) == [Permission.catalog_read, Permission.pos_sell]


def test_who_sees_the_money() -> None:
    see_profit = {
        role for role, perms in ROLE_PERMISSIONS.items() if Permission.finance_read in perms
    }
    assert see_profit == {Role.owner, Role.admin}
    for role in (Role.waiter, Role.cashier, Role.kitchen, Role.support):
        assert Permission.pos_void not in ROLE_PERMISSIONS[role]
        assert Permission.pos_reopen not in ROLE_PERMISSIONS[role]
    assert Permission.pos_sell not in ROLE_PERMISSIONS[Role.support]
