"""#867: the notes of an order and of a cash movement never keep a card number or a CLABE either.

Free text is scanned like a transfer's reference: a group of whole digit words that is a valid card
number (13 to 19 digits, Luhn) or a CLABE (18 digits, check digit) has its digits masked, the last
four may stay. Nothing else in a note changes ("2 cervezas", a phone number, a long number that is
no card). The sale is never refused; the order or movement is flagged `reference_redacted`."""

import pytest
from pos_documents import CTX, cash, discount, event, line, order, payment, reversal, void

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_cash_movement, merge_order
from tamal_pos_core.references import (
    redact_cash_movement,
    redact_note,
    redact_order_texts,
    redact_reference,
)

CARD = "4242424242424242"
NOT_LUHN = "4242424242424241"


def spaced(digits: str, size: int = 4) -> str:
    return " ".join(digits[i : i + size] for i in range(0, len(digits), size))


def clabe(body: str = "01218000118359271") -> str:
    total = sum(int(d) * (3, 7, 1)[i % 3] % 10 for i, d in enumerate(body))
    return body + str((10 - total % 10) % 10)


def test_a_card_number_in_a_note_is_masked_and_the_words_stay() -> None:
    assert (
        redact_note(f"pagó con tarjeta {spaced(CARD)}, mesa 4")
        == "pagó con tarjeta **** **** **** 4242, mesa 4"
    )
    assert redact_note(f"tarjeta {CARD}") == "tarjeta ************4242"


def test_a_clabe_in_a_note_is_masked() -> None:
    number = clabe()
    out = redact_note(f"depositar a {number} gracias")
    assert out == f"depositar a {'*' * 14}{number[-4:]} gracias"


def test_a_stray_word_next_to_a_card_number_in_a_note_does_not_hide_it() -> None:
    out = redact_note(f"mesa 12 {spaced(CARD)}")
    assert out == "mesa 12 **** **** **** 4242"


@pytest.mark.parametrize(
    "text",
    [
        "2 cervezas sin hielo",
        "tel 3312345678",
        f"folio {NOT_LUHN}",  # 16 digits, no card: a note is not refused or masked for its length
        "cliente 12345678901234567890",  # 20 digits
        "alergia a las nueces",
    ],
)
def test_an_ordinary_note_is_left_alone(text: str) -> None:
    assert redact_note(text) == text


@pytest.mark.parametrize(
    "text",
    [
        f"tarjeta {spaced(CARD)}",
        "4242424242424242 100000003",  # what the mask leaves joins the next word into a number
        f"{CARD} 1 {CARD} 2 {NOT_LUHN}",
        "7 7 4242 4242 4242 4242 7 7 4242424242424242 5",
    ],
)
def test_redacting_twice_changes_nothing_more_whatever_the_rule(text: str) -> None:
    once = redact_note(text)
    assert redact_note(once) == once
    for method in p.PaymentMethod:
        first = redact_reference(method, text)
        assert redact_reference(method, first) == first, method


SAID = f"con la tarjeta {spaced(CARD)}"
HIDDEN = "con la tarjeta **** **** **** 4242"


def _full_of_notes() -> p.Order:
    noted_line = line(1, 12000).model_copy(
        update={
            "note": SAID,
            "discount": discount().model_copy(update={"note": SAID}),
            "void": void().model_copy(update={"note": SAID}),
        }
    )
    paid = payment(1, 12000).model_copy(
        update={"reversal": reversal().model_copy(update={"note": SAID})}
    )
    return order(
        [noted_line],
        payments=[paid],
        events=[event(1).model_copy(update={"note": SAID})],
        note=SAID,
        discount=discount().model_copy(update={"note": SAID}),
    )


def test_every_free_text_of_an_order_is_masked() -> None:
    out, hit = redact_order_texts(_full_of_notes())
    assert hit
    assert out.note == HIDDEN
    assert out.discount is not None and out.discount.note == HIDDEN
    assert out.lines[0].note == HIDDEN
    assert out.lines[0].discount is not None and out.lines[0].discount.note == HIDDEN
    assert out.lines[0].void is not None and out.lines[0].void.note == HIDDEN
    assert out.payments[0].reversal is not None and out.payments[0].reversal.note == HIDDEN
    assert out.events[0].note == HIDDEN
    assert CARD not in out.model_dump_json().replace(" ", "")


def test_an_order_with_no_card_number_is_returned_as_it_is() -> None:
    clean = order([line(1, 12000).model_copy(update={"note": "sin cebolla"})], note="mesa 4")
    same, hit = redact_order_texts(clean)
    assert (same, hit) == (clean, False)


def test_a_pushed_order_is_stored_with_its_notes_masked_and_flagged() -> None:
    merged = merge_order(None, _full_of_notes(), CTX)
    assert merged.document is not None
    assert SyncFlag.reference_redacted in merged.result.flags
    assert SyncFlag.reference_redacted in merged.document.flags
    assert CARD not in merged.document.model_dump_json().replace(" ", "")
    assert merged.document.note == HIDDEN


def test_a_note_the_server_already_holds_is_masked_on_the_next_push() -> None:
    kept = order([line(1, 12000)], note=SAID)
    pushed = order([line(1, 12000)], note=HIDDEN)
    merged = merge_order(kept, pushed, CTX)
    assert merged.changed
    assert merged.document is not None and merged.document.note == HIDDEN
    assert SyncFlag.reference_redacted in merged.result.flags


def test_a_cash_movement_note_is_masked_and_flagged() -> None:
    movement = cash(1).model_copy(update={"note": SAID})
    out, hit = redact_cash_movement(movement)
    assert hit and out.note == HIDDEN
    merged = merge_cash_movement(None, movement, CTX)
    assert merged.document is not None and merged.document.note == HIDDEN
    assert SyncFlag.reference_redacted in merged.result.flags
    assert SyncFlag.reference_redacted in merged.document.flags


def test_a_clean_cash_movement_is_stored_as_sent() -> None:
    movement = cash(1).model_copy(update={"note": "propina del repartidor"})
    merged = merge_cash_movement(None, movement, CTX)
    assert merged.document is not None and merged.document.note == "propina del repartidor"
    assert SyncFlag.reference_redacted not in merged.result.flags
