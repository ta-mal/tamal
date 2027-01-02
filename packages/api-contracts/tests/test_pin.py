"""PINs on a shared device: the sums of `tamal_contracts.pin`, and what they do and do not
protect (docs/tamal/03-api-contract.md section 5.7)."""

import base64
import datetime as dt
import hashlib
import hmac
import json
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from build_vectors import PIN_TARGET, build_pin

from tamal_contracts import pin
from tamal_contracts.identity import PinVerifier

SALT, KEY, OTHER_KEY = bytes(range(16)), bytes(range(32)), bytes(range(1, 33))
STAFF, DEVICE, SESSION, LINE = (UUID(int=n) for n in (1, 2, 3, 4))
T0 = dt.datetime(2026, 12, 1, 14, 0, tzinfo=dt.timezone(dt.timedelta(hours=-6)))
VECTORS: list[dict[str, Any]] = json.loads(PIN_TARGET.read_text(encoding="utf-8"))["cases"]


def test_the_pin_vectors_file_is_current() -> None:
    assert PIN_TARGET.read_text(encoding="utf-8") == build_pin(), "run tests/build_vectors.py"


@pytest.mark.parametrize("case", VECTORS, ids=[c["pin"] for c in VECTORS])
def test_every_pin_vector_is_what_the_sums_give(case: dict[str, Any]) -> None:
    """Written with hashlib and hmac alone, the way a client would write them."""
    salt, device_key = pin.unb64(case["salt_b64"]), pin.unb64(case["verifier_key_b64"])
    key = hashlib.pbkdf2_hmac("sha256", case["pin"].encode(), salt, case["iterations"], 32)
    assert pin.b64(key) == case["pin_key_b64"]
    verifier = hmac.new(device_key, b"tamal/pin-verifier/v1" + key, hashlib.sha256).digest()
    assert pin.b64(verifier) == case["verifier"]["hash_b64"]
    assert case["verifier"]["digits"] == len(case["pin"])
    proofs = hmac.new(device_key, b"tamal/pin-proof/v1" + key, hashlib.sha256).digest()
    assert pin.b64(proofs) == case["proof_key_b64"]
    for what in ("session", "authorization"):
        message = case[what]["message"].encode("ascii")
        made = hmac.new(proofs, message, hashlib.sha256).digest()
        assert pin.b64(made) == case[what]["proof"]
    for d in case["discount_authorizations"]:
        parts = [
            "tamal/pin-authorization/v3",
            d["staff_id"],
            d["device_id"],
            d["subject"],
            d["subject_id"],
            str(pin.instant_ms(dt.datetime.fromisoformat(d["at"]))),
            d["kind"],
            d["value"],
            d["reason_code"],
            "-" if d["note"] is None else base64.b64encode(d["note"].encode()).decode(),
        ]
        if d["kind"] == "percent":
            # a client signs the shortest form of the percent as typed (#920)
            assert d["percent"] != d["value"] or d["percent"] == "100"
            # TM-2111: a capped whole-bill percent signs `<percent>/<cap>`
            # TM-2277: a whole-bill percent for one group signs `@<scope>` last
            value = pin.discount_value(
                "percent", Decimal(d["percent"]), None, cap=d["cap"], scope=d["scope"]
            )
            assert value == d["value"]
        else:
            assert d["percent"] is None
            assert d["cap"] is None
            assert d["scope"] is None
        if d["kind"] == "courtesy":
            # #1744: a courtesy on some units signs how many; a whole one `-`
            assert pin.discount_value("courtesy", None, None, qty=d["qty"]) == d["value"]
        else:
            assert d["qty"] is None
        assert d["message"] == "\n".join(parts)
        made = hmac.new(proofs, d["message"].encode("ascii"), hashlib.sha256).digest()
        assert pin.b64(made) == d["proof"]
    session = case["session"]
    assert session["message"].split("\n") == [
        "tamal/pin-session/v1",
        session["id"],
        session["staff_id"],
        session["device_id"],
        str(session["started_at_ms"]),
    ]
    # and the device's own check of the typed PIN agrees
    checked = pin.check_pin(PinVerifier.model_validate(case["verifier"]), device_key, case["pin"])
    assert checked == proofs


def test_a_device_checks_a_pin_with_no_network() -> None:
    verifier = pin.make_verifier("4821", SALT, 100_000, KEY)
    assert pin.check_pin(verifier, KEY, "4821") is not None
    assert pin.check_pin(verifier, KEY, "4822") is None
    assert pin.check_pin(verifier, KEY, "48210") is None  # not even tried: another length
    with pytest.raises(ValueError):
        pin.pin_key("12a4", SALT, 100_000)
    for rounds in (99_999, 5_000_001):
        with pytest.raises(ValueError):
            pin.pin_key("1234", SALT, rounds)


