"""#862: the server never keeps a card number or a CLABE in a payment's reference.

The tablet refuses one (`apps/app/src/local/paymentDocs.ts`); an old or changed client can still
sync any text, and the contract only limits its length. The sale is never refused (contract
section 5): the digits are masked with `*` (the last four may stay) and the order is flagged
`reference_redacted`. Pure functions; nothing here logs, so the raw value never leaves the call.

What is masked (digits are found after NFKC folding, so full-width ones count; a "word" is a run
of letters and digits, and words are split by any other character; a "run" is neighbouring words
made only of digits):

1. Any method but a transfer: a run of 16 digits or more, valid number or not: all but its last
   four digits. (#867: a transfer is not masked for its length, numeric SPEI tracking keys exist;
   it only meets rule 2. A stray number glued to a card number in a transfer is therefore one
   long word that no rule can tell from a key, and stays.)
2. A run of 13 to 15 digits, or any group of whole words of a run that adds up to 13 to 19 digits,
   that passes the Luhn check, or 18 digits with a right CLABE check digit: all but the last four.
   A word with a letter in it ("MBAN01002312140012": a tracking key) ends the run and is never
   tested, as on the tablet.
3. Any method but a transfer: 13 digits or more in the whole text, wherever they are (the tablet
   refuses them in a card or other reference): all but the last four digits of the text.

Free text (`redact_note`: notes of an order, its lines, discounts, voids, reversals and events, and
of a cash movement) meets rule 2 only, like a transfer: a note is never refused, and a long number
in one is not necessarily a card. Numbers broken up by letters are not looked for (#867, proposed).
"""

import math
import re
import unicodedata
from dataclasses import dataclass
from decimal import Decimal

from pydantic import BaseModel, JsonValue

from tamal_contracts.pos import (
    CashMovement,
    Check,
    Order,
    OrderEvent,
    OrderLine,
    Payment,
    PaymentMethod,
    Shift,
    ShiftClose,
    ShiftReceived,
)

MASK = "*"
KEEP = 4
_RUN_MASKED_FROM = 16
_NUMBER_MIN, _NUMBER_MAX = 13, 19
_TEXT_DIGITS_MAX = 12  # a card or other reference holds at most this many digits


@dataclass(frozen=True, slots=True)
class _Char:
    char: str  # one character after NFKC folding
    at: int  # where it came from in the text as sent


def _folded(text: str) -> list[_Char]:
    return [
        _Char(c, i)
        for i, original in enumerate(text)
        for c in unicodedata.normalize("NFKC", original)
    ]


def _luhn(digits: list[int]) -> bool:
    total = 0
    for n, digit in enumerate(reversed(digits)):
        if n % 2 == 1:
            digit *= 2
            if digit > 9:
                digit -= 9
        total += digit
    return total % 10 == 0


def _clabe(digits: list[int]) -> bool:
    if len(digits) != 18:
        return False
    total = sum(d * (3, 7, 1)[i % 3] % 10 for i, d in enumerate(digits[:17]))
    return (10 - total % 10) % 10 == digits[17]


def _is_number(digits: list[int]) -> bool:
    return _NUMBER_MIN <= len(digits) <= _NUMBER_MAX and (_luhn(digits) or _clabe(digits))


def _words(chars: list[_Char]) -> list[list[_Char]]:
    words: list[list[_Char]] = []
    current: list[_Char] = []
    for c in chars:
        if c.char.isalnum():
            current.append(c)
        elif current:
            words.append(current)
            current = []
    if current:
        words.append(current)
    return words


def _digit_runs(chars: list[_Char]) -> list[list[list[_Char]]]:
    """Neighbouring words made only of digits, one list of words per run."""
    runs: list[list[list[_Char]]] = []
    run: list[list[_Char]] = []
    for word in _words(chars):
        if all(c.char.isdecimal() for c in word):
            run.append(word)
        elif run:
            runs.append(run)
            run = []
    if run:
        runs.append(run)
    return runs


def _flat(words: list[list[_Char]]) -> list[_Char]:
    return [c for word in words for c in word]


def _value(c: _Char) -> int:
    return unicodedata.decimal(c.char)


def _all_but_last(chars: list[_Char]) -> set[int]:
    return {c.at for c in chars[: max(len(chars) - KEEP, 0)]}


