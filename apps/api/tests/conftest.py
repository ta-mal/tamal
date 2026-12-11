"""Shared by every API test."""

from collections.abc import Iterator

import pytest

from mermia_api.v1 import pos_strangers


@pytest.fixture(autouse=True)
def _forget_unknown_tokens() -> Iterator[None]:
    """#335: the limit on unknown device tokens lives in the process, keyed by address; every
    test client has the same address, so one test's random tokens must not hold back the next."""
    pos_strangers.reset()
    yield
    pos_strangers.reset()