def test_a_verifier_without_its_devices_key_tests_no_guess() -> None:
    """What a copy of a device's database gives: the salt, the rounds and the hash. Without
    the verifier key, which is not in the database, the right PIN looks like any wrong one."""
    verifier = pin.make_verifier("4821", SALT, 100_000, KEY)
    assert pin.check_pin(verifier, OTHER_KEY, "4821") is None
    # every device gets its own verifier for the same person and the same PIN
    assert pin.make_verifier("4821", SALT, 100_000, OTHER_KEY).hash_b64 != verifier.hash_b64
    # and the hash on the disk is not the key that makes proofs
    key = pin.pin_key("4821", SALT, 100_000)
    assert pin.verifier_hash(KEY, key) != pin.proof_key(KEY, key)


def test_a_proof_is_for_one_message() -> None:
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    message = pin.session_message(SESSION, STAFF, DEVICE, T0)
    proof = pin.prove(proofs, message)
    assert pin.verify(proofs, message, proof)
    later = pin.session_message(SESSION, STAFF, DEVICE, T0 + dt.timedelta(milliseconds=1))
    for other in (
        later,
        pin.session_message(SESSION, DEVICE, DEVICE, T0),
        pin.session_message(SESSION, STAFF, STAFF, T0),
        pin.authorization_message(STAFF, DEVICE, "void", LINE, T0),
    ):
        assert not pin.verify(proofs, other, proof)
    wrong_pin = pin.proof_key(KEY, pin.pin_key("4822", SALT, 100_000))
    other_device = pin.proof_key(OTHER_KEY, pin.pin_key("4821", SALT, 100_000))
    assert not pin.verify(wrong_pin, message, proof)
    assert not pin.verify(other_device, message, proof)
    for junk in (None, "", "not base64", "AAAA"):
        assert not pin.verify(proofs, message, junk)


def test_an_instant_is_the_same_number_however_it_is_written() -> None:
    utc = T0.astimezone(dt.UTC)
    assert pin.instant_ms(T0) == pin.instant_ms(utc) == 1796155200000
    # rounded down to the millisecond: a clock with microseconds signs the same message
    assert pin.instant_ms(T0 + dt.timedelta(microseconds=999)) == pin.instant_ms(T0)
    assert pin.instant_ms(T0 + dt.timedelta(microseconds=1000)) == pin.instant_ms(T0) + 1
    assert pin.session_message(SESSION, STAFF, DEVICE, T0) == pin.session_message(
        SESSION, STAFF, DEVICE, utc
    )


def test_an_authorization_names_what_it_allowed() -> None:
    one = pin.authorization_message(STAFF, DEVICE, "void", LINE, T0)
    assert one.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v1",
        str(STAFF),
        str(DEVICE),
        "void",
        str(LINE),
        str(pin.instant_ms(T0)),
    ]
    assert one != pin.authorization_message(STAFF, DEVICE, "reversal", LINE, T0)
    assert one != pin.authorization_message(STAFF, DEVICE, "void", SESSION, T0)


def test_a_price_authorization_signs_the_price() -> None:
    """#791 (proposed): the manager's PIN allowed this price for this line, not any price."""
    one = pin.price_authorization_message(STAFF, DEVICE, LINE, T0, 10000)
    assert one.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v2",
        str(STAFF),
        str(DEVICE),
        "line_price",
        str(LINE),
        str(pin.instant_ms(T0)),
        "10000",
    ]
    assert one != pin.price_authorization_message(STAFF, DEVICE, LINE, T0, 1)
    assert one != pin.price_authorization_message(STAFF, DEVICE, SESSION, T0, 10000)
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    proof = pin.prove(proofs, one)
    assert not pin.verify(
        proofs, pin.price_authorization_message(STAFF, DEVICE, LINE, T0, 1), proof
    )


def test_a_line_price_has_no_price_free_message() -> None:
    with pytest.raises(ValueError, match="price"):
        pin.authorization_message(STAFF, DEVICE, "line_price", LINE, T0)


def test_a_tip_authorization_signs_the_tip() -> None:
    """#858 (proposed): the manager's PIN allowed this tip on this payment, not any tip."""
    one = pin.tip_authorization_message(STAFF, DEVICE, LINE, T0, 5000)
    assert one.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v2",
        str(STAFF),
        str(DEVICE),
        "tip",
        str(LINE),
        str(pin.instant_ms(T0)),
        "5000",
    ]
    assert one != pin.tip_authorization_message(STAFF, DEVICE, LINE, T0, 1)
    assert one != pin.price_authorization_message(STAFF, DEVICE, LINE, T0, 5000)
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    assert not pin.verify(
        proofs, pin.tip_authorization_message(STAFF, DEVICE, LINE, T0, 1), pin.prove(proofs, one)
    )


