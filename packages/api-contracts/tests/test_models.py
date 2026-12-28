"""Wire rules and the shape checks the models enforce."""

import datetime as dt
import inspect
from decimal import Decimal as D
from typing import Any
from uuid import UUID

import pytest
from build_vectors import DEVICE, SHIFT, STAFF, T0, check, disc, line, order, pay
from pydantic import BaseModel, TypeAdapter, ValidationError

from tamal_contracts import catalog, finance, identity, inventory, pin, pos, purchasing, sync
from tamal_contracts import pos as p
from tamal_contracts.common import Cents, ErrorCode, Page, Pct, Qty, Rate
from tamal_contracts.identity import Device, PairResponse, PinVerifier, ReceiptHeader
from tamal_contracts.inventory import CountLineInput, QtyInUnit
from tamal_contracts.permissions import (
    PIN_SESSION_EXCLUDED_PERMISSIONS,
    PIN_SESSION_HELD_WRITES,
    ROLE_PERMISSIONS,
    Permission,
    Role,
    permissions_of,
    pin_session_permissions,
)
from tamal_contracts.sync import (
    PosSnapshot,
    PullChanges,
    PullResponse,
    PushRequest,
    PushResponse,
    PushResult,
    as_json,
)

QTY = TypeAdapter(Qty)
RATE = TypeAdapter(Rate)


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


@pytest.mark.parametrize("bad", ["", "   ", "x" * 41])
def test_an_order_name_is_not_blank_and_at_most_40_characters(bad: str) -> None:
    """#1246: the name of a table-less order."""
    good = order([line(1, 1000)])
    assert p.Order.model_validate(good.model_dump(mode="json") | {"name": "Barra 2"}).name
    with pytest.raises(ValidationError):
        p.Order.model_validate(good.model_dump(mode="json") | {"name": bad})


def test_a_line_cannot_have_zero_quantity() -> None:
    with pytest.raises(ValidationError):
        line(1, 1000, "0")


@pytest.mark.parametrize("whole", ["2", "0", "100", "-1"])
def test_a_whole_json_number_is_not_a_decimal_either(whole: str) -> None:
    with pytest.raises(ValidationError, match="send decimals as strings"):
        QTY.validate_json(whole)


@pytest.mark.parametrize(
    ("field", "number"), [("qty", 2), ("qty", 1.5), ("tax_rate", 0), ("tax_rate", 0.16)]
)
def test_a_decimal_in_a_document_is_a_string(field: str, number: float) -> None:
    document = order([line(1, 1000)]).model_dump(mode="json")
    p.Order.model_validate(document)
    document["lines"][0][field] = number
    with pytest.raises(ValidationError, match="send decimals as strings"):
        p.Order.model_validate(document)
    discount = disc("percent", percent="10").model_dump(mode="json") | {"percent": 10}
    with pytest.raises(ValidationError, match="send decimals as strings"):
        p.Discount.model_validate(discount)


def test_a_tax_rate_is_from_0_to_9_9999() -> None:
    for good in ["0", "-0", "0.16", "0.1600", "9.9999"]:
        assert RATE.validate_python(good) >= 0
    for bad in ["-0.0001", "-0.5", "-1", "-9.9999", "10", "0.00001"]:
        with pytest.raises(ValidationError):
            RATE.validate_python(bad)
    with pytest.raises(ValidationError):
        line(1, 1000, rate="-1")


@pytest.mark.parametrize("place", ["modifier qty", "check seq"])
def test_a_count_is_a_whole_number_from_1_to_9999(place: str) -> None:
    def with_count(count: Any) -> dict[str, Any]:
        document = order([line(1, 1000, mods=(0,))]).model_dump(mode="json")
        if place == "modifier qty":
            document["lines"][0]["modifiers"][0]["qty"] = count
        else:
            document["checks"][0]["seq"] = count
        return document

    for good in (1, 2, 9999):
        p.Order.model_validate(with_count(good))
    for bad in (0, -1, 10000, 2**53, 2.0, 1.5, "2", True, None):
        with pytest.raises(ValidationError):
            p.Order.model_validate(with_count(bad))


