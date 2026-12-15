"""#962: a sum of centavos that stops at `MAX_CENTS`.

Each payment is inside the cap, but a rogue tablet can push many that together pass it. The
server never refuses a sale that already happened (contract section 5), so the corte must still
build: a sum at the cap reads "at least this much", and a person looks at the payments."""

from collections.abc import Iterable

from tamal_contracts.common import MAX_CENTS


def capped(amounts: Iterable[int]) -> int:
    """The sum of `amounts`, never above `MAX_CENTS`."""
    return min(sum(amounts), MAX_CENTS)