def test_an_event_authorization_signs_the_kind_and_the_order() -> None:
    """#1082 (proposed): a reopen's proof is no cancel's, nor another order's. #1090 (proposed,
    message v3): nor another cycle's."""
    order = UUID(int=99)
    one = pin.event_authorization_message(STAFF, DEVICE, LINE, T0, "reopened", order, 2)
    assert one.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v3",
        str(STAFF),
        str(DEVICE),
        "event",
        str(LINE),
        str(pin.instant_ms(T0)),
        "reopened",
        str(order),
        "2",
    ]
    assert one != pin.event_authorization_message(STAFF, DEVICE, LINE, T0, "cancelled", order, 2)
    assert one != pin.event_authorization_message(
        STAFF, DEVICE, LINE, T0, "reopened", UUID(int=100), 2
    )
    assert one != pin.event_authorization_message(STAFF, DEVICE, LINE, T0, "reopened", order, 1)
    with pytest.raises(ValueError, match="kind"):
        pin.authorization_message(STAFF, DEVICE, "event", LINE, T0)
    with pytest.raises(ValueError, match="kind"):
        pin.event_authorization_message(STAFF, DEVICE, LINE, T0, "re\nopened", order, 0)
    for wrong in (-1, 10_000, True):
        with pytest.raises(ValueError, match="cycle"):
            pin.event_authorization_message(STAFF, DEVICE, LINE, T0, "cancelled", order, wrong)


def test_a_tip_has_no_tip_free_message() -> None:
    with pytest.raises(ValueError, match="tip"):
        pin.authorization_message(STAFF, DEVICE, "tip", LINE, T0)


def test_a_cash_movement_authorization_signs_the_kind_and_the_amount() -> None:
    """#1030 (proposed): the manager's PIN allowed this kind and amount, not any other."""
    shift, other, asker = UUID(int=5), UUID(int=6), UUID(int=7)

    def message(kind: str = "cash_out", amount: int = 4500, **fields: Any) -> bytes:
        given: dict[str, Any] = {
            "shift_id": shift,
            "created_by": asker,
            "reason_code": "supplies",
        } | fields
        return pin.cash_movement_authorization_message(
            STAFF, DEVICE, LINE, T0, kind, amount, **given
        )

    one = message()
    assert one.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v2",
        str(STAFF),
        str(DEVICE),
        "cash_movement",
        str(LINE),
        str(pin.instant_ms(T0)),
        "cash_out",
        "4500",
        str(shift),
        str(asker),
        "-",
        "supplies",
        "-",
        "-",
    ]
    assert one != message(amount=1)
    assert one != message("withdrawal")
    # #1032: the shift, the movement it corrects, the reason, the category and the note too
    assert one != message(shift_id=other)
    assert one != message(created_by=other)
    assert one != message(reason_code="theft")
    assert one != message(corrects_id=other)
    assert one != message(expense_category_id=other)
    assert one != message(note="x")
    assert message(note="a\nb").decode("ascii").endswith("\nYQpi")  # no line feed of its own
    # a correction's amount is signed: its sign is signed too
    negative = message("correction", -300, corrects_id=other)
    assert f"\ncorrection\n-300\n{shift}\n{asker}\n{other}\nsupplies" in negative.decode("ascii")
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    assert not pin.verify(proofs, message(shift_id=other), pin.prove(proofs, one))


def test_a_cash_movement_has_no_amount_free_message() -> None:
    with pytest.raises(ValueError, match="cash_movement"):
        pin.authorization_message(STAFF, DEVICE, "cash_movement", LINE, T0)


def test_a_cash_movement_message_needs_a_kind_a_line_cannot_break() -> None:
    with pytest.raises(ValueError, match="kind"):
        pin.cash_movement_authorization_message(
            STAFF,
            DEVICE,
            LINE,
            T0,
            "cash_out\n1",
            1,
            shift_id=LINE,
            created_by=STAFF,
            reason_code="supplies",
        )
    with pytest.raises(ValueError, match="reason_code"):
        pin.cash_movement_authorization_message(
            STAFF,
            DEVICE,
            LINE,
            T0,
            "cash_out",
            1,
            shift_id=LINE,
            created_by=STAFF,
            reason_code="a\nb",
        )


