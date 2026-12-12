"""Shared by every API test."""

from collections.abc import Iterator

import pytest

from mermia_api.v1 import pairing_slots, pin_tokens, pos_strangers


def _forget() -> None:
    pos_strangers.reset()
    pairing_slots.reset()  # #603: the pairing budget is per address too
    pin_tokens.lookup_slots.cache_clear()
    pin_tokens.stranger_slots.cache_clear()


@pytest.fixture(autouse=True)
def _forget_unknown_tokens() -> Iterator[None]:
    """#335: the limit on unknown device tokens lives in the process, keyed by address; every
    test client has the same address, so one test's random tokens must not hold back the next.
    #590: the PIN token lookup slots are sized again too (a test may change the cap)."""
    _forget()
    yield
    _forget()
