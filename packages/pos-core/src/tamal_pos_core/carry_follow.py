"""TM-2184 (proposed, recommended default): a discount carried by a change follows its source.

TM-2117 lets Cambiar carry a dish's discount onto the new version (`replaces_line_id`) when it
charges the same: the same dish, count and gross. The carried discount keeps the clock it had
(`changed_at.discount`). Meanwhile another tablet that had not heard of the change may take the
discount off the old version, or give another one there with the manager's PIN, with a later
clock. That later change reaches the version that counts: a line whose discount was ever written
that charges the same as the line it replaces takes that line's discount, with its clock, when the
source's clock is later. So for a dish the later clock wins whichever tablet arrives first, as for
any fact of one line.

Worked out on every merge from what the lines are, like `superseded_by`: it only copies a value
with a later clock, so joining a document with itself changes nothing.
"""

import datetime as dt
from collections.abc import Mapping, Sequence
from uuid import UUID

from tamal_contracts.money import line_gross
from tamal_contracts.pos import OrderLine

_NEVER = dt.datetime.min.replace(tzinfo=dt.UTC)  # the clock of a discount nobody changed


def discount_clock(line: OrderLine) -> dt.datetime:
    """When the line's discount was last given or taken off; "as created" sorts first."""
    return line.changed_at.discount or _NEVER


def charges_the_same(source: OrderLine, line: OrderLine) -> bool:
    """The same dish, count and gross: a version a discount may be carried onto (TM-2117)."""
    return (
        source.menu_item_id == line.menu_item_id
        and source.qty == line.qty
        and line_gross(source) == line_gross(line)
    )


def follows(source: OrderLine, line: OrderLine) -> bool:
    """`line`, which names `source`, takes the source's discount: its own discount fact was ever
    written (it has a discount, or a clock: one taken off, or one that followed before, so a
    removal followed once still follows a later discount, in any order of pushes), it charges
    the same, and the source's discount changed later than the line's own. A version made with
    no discount and never given one stays so."""
    return (
        (line.discount is not None or line.changed_at.discount is not None)
        and charges_the_same(source, line)
        and discount_clock(source) > discount_clock(line)
    )


def _followed(source: OrderLine, line: OrderLine) -> OrderLine:
    if not follows(source, line):
        return line
    clocks = line.changed_at.model_copy(update={"discount": source.changed_at.discount})
    return line.model_copy(update={"discount": source.discount, "changed_at": clocks})


def _settle(start: OrderLine, by_id: Mapping[UUID, OrderLine], done: dict[UUID, OrderLine]) -> None:
    """Settle `start` after the lines it comes from, walking up without recursion (a crafted
    chain may be long). A loop a broken client made follows nothing."""
    chain: list[tuple[OrderLine, UUID]] = []  # a line and the one it names, from `start` up
    seen: dict[UUID, int] = {}  # a line's place in `chain`
    current = start
    while current.id not in done:
        if current.id in seen:
            at = seen[current.id]
            for member, _ in chain[at:]:
                done[member.id] = member
            del chain[at:]
            break
        seen[current.id] = len(chain)
        named = current.replaces_line_id
        if named is None or named not in by_id:
            done[current.id] = current
            break
        chain.append((current, named))
        current = by_id[named]
    for line, named in reversed(chain):
        done[line.id] = _followed(done[named], line)


def with_discounts_followed(lines: Sequence[OrderLine]) -> list[OrderLine]:
    """The lines, each one that charges the same as the line it replaces with the later of the
    two discounts (`follows`)."""
    by_id = {line.id: line for line in lines}
    done: dict[UUID, OrderLine] = {}
    for line in lines:
        _settle(line, by_id, done)
    return [done[line.id] for line in lines]