def test_a_discount_authorization_signs_the_kind_and_the_value() -> None:
    """#847 (proposed): the manager's PIN allowed this discount on this line, not any other.
    #920 (proposed, v3): and for this reason and this note."""
    five = pin.discount_authorization_message(
        STAFF,
        DEVICE,
        "line_discount",
        LINE,
        T0,
        "percent",
        percent=Decimal("5"),
        reason_code="promo",
    )
    assert five.decode("ascii").split("\n") == [
        "tamal/pin-authorization/v3",
        str(STAFF),
        str(DEVICE),
        "line_discount",
        str(LINE),
        str(pin.instant_ms(T0)),
        "percent",
        "5",
        "promo",
        "-",
    ]

    def message(subject: str, kind: str, **value: Any) -> bytes:
        value.setdefault("reason_code", "promo")
        return pin.discount_authorization_message(STAFF, DEVICE, subject, LINE, T0, kind, **value)

    assert five != message("line_discount", "percent", percent=Decimal("50"))
    assert five != message("line_discount", "amount", amount=5)
    assert five != message("line_discount", "courtesy")
    assert five != message("order_discount", "percent", percent=Decimal("5"))
    # the same percent spelled another way is the same value, signed the same way
    assert five == message("line_discount", "percent", percent=Decimal("5.0000"))
    amount = message("line_discount", "amount", amount=1500).decode("ascii")
    assert amount.endswith("amount\n1500\npromo\n-")
    assert message("line_discount", "courtesy").decode("ascii").endswith("courtesy\n-\npromo\n-")
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    assert not pin.verify(proofs, message("line_discount", "courtesy"), pin.prove(proofs, five))


def test_a_discount_authorization_signs_the_reason_and_the_note() -> None:
    """#920 (proposed): a courtesy's reason or note cannot be edited and still check."""

    def message(reason: str = "promo", note: str | None = None) -> bytes:
        return pin.discount_authorization_message(
            STAFF, DEVICE, "line_discount", LINE, T0, "courtesy", reason_code=reason, note=note
        )

    plain = message()
    assert plain != message(reason="staff_meal")
    assert plain != message(note="x")
    assert message(note="a") != message(note="b")
    # a note is base64 of its UTF-8, so a line feed or an accent cannot move into another part
    note = "Para el cumpleaños\nde Ana"
    last = message(note=note).decode("ascii").split("\n")
    assert len(last) == 10
    assert last[-1] == "UGFyYSBlbCBjdW1wbGVhw7FvcwpkZSBBbmE="
    assert message(note="-") != plain  # a note that reads "-" is not no note
    for bad in ("", "Promo", "a b", "a\nb", "x" * 61):
        with pytest.raises(ValueError, match="reason"):
            message(reason=bad)


def test_a_lone_surrogate_in_a_note_signs_as_the_replacement_character() -> None:
    """#931: the tablet's UTF-8 encoder writes U+FFFD for a lone surrogate, and so does this."""

    def message(note: str) -> bytes:
        return pin.discount_authorization_message(
            STAFF, DEVICE, "line_discount", LINE, T0, "courtesy", reason_code="promo", note=note
        )

    assert message("a\ud83db") == message("a�b")
    assert message("a\udc00") == message("a�")
    assert message("a\ud83db") != message("a?b")


def test_a_discount_proof_of_the_v2_message_no_longer_checks() -> None:
    """#920: the v2 message (kind and value only) is the old one; it stops checking."""
    proofs = pin.proof_key(KEY, pin.pin_key("4821", SALT, 100_000))
    now = pin.discount_authorization_message(
        STAFF, DEVICE, "line_discount", LINE, T0, "courtesy", reason_code="promo"
    )
    old = "\n".join(
        [
            "tamal/pin-authorization/v2",
            str(STAFF),
            str(DEVICE),
            "line_discount",
            str(LINE),
            str(pin.instant_ms(T0)),
            "courtesy",
            "-",
        ]
    ).encode("ascii")
    assert not pin.verify(proofs, now, pin.prove(proofs, old))


@pytest.mark.parametrize("subject", ["line_discount", "order_discount"])
def test_a_discount_has_no_value_free_message(subject: str) -> None:
    with pytest.raises(ValueError, match="discount"):
        pin.authorization_message(STAFF, DEVICE, subject, LINE, T0)


def test_a_discount_message_needs_the_value_its_kind_has() -> None:
    wrong: list[tuple[str, dict[str, Any]]] = [
        ("percent", {}),
        ("percent", {"percent": Decimal("5"), "amount": 5}),
        ("amount", {}),
        ("amount", {"percent": Decimal("5")}),
        ("courtesy", {"amount": 5}),
        ("free", {}),
    ]
    for kind, value in wrong:
        with pytest.raises(ValueError):
            pin.discount_authorization_message(
                STAFF, DEVICE, "line_discount", LINE, T0, kind, reason_code="promo", **value
            )
    with pytest.raises(ValueError, match="subject"):
        pin.discount_authorization_message(
            STAFF, DEVICE, "void", LINE, T0, "courtesy", reason_code="promo"
        )