def test_the_price_with_its_modifiers_is_an_amount_too() -> None:
    largest = 2**53 - 1
    line(1, largest)
    line(1, 0, mods=(-largest,))
    line(1, largest, mods=(-largest, -largest))
    for price, mods in [(largest, (1,)), (0, (-largest, -1)), (1, (largest,))]:
        with pytest.raises(ValidationError, match="within 2\\^53 - 1 centavos"):
            line(1, price, mods=mods)
    # more than once: 5,000 x 2 x 10^12 centavos is beyond it
    many = p.LineModifier(group_id=STAFF, option_id=STAFF, name="Mod", price_delta=2 * 10**12)
    document = order([line(1, 0)]).model_dump(mode="json")
    document["lines"][0]["modifiers"] = [many.model_dump(mode="json") | {"qty": 5000}]
    with pytest.raises(ValidationError, match="within 2\\^53 - 1 centavos"):
        p.Order.model_validate(document)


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


def test_unit_price_always_means_pesos_without_iva() -> None:
    # Wire rule 3. A price with IVA in centavos is `price`, as on the menu item.
    assert p.OrderLine.model_fields["price"].description == "With IVA, without modifiers."
    for module in (catalog, finance, identity, inventory, pos, purchasing, sync):
        for model in vars(module).values():
            if isinstance(model, type) and issubclass(model, BaseModel):
                field = model.model_fields.get("unit_price")
                assert field is None or field.annotation in (D, D | None), model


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
    # Arturo's case: 4 checks that each say "of 3"
    four = [check(n, (min(n, 3), 3)) for n in range(1, 5)]
    with pytest.raises(ValidationError, match="equal split"):
        order([line(1, 1000)], checks=four, split="equal")


def test_a_split_by_seat_needs_two_checks_in_the_split_and_no_equal_part() -> None:
    """#1289 (v0.75.0)."""
    order([line(1, 1000)], checks=[check(1), check(2)], split="by_seat")
    with pytest.raises(ValidationError, match="by_seat"):
        order([line(1, 1000)], checks=[check(1)], split="by_seat")
    outside = check(2).model_copy(update={"in_split": False})
    with pytest.raises(ValidationError, match="by_seat"):
        order([line(1, 1000)], checks=[check(1), outside], split="by_seat")
    with pytest.raises(ValidationError, match="equal_part"):
        order([line(1, 1000)], checks=[check(1, (1, 2)), check(2, (2, 2))], split="by_seat")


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
        "name",
        "channel",
        "discount",
        "pickup",
        "split",
    }
    assert set(p.LineChangedAt.model_fields) == {"check", "discount", "hold", "note"}


def test_the_whole_numbers_of_a_pos_document_stop_at_9999() -> None:
    """Seats, guests, equal parts, reopenings and bills counted are not money, and no
    restaurant comes near 9,999 of any of them. Like check numbers and modifier quantities,
    they are integers and nothing else."""
    document = order([line(1, 1000)]).model_dump()
    line_ = document["lines"][0]
    places: list[tuple[dict[str, Any], str, int]] = [
        (document, "guests", 1),
        (document, "reopen_count", 0),
        (line_, "seat", 1),
    ]
    for holder, name, least in places:
        for good in (least, 9999):
            holder[name] = good
            p.Order.model_validate(document)
        for bad in (least - 1, 10000, 2.0, "3", True):
            holder[name] = bad
            with pytest.raises(ValidationError):
                p.Order.model_validate(document)
        holder[name] = least
    p.EqualPart(part=9999, parts=9999)
    for part, parts in ((0, 2), (1, 1), (1, 10000), (10000, 10000), (3, 2)):
        with pytest.raises(ValidationError):
            p.EqualPart(part=part, parts=parts)
    p.DenominationCount(denomination=50000, count=0)
    p.DenominationCount(denomination=50000, count=9999)
    for bad in (-1, 10000, 1.0):
        with pytest.raises(ValidationError):
            p.DenominationCount.model_validate({"denomination": 50000, "count": bad})


