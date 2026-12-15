"""#862: the server never keeps a card number or a CLABE in a payment's reference.

The tablet refuses one (`apps/app/src/local/paymentDocs.ts`), but an old or changed client can
sync any text, and a stray number next to a card number hides it from the tablet's check (it
tests the whole run of digit words, so "99 4242 4242 4242 4242" is 18 digits that fail both
tests). The sale is stored either way: the digits are masked, at most the last four stay, and
the order is flagged `reference_redacted`."""

import logging

import pytest
from pos_documents import CTX, line, order, payment

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.references import redact_order_references, redact_reference

CARD = "4242424242424242"  # a test Visa: 16 digits, Luhn
AMEX = "378282246310005"  # 15 digits, Luhn
NOT_LUHN = "4242424242424241"


def clabe(body: str = "01218000118359271") -> str:
    """A CLABE: 17 digits and the check digit (weights 3, 7, 1), written here on its own."""
    total = sum(int(d) * (3, 7, 1)[i % 3] % 10 for i, d in enumerate(body))
    return body + str((10 - total % 10) % 10)


def spaced(digits: str, size: int = 4) -> str:
    return " ".join(digits[i : i + size] for i in range(0, len(digits), size))


def masked(text: str, method: str = "transfer") -> str:
    return redact_reference(p.PaymentMethod(method), text)


@pytest.mark.parametrize(
    "text",
    [
        CARD,
        spaced(CARD),
        "-".join(spaced(CARD).split()),
        f"A {spaced(CARD)}",
        f"Visa {spaced(CARD)} ok",
        spaced(AMEX, 5),
        "3782 822463 10005",
        clabe(),
        spaced(clabe(), 3),
        "".join(chr(0xFF10 + int(d)) for d in CARD),  # full-width digits
        ".".join(spaced(CARD).split()),
    ],
)
def test_a_card_number_or_clabe_is_masked_whatever_the_separators(text: str) -> None:
    out = masked(text)
    assert out != text
    assert len(out) == len(text)
    digits = [c for c in out if c.isdigit()]
    assert len(digits) <= 4


def test_the_last_four_stay_and_the_rest_is_stars() -> None:
    assert masked(CARD) == "************4242"
    assert masked(spaced(CARD)) == "**** **** **** 4242"
    assert masked(f"A {spaced(CARD)}") == "A **** **** **** 4242"


@pytest.mark.parametrize("stray", ["99", "7", "123456"])
def test_a_stray_number_next_to_a_card_number_does_not_hide_it(stray: str) -> None:
    """The tablet tests the digits of the whole run, so a neighbour made the run fail Luhn."""
    for text in (
        f"{stray} {spaced(CARD)}",
        f"{spaced(CARD)} {stray}",
        f"{stray}-{spaced(CARD)}-{stray}",
    ):
        out = masked(text)
        assert CARD[:12] not in out.replace(" ", "").replace("-", ""), text
    # glued to the number it is one word of 18 digits: a transfer cannot tell it from a numeric
    # key (#867, proposed), any other method masks every run of 16 digits or more
    for text in (f"{stray}{CARD}", f"{CARD}{stray}"):
        out = masked(text, "card")
        assert len([c for c in out if c.isdigit()]) <= 4, text


def test_a_stray_next_to_a_clabe_does_not_hide_it() -> None:
    number = clabe()
    for text in (f"55 {number}", f"{number} 55", f"1 {spaced(number, 6)}"):
        out = masked(text)
        assert number[:14] not in out.replace(" ", ""), text


def test_a_valid_number_of_13_to_15_digits_is_found_by_its_words() -> None:
    """Under 16 digits a run is tested whole and by its whole words (a stray word beside it)."""
    assert masked(f"5 {spaced(AMEX, 5)}") != f"5 {spaced(AMEX, 5)}"
    out = masked(f"77 {spaced(AMEX, 5)}")
    assert AMEX[:11] not in out.replace(" ", "")


@pytest.mark.parametrize(
    "text",
    [
        "MBAN01002312140012",  # a tracking key: letters inside, never tested
        "SPEI 123456",
        "Vale 123",
        "4242 4242 4242 424x",  # a word with a letter ends the run: no number in it
        "12345 678901",  # 11 digits
        "",
    ],
)
def test_a_clean_transfer_reference_is_left_alone(text: str) -> None:
    assert masked(text) == text


def test_a_transfer_key_of_only_digits_is_kept_unless_it_is_a_valid_number() -> None:
    """#867: numeric SPEI tracking keys exist; a transfer is masked only for a Luhn card number or
    a CLABE (the tablet agrees: `transferReference`)."""
    for text in (NOT_LUHN, spaced(NOT_LUHN), "1234567890123456789012", "12345678901234567890"):
        assert masked(text) == text, text
    assert masked(CARD) == "************4242"


