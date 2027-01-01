"""PINs on a shared device: how one is checked with no network, and how the server can later
check that it was typed (docs/tamal/03-api-contract.md section 5.7).

A PIN has 4 to 6 digits, so by itself it can never be a secret: anyone who can test guesses
finds it in seconds. Everything here therefore mixes the PIN with a second secret, the
**verifier key**: 32 random bytes the server gives a device once, when it is paired, and that
the device keeps in its protected store (the Keychain, the Keystore), never in its database.

    pin key        = PBKDF2-HMAC-SHA-256(the PIN's digits, salt, iterations), 32 bytes
    verifier hash  = HMAC-SHA-256(verifier key, "tamal/pin-verifier/v1" + pin key)
    proof key      = HMAC-SHA-256(verifier key, "tamal/pin-proof/v1" + pin key)
    proof          = HMAC-SHA-256(proof key, message)

- The **verifier** (`PinVerifier`, in the snapshot) lets the device check a typed PIN offline.
  It is made for one device: without that device's verifier key it tests no guess.
- A **proof** shows that someone who knew the PIN was at that device: the device can only make
  one at the moment the PIN is typed, because it keeps neither the PIN nor the pin key. The
  server knows the pin key of every person and the verifier key of every device, so it checks
  the proof whenever the document arrives, also days later.
- The verifier hash and the proof key come from the same two secrets with different labels, so
  the verifier on the device's disk is not the key that makes proofs.

`vectors/pin.json` has worked cases for the client's implementation; `tests/build_vectors.py`
writes it.
"""

import base64
import datetime as dt
import hashlib
import hmac
import re
from collections.abc import Sequence
from decimal import Decimal
from uuid import UUID

from tamal_contracts.common import MAX_COUNT
from tamal_contracts.identity import PinVerifier

KEY_BYTES = 32
SALT_BYTES = 16
MIN_ITERATIONS = 100_000
MAX_ITERATIONS = 5_000_000
DEFAULT_ITERATIONS = 200_000

_VERIFIER_LABEL = b"tamal/pin-verifier/v1"
_PROOF_LABEL = b"tamal/pin-proof/v1"
_EPOCH = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)


def b64(data: bytes) -> str:
    return base64.b64encode(data).decode("ascii")


def unb64(text: str) -> bytes:
    return base64.b64decode(text, validate=True)


def pin_key(pin: str, salt: bytes, iterations: int) -> bytes:
    """What a PIN becomes before anything else is done with it. Slow on purpose."""
    if not (pin.isascii() and pin.isdigit() and 4 <= len(pin) <= 6):
        raise ValueError("a PIN is 4 to 6 digits")
    if not MIN_ITERATIONS <= iterations <= MAX_ITERATIONS:
        raise ValueError(f"iterations must be from {MIN_ITERATIONS} to {MAX_ITERATIONS}")
    return hashlib.pbkdf2_hmac("sha256", pin.encode("ascii"), salt, iterations, KEY_BYTES)


def _keyed(verifier_key: bytes, label: bytes, key: bytes) -> bytes:
    if len(verifier_key) != KEY_BYTES or len(key) != KEY_BYTES:
        raise ValueError("a verifier key and a pin key are 32 bytes each")
    return hmac.new(verifier_key, label + key, hashlib.sha256).digest()


def verifier_hash(verifier_key: bytes, key: bytes) -> bytes:
    return _keyed(verifier_key, _VERIFIER_LABEL, key)


def proof_key(verifier_key: bytes, key: bytes) -> bytes:
    """The key of one person's proofs on one device. The server keeps what it is made from."""
    return _keyed(verifier_key, _PROOF_LABEL, key)


def make_verifier(pin: str, salt: bytes, iterations: int, verifier_key: bytes) -> PinVerifier:
    """What the server puts in a device's snapshot for one person."""
    return PinVerifier(
        digits=len(pin),
        iterations=iterations,
        salt_b64=b64(salt),
        hash_b64=b64(verifier_hash(verifier_key, pin_key(pin, salt, iterations))),
    )