def test_a_line_carries_whether_it_was_sold_by_weight() -> None:
    """TM-760: the line says kilos itself; a line without the fact (old devices) says nothing."""
    document = order([line(1, 1000)]).model_dump()
    assert document["lines"][0]["sold_by_weight"] is None
    del document["lines"][0]["sold_by_weight"]
    assert p.Order.model_validate(document).lines[0].sold_by_weight is None
    for sold in (True, False):
        document["lines"][0]["sold_by_weight"] = sold
        assert p.Order.model_validate(document).lines[0].sold_by_weight is sold
    for bad in ("maybe", 2, [True]):
        document["lines"][0]["sold_by_weight"] = bad
        with pytest.raises(ValidationError):
            p.Order.model_validate(document)


def test_a_line_carries_the_proof_a_manager_allowed_its_price() -> None:
    """#750 (proposed): a price under the dish's floor is allowed by a manager's PIN, typed for
    this line; the approval is a fact of the line, with the manager and the proof."""
    document = order([line(1, 1000)]).model_dump()
    assert document["lines"][0]["price_approval"] is None
    del document["lines"][0]["price_approval"]
    assert p.Order.model_validate(document).lines[0].price_approval is None
    proof = "A" * 42 + "A="
    approval = {"at": T0.isoformat(), "authorized_by": str(STAFF), "authorization_proof": proof}
    document["lines"][0]["price_approval"] = approval
    got = p.Order.model_validate(document).lines[0].price_approval
    assert got is not None and got.authorized_by == STAFF and got.authorization_proof == proof
    for bad in (
        {**approval, "authorized_by": None},
        {**approval, "authorization_proof": None},
        {**approval, "authorization_proof": "short"},
        {**approval, "at": None},
        {"at": approval["at"]},
        {**approval, "by": str(STAFF)},
    ):
        document["lines"][0]["price_approval"] = bad
        with pytest.raises(ValidationError):
            p.Order.model_validate(document)


def test_a_line_carries_the_short_name_it_was_sold_with() -> None:
    document = order([line(1, 1000)]).model_dump()
    assert document["lines"][0]["short_name"] is None
    document["lines"][0]["short_name"] = "PASTOR"
    assert p.Order.model_validate(document).lines[0].short_name == "PASTOR"
    for bad in ("", "  ", "x" * 25):
        document["lines"][0]["short_name"] = bad
        with pytest.raises(ValidationError):
            p.Order.model_validate(document)


def test_what_happens_to_a_ticket_is_an_order_event() -> None:
    for kind in ("print_failed", "print_rerouted", "reprinted"):
        event = p.OrderEvent(
            id=UUID(int=1),
            kind=p.OrderEventKind(kind),
            at=T0,
            by=STAFF,
            device_id=DEVICE,
            data={"ticket": "kitchen", "station_id": str(UUID(int=7))},
        )
        assert event.model_dump(mode="json")["kind"] == kind


def test_a_push_answers_no_cursor() -> None:
    """A device must never move its cursor with a push (section 5.5)."""
    assert "cursor" not in PushResponse.model_fields
    assert {"cursor", "has_more", "reset_required"} <= set(PullResponse.model_fields)
    assert {"shift_orders", "cash_movements"} <= set(PosSnapshot.model_fields)
    assert "location" in PullChanges.model_fields
    assert PullChanges().location is None


def test_a_receipt_header_has_a_trade_name_a_tax_regime_and_a_place_of_issue() -> None:
    header = ReceiptHeader(trade_name="El Güero", tax_regime="601", place_of_issue="44100")
    assert header.model_dump()["trade_name"] == "El Güero"
    assert ReceiptHeader().trade_name is None and ReceiptHeader().tax_regime is None
    with pytest.raises(ValidationError):
        ReceiptHeader(trade_name="x" * 121)
    # the regime is the SAT's code, the place a postal code: what an invoice will carry
    for bad in ("601 General de Ley", "60", "6011", "abc"):
        with pytest.raises(ValidationError):
            ReceiptHeader(tax_regime=bad)
    for bad in ("4410", "441000", "CP 44100"):
        with pytest.raises(ValidationError):
            ReceiptHeader(place_of_issue=bad)