def _positions_to_mask(method: PaymentMethod | None, text: str) -> set[int]:
    """`method` None: free text (a note), which meets rule 2 only, like a transfer."""
    by_length = method is not None and method is not PaymentMethod.transfer
    chars = _folded(text)
    masked: set[int] = set()
    for run in _digit_runs(chars):
        digits = _flat(run)
        if by_length and len(digits) >= _RUN_MASKED_FROM:
            masked |= _all_but_last(digits)
            continue
        for start in range(len(run)):
            for end in range(start + 1, len(run) + 1):
                window = _flat(run[start:end])
                if len(window) > _NUMBER_MAX:
                    break
                if _is_number([_value(c) for c in window]):
                    masked |= _all_but_last(window)
    if by_length:
        every = [c for c in chars if c.char.isdecimal()]
        if len(every) > _TEXT_DIGITS_MAX:
            masked |= _all_but_last(every)
    return masked


def redact_reference(method: PaymentMethod, text: str) -> str:
    """The reference as the server keeps it: the text itself when it holds no card number or
    CLABE, else the same text with those digits masked (same length, so it still passes the
    contract). Masking twice changes nothing more."""
    return _masked(method, text)


def redact_note(text: str) -> str:
    """A note as the server keeps it: card numbers and CLABEs in it masked, nothing else changed."""
    return _masked(None, text)


def _masked(method: PaymentMethod | None, text: str) -> str:
    """Masks again until nothing more is found: a mask can leave digits that, joined with a
    neighbour's, form a number ("4242424242424242 100000003"), and what is stored must not change
    on the next push. Each pass only turns characters into `*`, so it ends."""
    while True:
        at = _positions_to_mask(method, text)
        if not at:
            return text
        text = "".join(MASK if i in at else c for i, c in enumerate(text))


def _note_of[T: BaseModel](item: T) -> tuple[T, bool]:
    note = getattr(item, "note", None)
    if note is None:
        return item, False
    clean = redact_note(note)
    return (item, False) if clean == note else (item.model_copy(update={"note": clean}), True)


_CANONICAL_ID = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", re.I)
_MOMENT = re.compile(
    r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}(:[0-9]{2}(\.[0-9]{1,9})?)?(Z|[+-][0-9]{2}:[0-9]{2})?",
    re.I,
)


def _real_moment(text: str) -> bool:
    """An ISO moment whose date and clock exist (as the tablet checks it): month 1-12, a day of
    that month, hour 0-23, minute and second 0-59, an offset of at most 23:59."""
    m = _MOMENT.fullmatch(text)
    if m is None:
        return False
    year, month, day = int(text[0:4]), int(text[5:7]), int(text[8:10])
    hour, minute = int(text[11:13]), int(text[14:16])
    second = int(text[17:19]) if text[16:17] == ":" else 0
    leap = year % 4 == 0 and (year % 100 != 0 or year % 400 == 0)
    days = (31, 29 if leap else 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31)
    if not (1 <= month <= 12 and 1 <= day <= days[month - 1]):
        return False
    if hour > 23 or minute > 59 or second > 59:
        return False
    zone = m.group(3)
    return zone is None or zone.upper() == "Z" or (int(zone[1:3]) <= 23 and int(zone[4:6]) <= 59)


def _kept_as_is(text: str) -> bool:
    """A canonical id or an ISO moment that is a real date: a mask would break it (a clock value
    the tablet reads back, an id the server joins on, under whatever key an event kind uses). A
    value that only looks like a moment is text (#939)."""
    return _real_moment(text) or bool(_CANONICAL_ID.fullmatch(text))


_SAFE_INT = 2**53  # a whole number above it is no longer exact in JavaScript
_TINY = 0.01  # below it a number's leading zeros can push its digits past a word of 19


def _beyond_exact(value: int | float) -> bool:
    return abs(value) > _SAFE_INT


