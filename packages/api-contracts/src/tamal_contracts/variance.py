"""TM-208: what a closed count found, from its lines (contract section 3, "Inventory"). The real API
reads them from the database and the mock from its memory; both add them up here."""

import datetime as dt
from collections.abc import Sequence
from decimal import Decimal
from uuid import UUID

from tamal_contracts import inventory as inv
from tamal_contracts.money import round_half_up


def over_tolerance(expected: Decimal, difference: Decimal, tolerance_pct: Decimal) -> bool:
    """More than the tolerance, never exactly it. Where nothing (or less) was expected there is no
    percentage to forgive: any difference is over."""
    return abs(difference) * 100 > tolerance_pct * max(expected, Decimal(0))


def _sum(lines: Sequence[inv.VarianceLine], *, over: bool = False) -> int:
    return sum(x.difference_value or 0 for x in lines if x.over_tolerance or not over)


def variance(
    count_id: UUID,
    location_id: UUID,
    closed_at: dt.datetime,
    lines: Sequence[inv.VarianceLine],
    areas: Sequence[tuple[UUID, str]],
) -> inv.Variance:
    """Most money missing first. Every total is a sum of the lines' centavos, so the areas (in the
    order given, then what has none) add up to it; a line with no cost adds nothing."""
    lines = sorted(lines, key=lambda x: (x.difference_value or 0, x.name, x.ingredient_id))
    counted = sum(round_half_up(x.counted_qty * (x.unit_cost or 0) * 100) for x in lines)
    groups = []
    for area, name in [*areas, (None, "Sin área")]:
        own = [x for x in lines if x.storage_area_id == area]
        if own:
            groups.append(
                inv.VarianceGroup(
                    storage_area_id=area,
                    name=name,
                    difference_value=_sum(own),
                    over_tolerance_value=_sum(own, over=True),
                )
            )
    return inv.Variance(
        count_id=count_id,
        location_id=location_id,
        closed_at=closed_at,
        expected_value=counted - _sum(lines),
        counted_value=counted,
        difference_value=_sum(lines),
        over_tolerance_value=_sum(lines, over=True),
        by_area=groups,
        lines=lines,
    )
