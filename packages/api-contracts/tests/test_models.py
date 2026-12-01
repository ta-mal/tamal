"""Wire rules and the shape checks the models enforce."""

import datetime as dt
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pytest
from build_vectors import DEVICE, SHIFT, STAFF, T0, check, disc, line, order, pay
from pydantic import BaseModel, TypeAdapter, ValidationError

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


def test_checks_have_unique_numbers_and_one_is_in_the_split() -> None:
    with pytest.raises(ValidationError, match="duplicate check seq"):
        order([line(1, 1000)], checks=[check(1), check(2).model_copy(update={"seq": 1})])
    outside = check(2).model_copy(update={"in_split": False})
    order([line(1, 1000)], checks=[check(1), outside])
    with pytest.raises(ValidationError, match="in_split"):
        order([line(1, 1000, check_n=2)], checks=[outside])
    with pytest.raises(ValidationError, match="at least two checks"):
        order([line(1, 1000)], checks=[check(1, (1, 2))], split="equal")


def test_a_closed_or_cancelled_order_says_when() -> None:
    draft = order([line(1, 1000)])
    for status, instant in (("closed", "closed_at"), ("cancelled", "cancelled_at")):
        document = draft.model_dump() | {"status": status}
        with pytest.raises(ValidationError, match=instant):
            p.Order.model_validate(document)
        assert p.Order.model_validate(document | {instant: T0}).status == status
    # a reopened order may keep the instant of its earlier close
    p.Order.model_validate(draft.model_dump() | {"closed_at": T0, "reopen_count": 1})


@pytest.mark.parametrize("blank", ["", " ", "\t\n", "\u00a0\u3000"])
def test_blank_text_is_refused_where_the_pos_tables_refuse_it(blank: str) -> None:
    """Every text column of the POS tables has a not-blank check. A push that passes the
    contract must be storable, so the same text is refused here."""
    document = order([line(1, 1000, mods=(500,))], payments=[pay(1, 1, "card", 500)]).model_dump()
    places: list[tuple[str | int, ...]] = [
        ("folio",),
        ("table_label",),
        ("note",),
        ("checks", 0, "label"),
        ("lines", 0, "name"),
        ("lines", 0, "note"),
        ("lines", 0, "modifiers", 0, "name"),
        ("payments", 0, "reference"),
    ]
    for place in places:
        broken = p.Order.model_validate(document).model_dump()
        target: Any = broken
        for key in place[:-1]:
            target = target[key]
        target[place[-1]] = blank
        with pytest.raises(ValidationError):
            p.Order.model_validate(broken)
        target[place[-1]] = " ok "
        p.Order.model_validate(broken)
    facts: list[tuple[type[BaseModel], dict[str, Any]]] = [
        (p.LineVoid, dict(at=T0, by=STAFF, reason_code="x", was_prepared=False)),
        (p.PaymentReversal, dict(at=T0, by=STAFF, reason_code="x")),
        (p.Discount, dict(kind="courtesy", at=T0, by=STAFF, reason_code="x")),
        (p.OrderEvent, dict(id=UUID(int=1), kind="opened", at=T0, by=STAFF, device_id=DEVICE)),
        (p.ShiftClose, dict(at=T0, by=STAFF, counted_cash=0, expected_cash=0, difference=0)),
        (
            p.CashMovement,
            dict(
                id=UUID(int=1),
                shift_id=SHIFT,
                kind="cash_in",
                amount=5,
                reason_code="x",
                created_at=T0,
                created_by=STAFF,
                device_id=DEVICE,
            ),
        ),
    ]
    for model, fields in facts:
        model.model_validate(fields | {"note": "ok"})
        with pytest.raises(ValidationError):
            model.model_validate(fields | {"note": blank})


def test_the_clocks_of_an_order_start_empty() -> None:
    document = order([line(1, 1000)])
    assert document.changed_at == p.OrderChangedAt()
    assert document.lines[0].changed_at == p.LineChangedAt()
    assert set(p.OrderChangedAt.model_fields) == {
        "table",
        "guests",
        "assigned_to",
        "note",
        "channel",
        "discount",
        "split",
    }
    assert set(p.LineChangedAt.model_fields) == {"check", "discount"}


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
