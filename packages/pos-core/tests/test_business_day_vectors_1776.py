"""#1776: the business date of an instant at a location (contract section 1, rule 4), the day
Caja and every order's `business_date` use.

The cases are the contract's (`packages/api-contracts/vectors/business_day.json`): the tablet
(`apps/app/src/local/businessDay.vectors.test.ts`) runs the same ones, so both sides always
agree on the day, cutoffs with seconds and summer time included.
"""

import datetime as dt
import json
from pathlib import Path
from typing import Any

import pytest

from tamal_pos_core.context import business_date

VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/business_day.json").read_text()
)


@pytest.mark.parametrize("case", VECTORS["cases"], ids=lambda c: c["name"])
def test_the_business_date_is_the_vectors(case: dict[str, Any]) -> None:
    at = dt.datetime.fromisoformat(case["at"])
    cutoff = dt.time.fromisoformat(case["cutoff"])
    assert business_date(at, case["timezone"], cutoff).isoformat() == case["business_date"]


def test_the_vectors_cover_the_edges() -> None:
    names = " ".join(c["name"] for c in VECTORS["cases"])
    for edge in ("seconds", "fraction", "summer time", "midnight", "offset"):
        assert edge in names
