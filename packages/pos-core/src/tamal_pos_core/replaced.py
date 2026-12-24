"""Lines that replace one another: which one counts.

A line that was not sent yet is changed by adding another line that names it
(`replaces_line_id`), never by rewriting it. Two devices can do that to the same line at the
same time, and each one's new line would then stand beside the other's. So the lines that
come from one original form a family, and of a family only one line counts:

- a line that a person voided never counts, as always;
- if a station already received some of them (`sent_at`), those count, because someone is
  cooking them, and the ones nobody sent are superseded;
- otherwise, of the lines no other live line of the family names (#1440: a line beats the one
  it replaces whatever their clocks), the one created last counts (#1445: a fold's copy as
  created when its version was born), and the others are superseded.

`superseded_by` is worked out again on every merge from what the lines are, like an amount:
nothing is written once and remembered, so the answer does not depend on who arrived first.
"""

import datetime as dt
from collections.abc import Callable, Mapping, Sequence
from uuid import UUID

from tamal_contracts.pos import OrderLine


def _root_of(line: OrderLine, by_id: dict[UUID, OrderLine]) -> UUID:
    """The original line of a family: follow `replaces_line_id` back as far as it goes. A
    loop a broken client made is its own original. #1440 (proposed, recommended default): a
    line that names one the order does not have is of the family keyed by that id, so the
    copies a fold made of two versions of one dish (each naming the dish's first copy on this
    order, which no fold may have brought) are one family and count once."""
    seen = {line.id}
    current = line
    while current.replaces_line_id is not None:
        before = by_id.get(current.replaces_line_id)
        if before is None:
            return current.replaces_line_id
        if before.id in seen:
            break
        seen.add(before.id)
        current = before
    return current.id


def families(lines: Sequence[OrderLine]) -> dict[UUID, list[OrderLine]]:
    """The lines grouped by the original they come from. A line nobody replaced is alone."""
    by_id = {line.id: line for line in lines}
    grouped: dict[UUID, list[OrderLine]] = {}
    for line in lines:
        grouped.setdefault(_root_of(line, by_id), []).append(line)
    return grouped


type Births = Mapping[UUID, dt.datetime]
_NONE: Births = {}


def _born(births: Births) -> Callable[[OrderLine], tuple[dt.datetime, UUID]]:
    """#1445 (proposed, recommended default): a line by when its version was born: a fold's
    copy by the birth its `merged_in` event names (`copy_of.births`), any other by `created_at`.
    So of two unsent changes of one dish that two tablets folded apart, the one made last counts,
    not the one folded last."""
    return lambda line: (births.get(line.id, line.created_at), line.id)


def standing(family: Sequence[OrderLine], births: Births = _NONE) -> list[OrderLine]:
    """The lines of a family that count: the ones a station received, or else the one
    born last. None when every one was voided."""
    candidates = [line for line in family if line.void is None]
    sent = [line for line in candidates if line.sent_at is not None]
    if sent or not candidates:
        return sent
    # #1440 (proposed, recommended default): a line beats every line it names, whatever their
    # clocks: a copy two tablets wrote under one id keeps the `created_at` of the push the
    # server got first, so only the newest versions of each chain are compared.
    named = {line.replaces_line_id for line in candidates}
    newest = [line for line in candidates if line.id not in named] or candidates
    return [max(newest, key=_born(births))]


def with_superseded(lines: Sequence[OrderLine], births: Births = _NONE) -> list[OrderLine]:
    """The lines with `superseded_by` set where another line of their family counts in their
    place, and cleared everywhere else. `births`: when each copy's version was born."""
    answer: dict[UUID, UUID | None] = {}
    for family in families(lines).values():
        stand = standing(family, births)
        keeps = {line.id for line in stand}
        # When several were sent, the last of them is the one the others point at.
        last = max(stand, key=_born(births)).id if stand else None
        for line in family:
            superseded = line.void is None and line.id not in keeps
            answer[line.id] = last if superseded else None
    return [
        line
        if line.superseded_by == answer[line.id]
        else line.model_copy(update={"superseded_by": answer[line.id]})
        for line in lines
    ]


def families_with_two_standing(lines: Sequence[OrderLine]) -> bool:
    """Two lines of one family were both sent to a station: the kitchen is making both."""
    return any(len(standing(family)) > 1 for family in families(lines).values())
