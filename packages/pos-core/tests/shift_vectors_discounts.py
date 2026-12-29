"""#1800 (proposed, recommended default "descuentos-en-corte"): the shared corte case of the listed
discounts (see `build_shift_vectors.py`). The server and the tablet list each discount that is not
a dish's courtesy with its bill, reason, people and time, and sum the discounts and the courtesies
by reason, so the subtotals add up to `discounts` and `courtesies`."""

from typing import Any

from pos_documents import shift
from test_corte_discounts_1800 import S1, _day


def corte_discounts() -> list[tuple[Any, ...]]:
    return [
        (
            "corte_discounts",
            "Mesa 1: a 50 % staff meal on the whole bill. Mesa 2: 10 % off one dish, 1 of 2 "
            "Gringas comped and $20.00 off the bill for a complaint (shared over what is left). "
            "Mesa 3: a whole birthday courtesy. The three discounts are listed (the whole "
            "bill's first at an equal instant), and `discount_reasons` with `courtesies` add up "
            "to `discounts`.",
            S1, [shift(1)], _day(), [], [],
        )
    ]  # fmt: skip