def test_a_pin_verifier_says_its_digits_and_bounds_its_rounds() -> None:
    good = pin.make_verifier("4821", bytes(16), 100_000, bytes(32)).model_dump()
    assert good["algo"] == "pbkdf2-sha256+device-key" and good["digits"] == 4
    PinVerifier.model_validate(good | {"iterations": 5_000_000, "digits": 6})
    for bad in (
        {"iterations": 99_999},
        {"iterations": 5_000_001},
        {"digits": 3},
        {"digits": 7},
        {"hash_b64": "AAAA"},
        {"salt_b64": "AAAA"},
        {"algo": "pbkdf2-sha256"},
    ):
        with pytest.raises(ValidationError):
            PinVerifier.model_validate(good | bad)


def test_a_folio_prefix_is_capitals_and_digits() -> None:
    device: dict[str, Any] = dict(
        id=UUID(int=1),
        name="Caja",
        location_id=UUID(int=3),
        platform="android",
        app_version="0.1.0",
        paired_at=T0,
        paired_by=STAFF,
    )
    for good in ("A", "B2", "CAJA01"):
        assert Device.model_validate(device | {"folio_prefix": good}).folio_prefix == good
    for bad in ("", "a", "CAJA001", "A-1", "Ñ"):
        with pytest.raises(ValidationError):
            Device.model_validate(device | {"folio_prefix": bad})


def test_a_pin_session_may_not_change_who_can_do_what_or_see_the_money() -> None:
    manager = set(pin_session_permissions(Role.manager))
    assert manager == set(permissions_of(Role.manager)) - PIN_SESSION_HELD_WRITES - {
        Permission.staff_manage,
        Permission.devices_manage,
        Permission.sales_review,
        Permission.costing_read,
        Permission.purchasing_read,
    }
    owner = set(pin_session_permissions(Role.owner))
    assert owner == set(Permission) - PIN_SESSION_EXCLUDED_PERMISSIONS - PIN_SESSION_HELD_WRITES
    assert Permission.finance_read not in owner and Permission.settings_manage not in owner
    assert pin_session_permissions(Role.waiter) == permissions_of(Role.waiter)


def test_sales_review_is_for_owner_admin_manager_and_needs_an_account() -> None:
    """#344: clearing a held sale, acknowledging a gap and setting the start date have a
    permission of their own. Only the roles that may approve hold it; a PIN session never does."""
    holders = {role for role in Role if Permission.sales_review in ROLE_PERMISSIONS[role]}
    assert holders == {Role.owner, Role.admin, Role.manager}
    assert Permission.sales_review in PIN_SESSION_EXCLUDED_PERMISSIONS
    for role in Role:
        assert Permission.sales_review not in pin_session_permissions(role)
    assert Permission.reports_read in ROLE_PERMISSIONS[Role.support]  # support still reads


def test_a_pin_session_never_reads_what_dishes_cost() -> None:
    """#643 (proposed): dish costs and margins need the person's own account. A PIN session's
    token lasts 10 minutes on a shared tablet; whoever stands there could read them."""
    assert Permission.costing_read in PIN_SESSION_EXCLUDED_PERMISSIONS
    for role in Role:
        assert Permission.costing_read not in pin_session_permissions(role), role
    for role in (Role.owner, Role.admin, Role.manager, Role.support):
        assert Permission.costing_read in permissions_of(role), role  # the account keeps it


def test_what_v0_4_added_to_the_documents() -> None:
    document = order([line(1, 1000)]).model_dump()
    assert document["lines"][0]["replaces_line_id"] is None
    assert document["lines"][0]["superseded_by"] is None
    proof = "A" * 43 + "="
    void = p.LineVoid(
        at=T0,
        by=STAFF,
        authorized_by=STAFF,
        authorization_proof=proof,
        reason_code="x",
        was_prepared=False,
    )
    assert void.authorization_proof == proof
    for bad in ("", "A" * 44, "A" * 42 + "=", "not base64 at all, but forty-four chars long!!!!"):
        with pytest.raises(ValidationError):
            p.PinSession(id=UUID(int=1), staff_id=STAFF, device_id=DEVICE, started_at=T0, proof=bad)
    session = p.PinSession(
        id=UUID(int=1), staff_id=STAFF, device_id=DEVICE, started_at=T0, proof=proof
    )
    request = PushRequest(
        device_id=DEVICE, location_id=UUID(int=3), sent_at=T0, pin_sessions=as_json([session])
    )
    assert request.pin_sessions == [session.model_dump(mode="json")]  # checked one by one later
    assert {"identity_unverified", "sync_conflict"} <= {flag.value for flag in p.SyncFlag}
    assert {"code", "message"} <= set(PushResult.model_fields)
    assert "tenant" in PosSnapshot.model_fields
    assert {"tenant", "location", "verifier_key_b64"} <= set(PairResponse.model_fields)
    assert {
        "device_revoked",
        "session_expired",
        "pairing_code_invalid",
        "pairing_code_expired",
        "pairing_code_used",
        "payload_too_large",
        "rate_limited",
        "unavailable",
    } <= {code.value for code in ErrorCode}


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
    assert permissions_of(Role.waiter) == [
        Permission.catalog_read,
        Permission.pos_kitchen,
        Permission.pos_sell,
    ]


