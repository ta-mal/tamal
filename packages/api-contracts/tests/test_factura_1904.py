"""#1904 (v0.231.0, proposed, "pide-factura"): the rules a waiter's tablet and the server share to
judge an RFC, an email and a postal code for a factura request. The server only FLAGS with them.
`rfc_ok` takes the RFC as the tablet keeps it: trimmed and upper-case (the caller normalises)."""

import datetime as dt
from uuid import uuid4

import pytest
from pydantic import ValidationError

from tamal_contracts.factura import (
    GENERIC_RFCS,
    TAX_REGIMES,
    FacturaFlag,
    FacturaRequestAck,
    FacturaRequestIn,
    email_ok,
    postal_code_ok,
    rfc_ok,
)

NOW = dt.datetime(2026, 12, 28, 14, 5, tzinfo=dt.UTC)


@pytest.mark.parametrize(
    "rfc",
    [
        "TACO900101AB1",  # persona fisica, 13
        "EKU9003173C9",  # persona moral, 12 (SAT's published test RFC)
        "XAXX010101000",
        "XEXX010101000",
        "Ñ&AB900101AB1",  # Ñ and & allowed in the letters
        "TAC900101AB1",  # 3 letters + 6 digits + 3
        "TACO991231ZZ9",  # last month and day
    ],
)
def test_a_valid_rfc_passes(rfc: str) -> None:
    assert rfc_ok(rfc)


@pytest.mark.parametrize(
    "rfc",
    [
        "",
        "TACO900101AB",  # 12 chars but 4 letters: a persona fisica is 13
        "TAC900101AB12",  # 13 chars with 3 letters
        "TACO901301AB1",  # month 13
        "TACO900001AB1",  # month 00
        "TACO900132AB1",  # day 32
        "TACO900100AB1",  # day 00
        "TACO9001AB1AB",  # digits misplaced
        "taco900101ab1",  # lower case: the caller upper-cases first
        " TACO900101AB1",  # not trimmed: the caller trims
        "TACO900101AB1X",  # 14
        "TA0O900101AB1",  # digit among the letters
        "TACO900101AB-",  # bad homoclave
        "TACO\u0660\u0661\u0662\u0663\u0664\u0665AB1",  # non-ASCII digits
    ],
)
def test_an_invalid_rfc_fails(rfc: str) -> None:
    assert not rfc_ok(rfc)


def test_the_generic_rfcs_are_the_two_sat_ones_and_both_are_valid() -> None:
    assert {"XAXX010101000", "XEXX010101000"} == GENERIC_RFCS
    assert all(rfc_ok(rfc) for rfc in GENERIC_RFCS)


@pytest.mark.parametrize("email", ["a@b.mx", "ana.lopez@correo.example.mx", "a+b@sub.d.example"])
def test_a_valid_email_passes(email: str) -> None:
    assert email_ok(email)


@pytest.mark.parametrize(
    "email",
    [
        "",
        "ana",
        "ana@",
        "@correo.mx",
        "ana@correo",
        "ana @correo.mx",
        "a@b@c.mx",
        "a@b.mx x",
        f"a@{'b' * 250}.mx",
    ],
)
def test_an_invalid_email_fails(email: str) -> None:
    assert not email_ok(email)


@pytest.mark.parametrize("code", ["44100", "01000"])
def test_a_postal_code_is_five_digits(code: str) -> None:
    assert postal_code_ok(code)


@pytest.mark.parametrize("code", ["", "4410", "441000", "4410a", "4410\u0660"])
def test_anything_else_is_not_a_postal_code(code: str) -> None:
    assert not postal_code_ok(code)


def test_the_tax_regimes_are_the_nine_the_form_offers() -> None:
    assert set(TAX_REGIMES) == {
        "601", "603", "605", "606", "612", "616", "621", "625", "626"
    }  # fmt: skip
    assert all(label for label in TAX_REGIMES.values())


def _body(**changes: object) -> dict[str, object]:
    return {
        "order_id": str(uuid4()),
        "rfc": "TACO900101AB1",
        "email": "ana@correo.example",
        "requested_at": NOW.isoformat(),
        "requested_by": str(uuid4()),
    } | changes


def test_only_lengths_are_refused_never_the_format() -> None:
    # a wrong RFC, email and postal code are well formed bodies: the server flags them
    assert FacturaRequestIn.model_validate(_body(rfc="nope", email="nope", postal_code="x"))
    for bad in ({"rfc": ""}, {"rfc": "X" * 21}, {"email": ""}, {"email": "a" * 255}):
        with pytest.raises(ValidationError):
            FacturaRequestIn.model_validate(_body(**bad))
    with pytest.raises(ValidationError):
        FacturaRequestIn.model_validate(_body(name="n" * 255))
    with pytest.raises(ValidationError):
        FacturaRequestIn.model_validate(_body(postal_code="1" * 11))
    with pytest.raises(ValidationError):
        FacturaRequestIn.model_validate(_body(tax_regime="6" * 11))
    with pytest.raises(ValidationError):  # a request time with no offset
        FacturaRequestIn.model_validate(_body(requested_at="2026-12-28T14:05:00"))


def test_the_ack_has_no_place_for_personal_data() -> None:
    ack = FacturaRequestAck(id=uuid4(), outcome="applied", flags=[FacturaFlag.rfc_invalid])
    assert set(ack.model_dump()) == {"id", "outcome", "flags"}
