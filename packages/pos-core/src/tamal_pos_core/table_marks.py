"""#1923 (proposed, v0.246.0, recommended default "apartar-mesa"): which hold and which service
mark of a table stand, in any order of arrival (contract section 5.15).

Each is a fact with its own clock: the later `changed_at` wins. At an equal clock the one that
sorts last wins, by fixed rules that mean nothing but pick the same one everywhere: a hold over
no hold, then the later hour, then the greater name (by code point), then the greater person;
out of service over in service, then the greater person. The same mark sent twice stands again
and changes nothing.

The cases are the contract's (`packages/api-contracts/vectors/table_marks.json`): the mock, the
database (`app.pos_set_table_mark`) and the tablet (`apps/app/src/local/tableMarks.ts`) run them.
"""

import datetime as dt
from collections.abc import Iterable
from dataclasses import dataclass
from uuid import UUID


@dataclass(frozen=True, slots=True)
class HoldMark:
    """A hold of a table: `held` false takes it off (hour and name are then none)."""

    held: bool
    changed_at: dt.datetime
    held_for: str | None = None
    name: str | None = None
    by: UUID | None = None


@dataclass(frozen=True, slots=True)
class ServiceMark:
    """Whether a table is out of service."""

    out_of_service: bool
    changed_at: dt.datetime
    by: UUID | None = None


def _hold_order(mark: HoldMark) -> tuple[dt.datetime, int, str, str, str]:
    if not mark.held:
        return (mark.changed_at, 0, "", "", "" if mark.by is None else str(mark.by))
    return (
        mark.changed_at,
        1,
        mark.held_for or "",
        mark.name or "",
        "" if mark.by is None else str(mark.by),
    )


def _service_order(mark: ServiceMark) -> tuple[dt.datetime, int, str]:
    return (mark.changed_at, int(mark.out_of_service), "" if mark.by is None else str(mark.by))


def hold_stands(held: HoldMark | None, incoming: HoldMark) -> bool:
    """Whether `incoming` becomes the hold that stands over `held` (None: none yet)."""
    return held is None or _hold_order(incoming) >= _hold_order(held)


def service_stands(held: ServiceMark | None, incoming: ServiceMark) -> bool:
    """Whether `incoming` becomes the service mark that stands over `held` (None: none yet)."""
    return held is None or _service_order(incoming) >= _service_order(held)


def settle_hold(held: HoldMark | None, marks: Iterable[HoldMark]) -> HoldMark | None:
    """The hold that stands after `marks` arrive in this order over `held`."""
    standing = held
    for mark in marks:
        if hold_stands(standing, mark):
            standing = mark
    return standing


def settle_service(held: ServiceMark | None, marks: Iterable[ServiceMark]) -> ServiceMark | None:
    """The service mark that stands after `marks` arrive in this order over `held`."""
    standing = held
    for mark in marks:
        if service_stands(standing, mark):
            standing = mark
    return standing