def test_who_sees_the_money() -> None:
    see_profit = {
        role for role, perms in ROLE_PERMISSIONS.items() if Permission.finance_read in perms
    }
    assert see_profit == {Role.owner, Role.admin}
    for role in (Role.waiter, Role.cashier, Role.kitchen, Role.support):
        assert Permission.pos_void not in ROLE_PERMISSIONS[role]
        assert Permission.pos_reopen not in ROLE_PERMISSIONS[role]
    assert Permission.pos_sell not in ROLE_PERMISSIONS[Role.support]


def test_a_menu_item_is_not_open_price_unless_marked() -> None:
    """#310: "precio abierto" items (market fish, the daily special) are sold at any price
    without `price_changed`; every other item is not, and an update leaves the mark alone."""
    item = {"id": str(UUID(int=1)), "name": "Pescado del día", "category_id": str(UUID(int=2)),
            "kind": "dish", "price": 38000, "tax_rate": "0.16", "version": 1}  # fmt: skip
    assert catalog.MenuItem.model_validate(item).open_price is False
    assert catalog.MenuItem.model_validate({**item, "open_price": True}).open_price is True
    create = {"name": "Pescado del día", "category_id": str(UUID(int=2)), "price": 38000}
    assert catalog.MenuItemCreate.model_validate(create).open_price is False
    assert catalog.MenuItemUpdate().open_price is None
    assert catalog.MenuItemUpdate(open_price=True).open_price is True
    # only who may change the menu sets it (`catalog.write`: owner, admin, manager)
    may = {r for r, perms in ROLE_PERMISSIONS.items() if Permission.catalog_write in perms}
    assert may == {Role.owner, Role.admin, Role.manager}


def test_the_open_price_texts_say_what_the_server_holds() -> None:
    """#750 (found in the review of #751): since #746 an open-price line is held
    (`price_changed`) for a price under 1 peso, a wrong option or a wrong tax rate; the
    contract texts must not still say it is never held or "at any price and quantity"."""
    text = catalog.MenuItem.model_fields["open_price"].description or ""
    assert "any price and quantity" not in text
    assert "1 peso" in text and "tax rate" in text and "option" in text
    flag = inspect.getsource(pos.SyncFlag)
    assert "unless its item is `open_price`" not in flag
    assert "1 peso" in flag


def test_a_menu_item_is_not_sold_by_weight_unless_marked() -> None:
    """#462: "Arrachera por kilo" is priced per kilo and sold in any quantity; an update leaves
    the mark alone."""
    item = {"id": str(UUID(int=1)), "name": "Arrachera por kilo", "category_id": str(UUID(int=2)),
            "kind": "dish", "price": 48000, "tax_rate": "0.16", "version": 1}  # fmt: skip
    assert catalog.MenuItem.model_validate(item).sold_by_weight is False
    assert catalog.MenuItem.model_validate({**item, "sold_by_weight": True}).sold_by_weight
    create = {"name": "Arrachera por kilo", "category_id": str(UUID(int=2)), "price": 48000}
    assert catalog.MenuItemCreate.model_validate(create).sold_by_weight is False
    assert catalog.MenuItemUpdate().sold_by_weight is None
    assert catalog.MenuItemUpdate(sold_by_weight=True).sold_by_weight is True