def check_pin(verifier: PinVerifier, verifier_key: bytes, typed: str) -> bytes | None:
    """What a device does with a typed PIN: the proof key when it is the right one, else None.
    The comparison takes the same time whatever it finds."""
    if len(typed) != verifier.digits:
        return None
    key = pin_key(typed, unb64(verifier.salt_b64), verifier.iterations)
    right = hmac.compare_digest(verifier_hash(verifier_key, key), unb64(verifier.hash_b64))
    return proof_key(verifier_key, key) if right else None


def instant_ms(at: dt.datetime) -> int:
    """An instant as whole milliseconds since 1970 (UTC), rounded down: one number on every
    platform, whatever its text form."""
    return (at - _EPOCH) // dt.timedelta(milliseconds=1)


def session_message(session_id: UUID, staff_id: UUID, device_id: UUID, at: dt.datetime) -> bytes:
    """What the proof of a PIN session signs: this person, on this device, from this instant."""
    parts = ("tamal/pin-session/v1", session_id, staff_id, device_id, instant_ms(at))
    return "\n".join(str(part) for part in parts).encode("ascii")


def authorization_message(
    staff_id: UUID, device_id: UUID, subject: str, subject_id: UUID, at: dt.datetime
) -> bytes:
    """What the proof of an authorization signs: this person allowed this one thing, on this
    device, at this instant. `subject` says what the id is: `void` and `line_discount` (a
    line's), `order_discount` (the order's), `reversal` (the payment's), `event` (the event's),
    `cash_movement` (the movement's), `qr_refund` (the QR payment's, a manager's refund through
    `POST /v1/pos/qr-payments/{payment_id}/refund`, #870), `item_sold_out` and `item_available`
    (the menu item's id: a manager marking a dish "agotado" or "hay de nuevo" through `PUT
    /v1/pos/menu-items/{id}/availability`, #1244). A price under the floor
    (`line_price`, #750) has its own message, `price_authorization_message`, which also signs
    the price (#791)."""
    if subject == "line_price":
        raise ValueError("a line_price proof signs the price: use price_authorization_message")
    if subject == "tip":
        raise ValueError("a tip proof signs the tip: use tip_authorization_message")
    if subject == "event":
        raise ValueError("an event proof signs its kind and order: use event_authorization_message")
    if subject == "cash_movement":
        raise ValueError(
            "a cash_movement proof signs its kind and amount: "
            "use cash_movement_authorization_message"
        )
    if subject in DISCOUNT_SUBJECTS:
        raise ValueError(
            "a discount proof signs its kind and value: use discount_authorization_message"
        )
    if subject == DISH_REFUND_SUBJECT:
        raise ValueError(
            "a dish refund proof signs its money: use dish_refund_authorization_message"
        )
    if subject == RECOUNT_SUBJECT:
        raise ValueError(
            "a recount proof signs its count and reason: use recount_authorization_message"
        )
    if subject == KITCHEN_SUBJECT:
        raise ValueError(
            "a kitchen proof signs its state and minutes: use kitchen_authorization_message"
        )
    if subject == KITCHEN_ALLOWED_SUBJECT:
        raise ValueError(
            "a kitchen allowance proof signs its dishes: use kitchen_allowed_authorization_message"
        )
    parts = (
        "tamal/pin-authorization/v1",
        staff_id,
        device_id,
        subject,
        subject_id,
        instant_ms(at),
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


def event_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    event_id: UUID,
    at: dt.datetime,
    kind: str,
    order_id: UUID,
    cycle: int,
) -> bytes:
    """#1082 (proposed, v0.56.0): what the proof of a manager's allowing an order event (a
    `reopened` or a `cancelled`) signs: this person allowed an event of this kind, on this
    order, on the device that wrote it, at the event's `at`. So a proof made for a reopen
    does not pass for a cancel, nor for the same event on another order.

    #1090 (proposed, v0.57.0): it also signs the event's cycle (`data.cycle`: the
    `reopen_count` a cancel ends, the one a reopening starts), as a decimal number, so a cancel
    approved for one cycle never passes for another. The message is v3: the v2 one (no cycle)
    and the old v1 one (`authorization_message` with the subject `event`) no longer check."""
    if not re.fullmatch(r"[a-z_]{1,30}", kind):
        raise ValueError("an event kind is 1 to 30 of a-z and _")
    if type(cycle) is not int or not 0 <= cycle <= MAX_COUNT:
        raise ValueError(f"an event cycle is a whole number from 0 to {MAX_COUNT}")
    parts = (
        "tamal/pin-authorization/v3",
        staff_id,
        device_id,
        "event",
        event_id,
        instant_ms(at),
        kind,
        order_id,
        cycle,
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


def price_authorization_message(
    staff_id: UUID, device_id: UUID, line_id: UUID, at: dt.datetime, price: int
) -> bytes:
    """#791 (proposed, v0.39.0): what the proof of a manager's allowing an open price under the
    floor signs: this person allowed this price for this line, on the device that rang it, at
    this instant. `price` is the line's `price` in whole centavos, so the proof is for that
    price and no other."""
    parts = (
        "tamal/pin-authorization/v2",
        staff_id,
        device_id,
        "line_price",
        line_id,
        instant_ms(at),
        price,
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


def tip_authorization_message(
    staff_id: UUID, device_id: UUID, payment_id: UUID, at: dt.datetime, tip: int
) -> bytes:
    """#858 (proposed, v0.46.0): what the proof of a manager's allowing a big tip signs: this
    person allowed this tip on this payment, on the device that took it, at the payment's
    `created_at`. `tip` is the payment's `tip` in whole centavos."""
    parts = (
        "tamal/pin-authorization/v2",
        staff_id,
        device_id,
        "tip",
        payment_id,
        instant_ms(at),
        tip,
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


def cash_movement_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    movement_id: UUID,
    at: dt.datetime,
    kind: str,
    amount: int,
    *,
    shift_id: UUID,
    created_by: UUID,
    reason_code: str,
    corrects_id: UUID | None = None,
    expense_category_id: UUID | None = None,
    note: str | None = None,
    from_staff_id: UUID | None = None,
    from_shift_id: UUID | None = None,
) -> bytes:
    """#1030, #1032 (proposed, v0.54.14): what the proof of a manager's allowing a cash movement
    signs: this person allowed this kind of movement for this amount, in this shift, asked by
    `created_by`, for this reason, on the device that made it, at the movement's `created_at`.
    `amount` is in whole centavos as stored (a correction's is signed). A correction also signs
    the movement it corrects (`-` for none), and the expense category and the note are signed
    too (`-` for none; the note as the base64 of its UTF-8, so no character of it passes for a
    line feed). So the proof is for that movement and no other. The message stays `v2`: no
    tablet had shipped the one of v0.54.13 (#1030), which signed only the kind and the amount;
    the old `v1` message (`authorization_message`) signed neither.

    #1487 (proposed, v0.94.0): a receipt of the cash a closed shift left with a waiter
    (`from_shift_id`) also signs the waiter and that shift, as two more parts at the end; any
    other movement signs exactly what it did before, so no proof made earlier changes."""
    if not re.fullmatch(r"[a-z_]{1,30}", kind):
        raise ValueError("a cash movement kind is 1 to 30 of a-z and _")
    if from_shift_id is not None and from_staff_id is None:
        raise ValueError("a receipt from a closed shift names its waiter")
    if not _REASON.fullmatch(reason_code):
        raise ValueError("a cash movement's reason_code is 1 to 60 of a-z, 0-9 and _")
    parts: list[object] = [
        "tamal/pin-authorization/v2",
        staff_id,
        device_id,
        "cash_movement",
        movement_id,
        instant_ms(at),
        kind,
        amount,
        shift_id,
        created_by,
        "-" if corrects_id is None else corrects_id,
        reason_code,
        "-" if expense_category_id is None else expense_category_id,
        "-" if note is None else b64(_LONE_SURROGATE.sub("�", note).encode("utf-8")),
    ]
    if from_shift_id is not None:
        parts += [from_staff_id, from_shift_id]
    return "\n".join(str(part) for part in parts).encode("ascii")


DISH_REFUND_SUBJECT = "dish_refund"


def short_decimal(value: Decimal) -> str:
    """A decimal in its shortest plain form (`1.000` and `1` are one value, never an exponent),
    as a proof signs a quantity or a percent."""
    return format(value.normalize(), "f")


def dish_refund_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    event_id: UUID,
    at: dt.datetime,
    *,
    order_id: UUID,
    cycle: int,
    payment_id: UUID,
    shift_id: UUID,
    items: Sequence[tuple[UUID, Decimal]],
    amount: int,
    tip: int,
    reason_code: str | None,
    whole_bill_id: UUID | None = None,
) -> bytes:
    """#1689 (proposed, v0.165.0): what the proof of a manager's allowing a dish refund on a
    closed bill (`dish_refunded`, #1679) signs: this person allowed this event on this order, in
    this cycle (`data.cycle`), giving back `amount` and `tip` (whole centavos) on this payment,
    from this drawer (`data.shift_id`), for these dishes (each `line_id:qty` in the order the
    event lists them, the quantity in its shortest form, joined by commas), for this reason
    (`reason_code`, `-` for none), on the device that wrote it, at the event's `at`. So a proof
    made for a small refund never passes for a bigger one, another dish, another payment or
    another drawer. The v3 event message (`event_authorization_message`) no longer checks for a
    refund: an older tablet's refund is stored, marked `unproven` and flagged, never refused.

    #1851 (proposed, v0.211.0): a part of a "Devolver toda la cuenta" (`data.whole_bill_id`)
    signs that id too, on one more line at the end, so a proof made for a refund of its own
    never passes for a part of a whole-bill refund (whose `amount` is not its dishes' worth
    alone), nor for a part of another one. A refund of its own signs the v4 message unchanged."""
    if type(cycle) is not int or not 0 <= cycle <= MAX_COUNT:
        raise ValueError(f"a refund's cycle is a whole number from 0 to {MAX_COUNT}")
    if type(amount) is not int or type(tip) is not int or amount < 0 or tip < 0:
        raise ValueError("a refund's amount and tip are whole centavos, 0 or more")
    if reason_code is not None and not _REASON.fullmatch(reason_code):
        raise ValueError("a refund's reason_code is 1 to 60 of a-z, 0-9 and _")
    if not items:
        raise ValueError("a refund names at least one dish")
    parts = (
        "tamal/pin-authorization/v4",
        staff_id,
        device_id,
        DISH_REFUND_SUBJECT,
        event_id,
        instant_ms(at),
        order_id,
        cycle,
        payment_id,
        shift_id,
        amount,
        tip,
        ",".join(f"{line_id}:{short_decimal(qty)}" for line_id, qty in items),
        "-" if reason_code is None else reason_code,
    ) + (() if whole_bill_id is None else (whole_bill_id,))
    return "\n".join(str(part) for part in parts).encode("ascii")


CHANGE_FIX_SUBJECT = "change_fix"


def change_fix_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    event_id: UUID,
    at: dt.datetime,
    *,
    order_id: UUID,
    cycle: int,
    payment_id: UUID,
    shift_id: UUID,
    change_given: int,
) -> bytes:
    """#1810 (proposed, v0.203.0): what the proof of a manager's allowing a "Corregir cambio"
    (`change_corrected`) signs: this person allowed this event on this order, in this cycle
    (`data.cycle`), saying the guest got `change_given` (whole centavos) on this payment, of
    this drawer (`data.shift_id`), on the device that wrote it, at the event's `at`. So a proof
    made for one amount never passes for another, another payment or another drawer. The v3
    event message does not check for one: it is stored, marked `unproven`, never refused."""
    if type(cycle) is not int or not 0 <= cycle <= MAX_COUNT:
        raise ValueError(f"a change correction's cycle is a whole number from 0 to {MAX_COUNT}")
    if type(change_given) is not int or change_given < 0:
        raise ValueError("a change correction's change_given is whole centavos, 0 or more")
    parts = (
        "tamal/pin-authorization/v4",
        staff_id,
        device_id,
        CHANGE_FIX_SUBJECT,
        event_id,
        instant_ms(at),
        order_id,
        cycle,
        payment_id,
        shift_id,
        change_given,
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


RECOUNT_SUBJECT = "shift_recount"


def recount_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    shift_id: UUID,
    at: dt.datetime,
    *,
    by: UUID,
    counted_cash: int,
    reason: str,
) -> bytes:
    """#175 (proposed, v0.155.0, "recontar-pin"): what the proof of a manager's allowing a new
    count of a closed shift's drawer signs: this person allowed `by` to count this shift again,
    to `counted_cash` (whole centavos), for this reason (`ShiftClose.recount_reason`, as the
    base64 of its UTF-8 so no character of it passes for a line feed), on the device that wrote
    it, at the recount's `at`. So a proof made for a cash movement, another reason, another
    count, another person or another shift never passes for it."""
    parts = (
        "tamal/pin-authorization/v2",
        staff_id,
        device_id,
        RECOUNT_SUBJECT,
        shift_id,
        instant_ms(at),
        by,
        counted_cash,
        b64(_LONE_SURROGATE.sub("�", reason).encode("utf-8")),
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


KITCHEN_SUBJECT = "kitchen_state"
_KITCHEN_STATES = ("open", "last_call", "closed")


def kitchen_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    location_id: UUID,
    at: dt.datetime,
    *,
    state: str,
    minutes: int | None,
) -> bytes:
    """#1837 (proposed,"ultima-llamada"): what the proof of a manager's change of the
    kitchen of a location signs: this person set the kitchen of this location to `state`
    (`open`, `last_call` or `closed`) with these `minutes` (a last call's; 0 for another state),
    on this device, at `changed_at`. So a proof of a last call never passes for a close or a
    reopening, nor for a last call of other minutes, another location or another instant."""
    if state not in _KITCHEN_STATES:
        raise ValueError("a kitchen state is open, last_call or closed")
    if (state == "last_call") != (minutes is not None):
        raise ValueError("minutes go with last_call, and only with it")
    if minutes is not None and (type(minutes) is not int or not 1 <= minutes <= 120):
        raise ValueError("a last call's minutes are a whole number from 1 to 120")
    parts = (
        "tamal/pin-authorization/v1",
        staff_id,
        device_id,
        KITCHEN_SUBJECT,
        location_id,
        instant_ms(at),
        state,
        0 if minutes is None else minutes,
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


KITCHEN_ALLOWED_SUBJECT = "kitchen_allowed"


def kitchen_allowed_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    event_id: UUID,
    at: dt.datetime,
    *,
    order_id: UUID,
    cycle: int,
    line_ids: Sequence[UUID],
) -> bytes:
    """#1837 (proposed,"ultima-llamada"): what the proof of a manager's letting dishes
    past a closed kitchen (`kitchen_closed_allowed`) signs: this person allowed this event on this
    order, in this cycle (`data.cycle`), for these dishes (`data.line_ids`, each id in its
    canonical form, in the order the event lists them, joined by commas), on the device that
    wrote it, at the event's `at`. So a PIN typed for one dish never lets another through, and
    the v3 event message (`event_authorization_message`) does not check for this kind."""
    if type(cycle) is not int or not 0 <= cycle <= MAX_COUNT:
        raise ValueError(f"an allowance's cycle is a whole number from 0 to {MAX_COUNT}")
    if not line_ids:
        raise ValueError("an allowance names at least one dish")
    parts = (
        "tamal/pin-authorization/v4",
        staff_id,
        device_id,
        KITCHEN_ALLOWED_SUBJECT,
        event_id,
        instant_ms(at),
        order_id,
        cycle,
        ",".join(str(line_id) for line_id in line_ids),
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


DISCOUNT_SUBJECTS = ("line_discount", "order_discount")
_REASON = re.compile(r"[a-z0-9_]{1,60}")  # the contract's `Code`
# A `str` holds a surrogate only when it is lone; a tablet's UTF-8 encoder writes U+FFFD for it.
_LONE_SURROGATE = re.compile("[\ud800-\udfff]")


def discount_value(
    kind: str,
    percent: Decimal | None,
    amount: int | None,
    *,
    qty: int | None = None,
    cap: int | None = None,
) -> str:
    """#847 (proposed, v0.49.0): the value a discount proof signs. A percent in its shortest
    form (`5.0000` and `5` are one value), an amount in whole centavos, a courtesy `-`. #1744
    (proposed, v0.181.0): a courtesy on some of a line's units signs how many (`1`), so a proof
    for one Gringa of two is no proof for both; a whole courtesy still signs `-`. TM-2111
    (proposed): a percent with a cap signs it after a `/` in whole centavos (`50/4500`), so a
    proof for $45.00 is no proof for $150.00 nor for no cap."""
    if qty is not None and kind != "courtesy":
        raise ValueError(f"only a courtesy carries qty, not a {kind} discount")
    if cap is not None and kind != "percent":
        raise ValueError(f"only a percent carries a cap, not a {kind} discount")
    if kind == "percent" and percent is not None and amount is None:
        shortest = format(percent.normalize(), "f")
        return shortest if cap is None else f"{shortest}/{cap}"
    if kind == "amount" and amount is not None and percent is None:
        return str(amount)
    if kind == "courtesy" and percent is None and amount is None:
        return "-" if qty is None else str(qty)
    raise ValueError(f"a {kind} discount has its own value and no other: {percent} {amount}")


def discount_authorization_message(
    staff_id: UUID,
    device_id: UUID,
    subject: str,
    subject_id: UUID,
    at: dt.datetime,
    kind: str,
    *,
    percent: Decimal | None = None,
    amount: int | None = None,
    qty: int | None = None,
    cap: int | None = None,
    reason_code: str,
    note: str | None = None,
) -> bytes:
    """#847 (v0.49.0), #920 (proposed, v0.51.0): what the proof of a manager's allowing a
    discount signs: this person allowed this kind and value, for this reason and this note, on
    this line (`line_discount`) or order (`order_discount`), on the device that gave it, at the
    discount's `at`. The message is v3: the v2 one (kind and value only) no longer checks.
    The note is the base64 of its UTF-8 (`-` when there is none), so no character of it can
    pass for the line feed that ends a part."""
    if subject not in DISCOUNT_SUBJECTS:
        raise ValueError("the subject of a discount proof is line_discount or order_discount")
    if not _REASON.fullmatch(reason_code):
        raise ValueError("a discount's reason_code is 1 to 60 of a-z, 0-9 and _")
    parts = (
        "tamal/pin-authorization/v3",
        staff_id,
        device_id,
        subject,
        subject_id,
        instant_ms(at),
        kind,
        discount_value(kind, percent, amount, qty=qty, cap=cap),
        reason_code,
        "-" if note is None else b64(_LONE_SURROGATE.sub("�", note).encode("utf-8")),
    )
    return "\n".join(str(part) for part in parts).encode("ascii")


def prove(key: bytes, message: bytes) -> str:
    return b64(hmac.new(key, message, hashlib.sha256).digest())


def verify(key: bytes, message: bytes, proof_b64: str | None) -> bool:
    """The proof of `message`, spelled as `prove` spells it: base64 leaves spare bits in the last
    letter, and another spelling of the same bytes is no proof (#626)."""
    if proof_b64 is None:
        return False
    try:
        given = unb64(proof_b64)
    except ValueError:
        return False
    if b64(given) != proof_b64:
        return False
    return hmac.compare_digest(hmac.new(key, message, hashlib.sha256).digest(), given)
