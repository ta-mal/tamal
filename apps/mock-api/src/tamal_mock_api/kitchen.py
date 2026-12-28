"""#1837 (contract v0.225.0, proposed, "ultima-llamada"): the kitchen's last call and its close.

One mark of the location's kitchen with its own clock: the latest stands in any order of arrival
(`tamal_pos_core.kitchen`, the database's rule too). What holds now is read from it with the
mock's clock; nothing runs at the closing time. Every mark ends by itself at the start of the demo
location's next business day.

Mock only: the mark is kept per `X-Mock-Scope`. Browser tests share one mock, so a test that
closes the kitchen (from a scoped context) closes it for itself only, and the other tests running
beside it (no scope) keep an open kitchen.
"""

import datetime as dt
from dataclasses import dataclass, field

from tamal_contracts.identity import Location
from tamal_contracts.kitchen import KitchenState, KitchenStatus
from tamal_pos_core.kitchen import (
    KitchenMark,
    closes_at,
    kitchen_ends_at,
    kitchen_mark_stands,
    kitchen_status,
)


@dataclass(slots=True)
class KitchenBook:
    """The standing kitchen mark of each scope, with when it ends by itself."""

    marks: dict[str | None, tuple[KitchenMark, dt.datetime]] = field(default_factory=dict)

    def mark(
        self, scope: str | None, incoming: KitchenMark, location: Location
    ) -> tuple[KitchenMark, dt.datetime, bool]:
        """Stand `incoming` over what the scope holds when it wins by the rule; the mark that
        stands, its end and whether `incoming` is it."""
        held = self.marks.get(scope)
        if held is not None and not kitchen_mark_stands(held[0], incoming):
            return held[0], held[1], False
        ends = kitchen_ends_at(incoming.changed_at, location.timezone, location.business_day_cutoff)
        self.marks[scope] = (incoming, ends)
        return incoming, ends, True

    def status(self, scope: str | None) -> KitchenStatus:
        """The document of what stands, as a snapshot and every pull carry it."""
        held = self.marks.get(scope)
        if held is None:
            return KitchenStatus(state=KitchenState.open)
        return document(*held)

    def closed(self, scope: str | None, now: dt.datetime) -> bool:
        """Whether the kitchen reads closed at `now` (the mock's clock)."""
        held = self.marks.get(scope)
        if held is None:
            return False
        return kitchen_status(held[0], held[1], now)[0] is KitchenState.closed


def document(mark: KitchenMark, ends: dt.datetime) -> KitchenStatus:
    return KitchenStatus(
        state=mark.state,
        changed_at=mark.changed_at,
        minutes=mark.minutes,
        closes_at=closes_at(mark),
        ends_at=None if mark.state is KitchenState.open else ends,
        by=mark.by,
    )