def test_a_menu_item_has_no_floor_price_unless_set() -> None:
    """#750 (proposed): `min_price` is the least an open-price line of the dish may be rung at, in
    integer centavos (per kilo when sold by weight); null: none set, the 1 peso floor stays."""
    item = {"id": str(UUID(int=1)), "name": "Pescado del día", "category_id": str(UUID(int=2)),
            "kind": "dish", "price": 0, "tax_rate": "0.16", "open_price": True,
            "version": 1}  # fmt: skip
    assert catalog.MenuItem.model_validate(item).min_price is None
    got = catalog.MenuItem.model_validate({**item, "min_price": 15000})
    assert got.model_dump(mode="json")["min_price"] == 15000
    assert catalog.MenuItemUpdate().min_price is None
    assert "min_price" not in catalog.MenuItemUpdate().model_fields_set
    assert catalog.MenuItemUpdate(min_price=None).model_fields_set == {"min_price"}
    create = {"name": "Pescado", "category_id": str(UUID(int=2)), "price": 0}
    assert catalog.MenuItemCreate.model_validate({**create, "min_price": 15000})
    for bad in (0, -1, "150.00", 1.5, 2**53):
        with pytest.raises(ValidationError):
            catalog.MenuItemUpdate.model_validate({"min_price": bad})


def test_a_menu_item_has_no_minimum_weight_unless_set() -> None:
    """#477 (proposed): `min_weight_kg` is the least a line of an item sold by weight may weigh;
    a decimal string from 0.001 (1 g) to 1000, null for none."""
    item = {"id": str(UUID(int=1)), "name": "Arrachera por kilo", "category_id": str(UUID(int=2)),
            "kind": "dish", "price": 48000, "tax_rate": "0.16", "version": 1}  # fmt: skip
    assert catalog.MenuItem.model_validate(item).min_weight_kg is None
    got = catalog.MenuItem.model_validate({**item, "min_weight_kg": "0.1"})
    assert got.min_weight_kg == D("0.1")
    assert got.model_dump(mode="json")["min_weight_kg"] == "0.1"
    assert catalog.MenuItemUpdate().min_weight_kg is None
    assert "min_weight_kg" not in catalog.MenuItemUpdate().model_fields_set
    assert catalog.MenuItemUpdate(min_weight_kg=None).model_fields_set == {"min_weight_kg"}
    create = {"name": "Arrachera por kilo", "category_id": str(UUID(int=2)), "price": 48000}
    assert catalog.MenuItemCreate.model_validate({**create, "min_weight_kg": "0.25"})
    for bad in ("0.0009", "0", "-1", "1000.1", 0.1):
        with pytest.raises(ValidationError):
            catalog.MenuItemUpdate.model_validate({"min_weight_kg": bad})


def test_a_food_cost_target_is_per_category_and_per_dish() -> None:
    """#1236: a category and a dish may carry a target; null clears, absent leaves; 0 to 100."""
    from tamal_contracts import finance

    assert catalog.MenuCategoryUpdate().model_fields_set == set()
    assert catalog.MenuCategoryUpdate(target_food_cost_pct=None).model_fields_set == {
        "target_food_cost_pct"
    }
    assert catalog.MenuItemUpdate(target_food_cost_pct=D("40")).target_food_cost_pct == 40
    assert catalog.MenuItemUpdate.model_validate({"target_food_cost_pct": "0"})
    for bad in ("101", "-1", "30.12345", "abc"):
        for model in (catalog.MenuCategoryUpdate, catalog.MenuItemUpdate):
            with pytest.raises(ValidationError):
                model.model_validate({"target_food_cost_pct": bad})
    category = catalog.MenuCategory(id=UUID(int=1), name="Bebidas", version=1)
    assert category.target_food_cost_pct is None
    assert "target_source" in finance.DishCost.model_fields
    with pytest.raises(ValidationError):
        finance.DishCost.model_validate(
            {"menu_item_id": str(UUID(int=1)), "name": "x", "price": 1, "price_net": 1,
             "target_food_cost_pct": "30", "target_source": "menu", "over_target": False,
             "confidence": "missing"}
        )  # fmt: skip