def test_any_other_method_masks_a_run_of_16_digits_valid_or_not() -> None:
    assert masked(NOT_LUHN, "card") == "************4241"
    assert masked(spaced(NOT_LUHN), "other") == "**** **** **** 4241"


def test_other_and_card_references_hold_no_13_digits_at_all() -> None:
    """The tablet refuses 13 digits or more in a card or other reference, wherever they are."""
    text = "A1 B2 C3 D4 E5 F6 G7 H8 I9 J0 K1 L2 M3"
    for method in ("other", "card", "cash", "voucher"):
        out = masked(text, method)
        assert out == "A* B* C* D* E* F* G* H* I* J0 K1 L2 M3", method
    # ... while a transfer keeps them: words with letters in them are a key, not a number
    assert masked(text, "transfer") == text


def test_other_keeps_a_voucher_number_that_is_short() -> None:
    assert masked("Vale 123456", "other") == "Vale 123456"
    assert masked("Vale 4242", "card") == "Vale 4242"


def test_redacting_twice_changes_nothing_more() -> None:
    for text in (CARD, spaced(CARD), f"99 {spaced(CARD)}", clabe(), "Vale 123"):
        once = masked(text)
        assert masked(once) == once


# The order: stored masked, flagged, never logged --------------------------------------------------


def _paid(reference: str | None, *, method: str = "transfer") -> p.Order:
    pay = payment(1, 12000, method=method).model_copy(update={"reference": reference})
    return order([line(1, 12000)], payments=[pay])


def test_an_order_pushed_with_a_card_number_is_stored_masked_and_flagged() -> None:
    merged = merge_order(None, _paid(spaced(CARD)), CTX)
    assert merged.document is not None
    assert merged.document.payments[0].reference == "**** **** **** 4242"
    assert SyncFlag.reference_redacted in merged.result.flags
    assert SyncFlag.reference_redacted in merged.document.flags
    assert CARD not in merged.document.model_dump_json() + merged.result.model_dump_json()


def test_the_stray_neighbour_is_masked_in_the_stored_order() -> None:
    merged = merge_order(None, _paid(f"99 {spaced(CARD)}"), CTX)
    assert merged.document is not None
    stored = merged.document.payments[0].reference or ""
    assert CARD[:12] not in stored.replace(" ", "")
    assert SyncFlag.reference_redacted in merged.result.flags


def test_a_clean_reference_is_stored_as_sent_with_no_flag() -> None:
    merged = merge_order(None, _paid("MBAN01002312140012"), CTX)
    assert merged.document is not None
    assert merged.document.payments[0].reference == "MBAN01002312140012"
    assert SyncFlag.reference_redacted not in merged.result.flags
    assert merge_order(None, _paid(None), CTX).result.flags == []


def test_a_number_the_server_already_holds_is_masked_on_the_next_push() -> None:
    """A document stored before this rule: the next push that touches it masks it."""
    kept = _paid(spaced(CARD))
    pushed = _paid("**** **** **** 4242")
    merged = merge_order(kept, pushed, CTX)
    assert merged.changed
    assert merged.document is not None
    assert merged.document.payments[0].reference == "**** **** **** 4242"
    assert SyncFlag.reference_redacted in merged.result.flags


def test_a_device_sending_the_number_again_changes_nothing_after_the_first_time() -> None:
    first = merge_order(None, _paid(spaced(CARD)), CTX)
    assert first.document is not None
    again = merge_order(first.document, _paid(spaced(CARD)), CTX)
    assert not again.changed
    assert SyncFlag.reference_redacted in again.result.flags


def test_the_flag_stays_when_the_order_changes_later() -> None:
    first = merge_order(None, _paid(spaced(CARD)), CTX)
    assert first.document is not None
    later = first.document.model_copy(
        update={"note": "mesa 4", "updated_at": first.document.updated_at}
    )
    pushed = _paid("**** **** **** 4242").model_copy(
        update={"note": "mesa 4", "updated_at": later.updated_at.replace(microsecond=7)}
    )
    done = merge_order(first.document, pushed, CTX)
    assert SyncFlag.reference_redacted in done.result.flags


def test_redact_order_references_says_whether_it_changed_anything() -> None:
    clean = _paid("Vale 123")
    same, hit = redact_order_references(clean)
    assert (same, hit) == (clean, False)
    out, hit = redact_order_references(_paid(CARD))
    assert hit and out.payments[0].reference == "************4242"


def test_the_raw_value_is_never_logged(caplog: pytest.LogCaptureFixture) -> None:
    with caplog.at_level(logging.DEBUG):
        merge_order(None, _paid(spaced(CARD)), CTX)
        masked(spaced(CARD))
    assert CARD[:8] not in caplog.text
    assert "4242 4242" not in caplog.text
