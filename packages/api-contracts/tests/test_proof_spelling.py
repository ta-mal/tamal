"""#626 item 6 (contract v0.29.1): a proof has one spelling.

A proof is 32 bytes in base64: 43 letters and `=`. The 43rd letter carries 2 bits of the last
byte and 4 spare bits, which an encoder writes as zeros; a decoder ignores them, so four letters
would decode to the same proof. Only the one an encoder writes (`AEIMQUYcgkosw048`) is a proof,
in the models and in `pin.verify`.
"""

import datetime as dt
from uuid import UUID

import pytest
from pydantic import ValidationError

from tamal_contracts import pin
from tamal_contracts import pos as p

KEY = bytes(range(32))
STAFF, DEVICE, LINE = (UUID(int=n) for n in (1, 2, 4))
T0 = dt.datetime(2026, 12, 1, 14, 0, tzinfo=dt.UTC)
ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"


def _spellings(proof: str) -> list[str]:
    """The proof and every other spelling of its bytes."""
    last = ALPHABET.index(proof[-2]) & ~0b11
    return [proof[:-2] + ALPHABET[last | spare] + "=" for spare in range(4)]


def _void(proof: str) -> p.LineVoid:
    return p.LineVoid.model_validate(
        {
            "at": T0.isoformat(),
            "by": str(STAFF),
            "authorized_by": str(STAFF),
            "authorization_proof": proof,
            "reason_code": "wrong_item",
            "was_prepared": True,
        }
    )


def test_only_the_spelling_an_encoder_writes_is_a_proof() -> None:
    message = pin.authorization_message(STAFF, DEVICE, "void", LINE, T0)
    proof = pin.prove(KEY, message)
    canonical, *others = _spellings(proof)
    assert canonical == proof and len(set(others)) == 3
    assert all(pin.unb64(other) == pin.unb64(proof) for other in others)
    assert pin.verify(KEY, message, proof)
    assert _void(proof).authorization_proof == proof
    for other in others:
        assert not pin.verify(KEY, message, other), other
        with pytest.raises(ValidationError):
            _void(other)
