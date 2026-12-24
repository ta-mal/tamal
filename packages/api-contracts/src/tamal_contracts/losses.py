"""TM-210: the money a restaurant lost between two days, each peso once (contract section 4). The
real API reads the facts from the database and the mock from its memory; both add them up here.

Every location is worked out on its own and then added, so what one has left over never pays for
what another is missing."""

import datetime as dt
from collections.abc import Iterable, Sequence
from dataclasses import dataclass
from decimal import ROUND_HALF_UP, Decimal
from uuid import UUID

from tamal_contracts import finance as f
from tamal_contracts.common import BaseUnit
from tamal_contracts.money import round_half_up

RISE = Decimal("1.2")
_NONE = Decimal(0)


@dataclass(frozen=True)
class Counted:
    """An ingredient of a closed count, as its variance has it."""

    location_id: UUID
    count_id: UUID
    closed_at: dt.datetime
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    difference_qty: Decimal
    difference_value: int | None
    over_tolerance: bool

    @property
    def matters(self) -> bool:
        """What the Conteos screen adds up: half a gram or a twentieth of a piece is rounding."""
        least = Decimal("0.05" if self.base_unit == "pza" else "0.5")
        return self.over_tolerance and abs(self.difference_qty) >= least


@dataclass(frozen=True)
class Wasted:
    """An ingredient of a waste entry, what was undone off. `at` is when it was written down: that
    is when it took its cost."""

    location_id: UUID
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    at: dt.datetime
    qty: Decimal
    value: int


@dataclass(frozen=True)
class Bought:
    """An ingredient of a standing purchase that set its cost: what was paid for, without IVA."""

    location_id: UUID
    purchase_id: UUID
    document_date: dt.date
    at: dt.datetime
    ingredient_id: UUID
    name: str
    base_unit: BaseUnit
    qty: Decimal
    paid: int
    old_unit_cost: Decimal
    new_unit_cost: Decimal


@dataclass
class _Lost:
    """Missing in a count (or found again, below zero) or wasted, and what no rise has taken yet."""

    at: dt.datetime
    qty: Decimal
    value: int
    left: Decimal

    def carries(self, b: Bought) -> bool:
        """Lost since that purchase and at more than the cost before it, so its rise is in `value`.
        In centavos: the unit cost of 3 g is off by the rounding of its value."""
        return self.at >= b.at and abs(self.value) > round_half_up(
            b.old_unit_cost * abs(self.qty) * 100
        )


def is_rise(old: Decimal, new: Decimal) -> bool:
    """20 % or more, the ratio rounded to four decimals because a cost is: as the alerts."""
    return old > 0 and (new / old).quantize(Decimal("0.0001"), ROUND_HALF_UP) >= RISE


def _by_ingredient(rows: Iterable[tuple[UUID, str, BaseUnit, Decimal, int, int]]) -> f.LossPart:
    """(id, name, base unit, quantity, times, centavos), added up by ingredient."""
    lines: dict[UUID, f.LossLine] = {}
    for id, name, unit, qty, times, value in rows:
        old = lines.get(id)
        lines[id] = f.LossLine(
            ingredient_id=id,
            name=name,
            base_unit=unit,
            qty=qty + (old.qty if old else 0),
            times=times + (old.times if old else 0),
            value=value + (old.value if old else 0),
        )
    kept = sorted(lines.values(), key=lambda x: (-x.value, x.name, x.ingredient_id))
    return f.LossPart(value=sum(x.value for x in kept), lines=kept)


def losses(
    location_id: UUID | None,
    start: dt.date,
    end: dt.date,
    locations: Sequence[UUID],
    counted: Sequence[Counted],
    wasted: Sequence[Wasted],
    bought: Sequence[Bought],
) -> f.LossReport:
    """`locations` are the ones asked for; the facts are theirs, of those days."""
    counts: dict[tuple[UUID, UUID], list[Counted]] = {}
    for c in counted:
        if c.matters:
            counts.setdefault((c.location_id, c.ingredient_id), []).append(c)
    short = {
        key: found
        for key, found in counts.items()
        if sum(c.difference_qty for c in found) < 0
        and sum(c.difference_value or 0 for c in found) < 0
    }

    lost: dict[tuple[UUID, UUID], list[_Lost]] = {}
    for key, found in short.items():
        lost[key] = [
            _Lost(c.closed_at, -c.difference_qty, -c.difference_value, -c.difference_qty)
            for c in found
            if c.difference_value is not None
        ]
    for w in wasted:
        if w.value:
            row = _Lost(w.at, w.qty, w.value, w.qty)
            lost.setdefault((w.location_id, w.ingredient_id), []).append(row)

    rises = []
    # the newest first: what is lost is of the last goods in, and only what is left of it goes on to
    # the rise before
    for b in sorted(bought, key=lambda b: b.at, reverse=True):
        if not is_rise(b.old_unit_cost, b.new_unit_cost):
            continue
        carry = [x for x in lost.get((b.location_id, b.ingredient_id), []) if x.carries(b)]
        elsewhere = rest = min(b.qty, max(_NONE, sum((x.left for x in carry), _NONE)))
        for x in carry:
            used = min(rest, max(_NONE, x.left))
            x.left -= used
            rest -= used
        left = b.qty - elsewhere
        # from what was paid, not from the rounded unit cost: 30 kg for $1,000 is $1,000
        value = round_half_up(b.paid * left / b.qty - b.old_unit_cost * left * 100)
        if value > 0:
            rises.append(
                f.PriceRiseLine(
                    ingredient_id=b.ingredient_id,
                    name=b.name,
                    base_unit=b.base_unit,
                    purchase_id=b.purchase_id,
                    document_date=b.document_date,
                    old_unit_cost=b.old_unit_cost,
                    new_unit_cost=b.new_unit_cost,
                    qty=b.qty,
                    counted_elsewhere_qty=elsewhere,
                    value=value,
                )
            )
    rises.sort(key=lambda x: (-x.value, x.name, x.purchase_id))

    shortage = _by_ingredient(
        (
            found[0].ingredient_id,
            found[0].name,
            found[0].base_unit,
            -sum((c.difference_qty for c in found), _NONE),
            len(found),
            -sum(c.difference_value or 0 for c in found),
        )
        for found in short.values()
    )
    waste = _by_ingredient(
        (w.ingredient_id, w.name, w.base_unit, w.qty, 1, w.value) for w in wasted if w.value
    )
    price_rises = f.PriceRisePart(value=sum(x.value for x in rises), lines=rises)
    has_count = {c.location_id for c in counted}
    return f.LossReport(
        location_id=location_id,
        start=start,
        end=end,
        counted_location_ids=[x for x in locations if x in has_count],
        uncounted_location_ids=[x for x in locations if x not in has_count],
        total=shortage.value + waste.value + price_rises.value if has_count else None,
        shortage=shortage if has_count else None,
        waste=waste,
        price_rises=price_rises,
    )