def _number_text(value: int | float) -> str:
    """A number as the tablet writes it (JavaScript's `String`): a whole one without ".0", one
    from 1e-6 up to 1e21 in fixed form, else with an exponent ("1e-7", "1e+21"); one above 2^53
    as the double the tablet reads (#939)."""
    if isinstance(value, int) and abs(value) <= _SAFE_INT:
        return str(value)
    try:
        number = float(value)
    except OverflowError:
        return str(value)
    if not math.isfinite(number):
        return repr(number)
    if number == 0:
        return "0"
    _, digit_tuple, exponent = Decimal(repr(abs(number))).normalize().as_tuple()
    assert isinstance(exponent, int)
    digits = "".join(map(str, digit_tuple))
    point = len(digits) + exponent  # where the decimal point falls in `digits`
    if len(digits) <= point <= 21:
        body = digits + "0" * (point - len(digits))
    elif 0 < point <= 21:
        body = digits[:point] + "." + digits[point:]
    elif -6 < point <= 0:
        body = "0." + "0" * -point + digits
    else:
        e = point - 1
        mantissa = digits[0] + ("." + digits[1:] if len(digits) > 1 else "")
        body = f"{mantissa}e{'+' if e >= 0 else '-'}{abs(e)}"
    return ("-" if number < 0 else "") + body


def _json_texts(value: JsonValue) -> tuple[JsonValue, bool]:
    """A JSON value with every string in it, every key and every number (written as text when
    it holds a card) redacted as a note, and whether anything changed. Only canonical ids and
    ISO moments are kept as they are."""
    if isinstance(value, str):
        clean = value if _kept_as_is(value) else redact_note(value)
        return clean, clean != value
    if isinstance(value, (int, float)) and not isinstance(value, bool):
        # a number is text to whoever typed it; an int keeps every digit here, so a huge one is
        # checked by its own digits, not by the rounded text a tablet would read
        exact_int = isinstance(value, int) and _beyond_exact(value)
        text = str(value) if exact_int else _number_text(value)
        # above 2^53 the double no longer holds the digits typed: masked by length, as a card's
        # (the same for one written with an exponent, 4.2424e-7: one word with an `e`, so no rule
        # of a note sees its digits)
        # and for a small one in fixed form (0.0000424...): its leading zeros join the digits
        # in one word of more than 19, which no rule of a note reads
        by_length = _beyond_exact(value) or "e" in text or 0 < abs(value) < _TINY
        if by_length:
            clean = redact_reference(PaymentMethod.card, text)
        else:
            clean = redact_note(text)
            # a fraction of 13 or more significant digits: a double drops a trailing zero and
            # rounds the rest, so the stored digits (plus a guess) could give a card back whole
            whole = isinstance(value, int) or value.is_integer()
            if not whole and len("".join(c for c in text if c.isdigit()).lstrip("0")) >= 13:
                clean = redact_reference(PaymentMethod.card, clean)
        return (clean, True) if clean != text else (value, False)
    if isinstance(value, list):
        items = [_json_texts(x) for x in value]
        return [x for x, _ in items], any(hit for _, hit in items)
    if isinstance(value, dict):
        out: dict[str, JsonValue] = {}
        hit = False
        for k, v in value.items():
            new_key = redact_note(k)
            new_value, hit_value = _json_texts(v)
            out[new_key] = new_value
            hit = hit or hit_value or new_key != k
        return out, hit
    return value, False


def _label_of[T: BaseModel](item: T, field: str) -> tuple[T, bool]:
    text = getattr(item, field, None)
    if text is None:
        return item, False
    clean = redact_note(text)
    return (item, False) if clean == text else (item.model_copy(update={field: clean}), True)


def redact_cash_movement(movement: CashMovement) -> tuple[CashMovement, bool]:
    """The movement with its note redacted, and whether it changed."""
    return _note_of(movement)


def redact_order_references(order: Order) -> tuple[Order, bool]:
    """The order with every payment's reference redacted, and whether any changed."""
    payments: list[Payment] = []
    hit = False
    for payment in order.payments:
        reference = payment.reference
        if reference is not None:
            clean = redact_reference(payment.method, reference)
            if clean != reference:
                payment = payment.model_copy(update={"reference": clean})
                hit = True
        payments.append(payment)
    if not hit:
        return order, False
    return order.model_copy(update={"payments": payments}), True


