"""#862: the server never keeps a card number or a CLABE in a payment's reference.

The tablet refuses one (`apps/app/src/local/paymentDocs.ts`); an old or changed client can still
sync any text, and the contract only limits its length. The sale is never refused (contract
section 5): the digits are masked with `*` (the last four may stay) and the order is flagged
`reference_redacted`. Pure functions; nothing here logs, so the raw value never leaves the call.

What is masked (digits are found after NFKC folding, so full-width ones count; a "word" is a run
of letters and digits, and words are split by any other character; a "run" is neighbouring words
made only of digits):

1. A run of 16 digits or more, valid number or not (the tablet refuses a transfer of only digits,
   16 or more): all but its last four digits. This is what a stray number glued to or next to a
   card number meets: the tablet tested the whole run, so "99 4242 4242 4242 4242" slipped past.
2. A run of 13 to 15 digits, or any group of whole words of a run that adds up to 13 to 19 digits,
   that passes the Luhn check, or 18 digits with a right CLABE check digit: all but the last four.
   A word with a letter in it ("MBAN01002312140012": a tracking key) ends the run and is never
   tested, as on the tablet.
3. Any method but a transfer: 13 digits or more in the whole text, wherever they are (the tablet
   refuses them in a card or other reference): all but the last four digits of the text.
"""

import unicodedata
from dataclasses import dataclass

from tamal_contracts.pos import Order, Payment, PaymentMethod

# TODO: #867 numbers broken up by letters, and the other free-text fields (notes), are not scanned.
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


def _positions_to_mask(method: PaymentMethod, text: str) -> set[int]:
    chars = _folded(text)
    masked: set[int] = set()
    for run in _digit_runs(chars):
        digits = _flat(run)
        if len(digits) >= _RUN_MASKED_FROM:
            masked |= _all_but_last(digits)
            continue
        for start in range(len(run)):
            for end in range(start + 1, len(run) + 1):
                window = _flat(run[start:end])
                if len(window) > _NUMBER_MAX:
                    break
                if _is_number([_value(c) for c in window]):
                    masked |= _all_but_last(window)
    if method is not PaymentMethod.transfer:
        every = [c for c in chars if c.char.isdecimal()]
        if len(every) > _TEXT_DIGITS_MAX:
            masked |= _all_but_last(every)
    return masked


def redact_reference(method: PaymentMethod, text: str) -> str:
    """The reference as the server keeps it: the text itself when it holds no card number or
    CLABE, else the same text with those digits masked (same length, so it still passes the
    contract). Masking twice changes nothing more."""
    at = _positions_to_mask(method, text)
    if not at:
        return text
    return "".join(MASK if i in at else c for i, c in enumerate(text))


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
