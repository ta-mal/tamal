"""#912 (leftovers of #867): the labels and event data of an order and every text of a shift are
masked too, and the tablet's masking (`apps/app/src/local/redactText.ts`) gives the same answers
as `redact_note` on the shared vectors."""

import json
from pathlib import Path
from uuid import UUID

from pos_documents import (
    CASHIER,
    CTX,
    LOC,
    MANAGER,
    at,
    check,
    event,
    line,
    order,
    shift,
    shift_close,
)

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_shift
from tamal_pos_core.references import (
    _json_texts,
    _kept_as_is,
    _number_text,
    redact_note,
    redact_order_texts,
    redact_reference,
    redact_shift_texts,
)

CARD = "4242 4242 4242 4242"
SAID = f"tarjeta {CARD}"
HIDDEN = "tarjeta **** **** **** 4242"
VECTORS = Path(__file__).parent / "vectors" / "note_redaction.json"


def test_the_shared_vectors_are_what_redact_note_gives() -> None:
    for text, expected in json.loads(VECTORS.read_text(encoding="utf-8"))["cases"]:
        assert redact_note(text) == expected, text


def test_the_shared_script_vectors_are_what_the_python_rules_give() -> None:
    for method, text, expected in json.loads(VECTORS.read_text(encoding="utf-8"))["script_cases"]:
        got = (
            redact_note(text)
            if method == "note"
            else redact_reference(p.PaymentMethod(method), text)
        )
        assert got == expected, (method, text)


def test_the_shared_data_vectors_are_what_the_event_data_rule_gives() -> None:
    for data, expected in json.loads(VECTORS.read_text(encoding="utf-8"))["data_cases"]:
        assert _json_texts(data)[0] == expected, data


def test_a_number_is_written_as_the_tablet_writes_it() -> None:
    """#939: Python's `repr` and JavaScript's `String` differ for small and large floats, so a
    number the tablet masks was kept raw by the server (and the other way round)."""
    for value, text in (
        (3.78282246310005e-05, "0.0000378282246310005"),
        (0.000001, "0.000001"),
        (1e-7, "1e-7"),
        (1.5e-7, "1.5e-7"),
        (123456789.125, "123456789.125"),
        (1e21, "1e+21"),
        (1.5e21, "1.5e+21"),
        (123456789012345680000.0, "123456789012345680000"),
        (4111111111111111111.0, "4111111111111111000"),
        (4111111111111111111, "4111111111111111000"),
        (-3.5, "-3.5"),
        (42.0, "42"),
        (42, "42"),
        (0.0, "0"),
    ):
        assert _number_text(value) == text, value


def test_a_whole_number_above_2_to_the_53_is_masked_by_its_length() -> None:
    """#939: `4111111111111111111.0` is stored as `4.111111111111111e+18`, which still shows 16
    digits, so no digit of such a number is kept as it is."""
    for value in (4111111111111111111.0, 4111111111111111111, 12345678901234567890):
        out, hit = _json_texts({"n": value})
        assert hit and isinstance(out, dict) and "*" in str(out["n"]), value
    assert _json_texts({"n": 9007199254740991}) == ({"n": 9007199254740991}, False)


def test_a_huge_whole_number_is_masked_by_its_own_digits() -> None:
    """Security review round 3 of #940: Python keeps every digit of an int, so the rounded text
    a tablet would read says nothing about what is stored."""
    for value in (10000000000000000000000004242424242424242, 4111111111111111111):
        out, hit = _json_texts({"n": value})
        assert hit and isinstance(out, dict)
        assert out["n"] == "*" * (len(str(value)) - 4) + str(value)[-4:]


def test_a_number_written_with_an_exponent_is_masked_by_its_length() -> None:
    """Security review of #940: `4.242424242424242e-7` is one word with an `e`, so no rule of a
    note sees its digits."""
    out, hit = _json_texts({"n": 4.242424242424242e-7})
    assert hit and out == {"n": "*.************242e-7"}
    assert _json_texts({"n": 1.5e-7}) == ({"n": 1.5e-7}, False)


def test_a_moment_is_kept_only_when_it_is_a_real_date() -> None:
    for text in (
        "2026-12-15T10:99:99.999999992",
        "2026-02-30T10:42:22.222222222",
        "2027-02-29T10:42:22.222222222",
        "2026-13-01T10:42:22.222222222",
        "2026-12-15T24:42:22.222222222",
        "2026-12-15T10:42:22.222222222+25:00",
        "4242-42-42T42:42:42.424242424Z",
    ):
        assert not _kept_as_is(text), text
    for text in (
        "2028-02-29T23:59:59.999999999+05:30",
        "2026-12-15T10:00:00Z",
        "2026-12-15T10:00",
        "0000-01-01T00:00:00Z",
    ):
        assert _kept_as_is(text), text


def _labelled() -> p.Order:
    modifier = p.LineModifier(group_id=UUID(int=70), option_id=UUID(int=71), name=SAID)
    labelled_line = line(1, 12000).model_copy(update={"modifiers": [modifier]})
    data = {
        "printer": SAID,
        "line_id": str(UUID(int=4242424242424242)),
        "amount": 4242424242424242,
        "nested": {"where": [SAID, 7]},
    }
    return order(
        [labelled_line],
        checks=[check(1, label=SAID)],
        events=[event(1).model_copy(update={"data": data})],
        table_label=SAID,
    )