def redact_order_texts(order: Order) -> tuple[Order, bool]:
    """The order with every payment reference and every free-text note redacted (#862, #867), and
    whether anything changed. Notes: the order's and its discount's, each line's with its discount
    and void, each payment's reversal, each event's."""
    out, hit = redact_order_references(order)
    changes: dict[str, object] = {}
    out, hit_note = _note_of(out)
    if hit_note:
        changes["note"] = out.note
    if out.discount is not None:
        discount, hit_discount = _note_of(out.discount)
        if hit_discount:
            changes["discount"] = discount
    lines: list[OrderLine] = []
    lines_hit = False
    for line in out.lines:
        updates: dict[str, object] = {}
        noted, hit_line = _note_of(line)
        if hit_line:
            updates["note"] = noted.note
        if line.discount is not None:
            discount, hit_discount = _note_of(line.discount)
            if hit_discount:
                updates["discount"] = discount
        if line.void is not None:
            void, hit_void = _note_of(line.void)
            if hit_void:
                updates["void"] = void
        options = [_label_of(m, "name") for m in line.modifiers]  # #912: option names
        if any(hit_option for _, hit_option in options):
            updates["modifiers"] = [m for m, _ in options]
        lines.append(line.model_copy(update=updates) if updates else line)
        lines_hit = lines_hit or bool(updates)
    if lines_hit:
        changes["lines"] = lines
    payments: list[Payment] = []
    payments_hit = False
    for payment in out.payments:
        if payment.reversal is not None:
            reversal, hit_reversal = _note_of(payment.reversal)
            if hit_reversal:
                payment = payment.model_copy(update={"reversal": reversal})
                payments_hit = True
        payments.append(payment)
    if payments_hit:
        changes["payments"] = payments
    events: list[OrderEvent] = []
    events_hit = False
    for event in out.events:
        noted_event, hit_event = _note_of(event)
        data, hit_data = _json_texts(dict(noted_event.data))
        if hit_data and isinstance(data, dict):  # #912: `data` is free JSON: its texts too
            noted_event = noted_event.model_copy(update={"data": data})
        events.append(noted_event)
        events_hit = events_hit or hit_event or hit_data
    if events_hit:
        changes["events"] = events
    # #912: the labels a person types (table, check, option) are free text as well.
    labelled, hit_table = _label_of(out, "table_label")
    if hit_table:
        changes["table_label"] = labelled.table_label
    named, hit_name = _label_of(out, "name")  # #1246: the name of a table-less order
    if hit_name:
        changes["name"] = named.name
    checks: list[Check] = []
    checks_hit = False
    for one_check in out.checks:
        one_check, hit_check = _label_of(one_check, "label")
        checks.append(one_check)
        checks_hit = checks_hit or hit_check
    if checks_hit:
        changes["checks"] = checks
    if not changes:
        return out, hit
    return out.model_copy(update=changes), True


def _close_texts(close: ShiftClose | None) -> tuple[ShiftClose | None, bool]:
    if close is None:
        return None, False
    noted, hit_note = _label_of(close, "note")
    reasoned, hit_reason = _label_of(noted, "recount_reason")
    return reasoned, hit_note or hit_reason


def _received_texts(value: ShiftReceived | None) -> tuple[ShiftReceived | None, bool]:
    if value is None:
        return None, False
    close, hit = _close_texts(value.close)
    return (value.model_copy(update={"close": close}) if hit else value), hit


def redact_shift_texts(shift: Shift) -> tuple[Shift, bool]:
    """The shift with its free texts redacted (#912), and whether anything changed: the close's
    note and recount reason, the same in every value of `received` and in `recount`, the reason
    of the resolution, and each float correction's reason (TM-2258)."""
    changes: dict[str, object] = {}
    close, hit_close = _close_texts(shift.close)
    if hit_close:
        changes["close"] = close
    received = [_received_texts(x) for x in shift.received]
    if any(hit for _, hit in received):
        changes["received"] = [x for x, _ in received]
    recount, hit_recount = _received_texts(shift.recount)
    if hit_recount:
        changes["recount"] = recount
    if shift.resolution is not None:
        resolution, hit_resolution = _label_of(shift.resolution, "reason")
        if hit_resolution:
            changes["resolution"] = resolution
    # TM-2258: each correction's reason (the manager's proof signs it as typed: `merge_shift`)
    fixes = [_label_of(c, "reason") for c in shift.float_corrections]
    if any(hit for _, hit in fixes):
        changes["float_corrections"] = [c for c, _ in fixes]
    if not changes:
        return shift, False
    return shift.model_copy(update=changes), True