def test_table_check_and_modifier_labels_and_event_data_are_masked() -> None:
    out, hit = redact_order_texts(_labelled())
    assert hit
    assert out.table_label == HIDDEN
    assert out.checks[0].label == HIDDEN
    assert out.lines[0].modifiers[0].name == HIDDEN
    data = out.events[0].data
    assert data["printer"] == HIDDEN
    assert data["nested"] == {"where": [HIDDEN, 7]}
    assert data["amount"] == "************4242"  # a whole number that is a card is written as text
    assert data["line_id"] == str(UUID(int=4242424242424242))  # an id is no text
    assert "4242 4242 4242 4242" not in out.model_dump_json()


def test_the_name_of_an_order_is_masked_like_any_typed_text() -> None:
    """#1246: a name is typed by staff, so a card number in it is masked."""
    out, hit = redact_order_texts(order([line(1, 12000)], name=SAID))
    assert hit and out.name == HIDDEN
    assert "4242 4242 4242 4242" not in out.model_dump_json()
    same, hit = redact_order_texts(order([line(1, 12000)], name="Barra 2"))
    assert not hit and same.name == "Barra 2"


def test_the_name_of_an_off_menu_line_is_masked_like_a_note() -> None:
    """#1930: a line's name is typed by the waiter (a dish not on the menu)."""
    typed = line(1, 12000).model_copy(update={"name": "Pastel 4242 4242 4242 4242"})
    out, hit = redact_order_texts(order([typed]))
    assert hit and out.lines[0].name == "Pastel **** **** **** 4242"
    assert "4242 4242 4242 4242" not in out.model_dump_json()
    plain = line(1, 12000).model_copy(update={"name": "Quesadillas de flor"})
    same, hit = redact_order_texts(order([plain]))
    assert not hit and same.lines[0].name == "Quesadillas de flor"


def test_an_order_with_clean_labels_is_returned_as_it_is() -> None:
    clean = order(
        [line(1, 12000)],
        checks=[check(1, label="Cuenta de Ana")],
        events=[event(1).model_copy(update={"data": {"printer": "Cocina", "copies": 2}})],
        table_label="Mesa 4",
    )
    same, hit = redact_order_texts(clean)
    assert (same, hit) == (clean, False)


def _closed(text: str = SAID) -> p.Shift:
    close = shift_close().model_copy(update={"note": text, "recount_reason": text})
    return shift(1, close=close)


def test_every_text_of_a_shift_is_masked() -> None:
    close = _closed().close
    assert close is not None
    kept = p.ShiftReceived(device_id=UUID(int=20), received_at=at(5), close=close)
    held = _closed().model_copy(
        update={
            "received": [kept],
            "recount": kept,
            "resolution": p.ShiftResolution(
                at=at(6),
                by=MANAGER,
                opening_float=150000,
                counted_cash=150000,
                reason=SAID,
                reason_by=MANAGER,
            ),
        }
    )
    out, hit = redact_shift_texts(held)
    assert hit
    assert out.close is not None
    assert (out.close.note, out.close.recount_reason) == (HIDDEN, HIDDEN)
    assert out.received[0].close is not None and out.received[0].close.note == HIDDEN
    assert out.received[0].close.recount_reason == HIDDEN
    assert out.recount is not None and out.recount.close is not None
    assert out.recount.close.note == HIDDEN
    assert out.resolution is not None and out.resolution.reason == HIDDEN
    assert "4242 4242 4242 4242" not in out.model_dump_json()


def test_a_shift_with_no_card_number_is_returned_as_it_is() -> None:
    same, hit = redact_shift_texts(_closed("faltaron 20 pesos"))
    assert not hit and same == _closed("faltaron 20 pesos")


def test_a_pushed_shift_is_stored_masked_and_flagged() -> None:
    merged = merge_shift(None, _closed(), CTX)
    assert merged.document is not None
    assert SyncFlag.reference_redacted in merged.result.flags
    assert SyncFlag.reference_redacted in merged.document.flags
    assert merged.document.close is not None and merged.document.close.note == HIDDEN
    assert "4242 4242 4242 4242" not in merged.document.model_dump_json()
    closes = [x.close for x in merged.document.received if x.close is not None]
    assert closes and all(c.note == HIDDEN and c.recount_reason == HIDDEN for c in closes)


def test_a_clean_shift_is_stored_as_sent_without_the_flag() -> None:
    merged = merge_shift(None, _closed("faltaron 20 pesos"), CTX)
    assert merged.document is not None
    assert SyncFlag.reference_redacted not in merged.result.flags


def test_a_raw_note_the_server_holds_is_masked_on_the_next_push_without_a_conflict() -> None:
    """The stored close has the raw number (from before this change); the device sends the same
    close, now masked by its own copy. They are the same close: no `sync_conflict`."""
    kept = merge_shift(None, _closed(), CTX).document
    assert kept is not None
    raw_close = _closed().close
    assert raw_close is not None
    # what the old code kept: the raw close, also in the values the server received
    received = [
        x.model_copy(update={"close": raw_close}) if x.close is not None else x
        for x in kept.received
    ]
    raw = kept.model_copy(update={"close": raw_close, "received": received, "flags": []})
    again = merge_shift(raw, _closed(HIDDEN), CTX)
    assert again.document is not None
    assert SyncFlag.sync_conflict not in again.result.flags
    assert again.document.close is not None and again.document.close.note == HIDDEN
    assert SyncFlag.reference_redacted in again.result.flags


def test_the_same_masked_shift_pushed_again_changes_nothing() -> None:
    first = merge_shift(None, _closed(), CTX).document
    assert first is not None
    again = merge_shift(first, _closed(), CTX)
    assert not again.changed
    assert LOC and CASHIER  # the builders' location and cashier, used by every shift above
