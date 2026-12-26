"""#1539 item 3 (proposed, recommended default): a join that carries a carried void.

Two tablets that still saw a dish live fold its bill C into two bills A and B of the table while a
person takes it off C; the tablet that rang it carries the take-off on to the copy on the bill the
server holds C merged into, say A (#1447). B's copy stays charged until A and B are joined: the
join carries A's carried void, nobody's PIN on it, onto B's copy. `carried_voids` then reads the
take-off behind A's void at its origin (`Joined.carries_origin`), when all of these hold:

- A's line is a fold copy the server held on A (`copy_of.Folds.made` on A as held: review round
  1, a line a tablet writes on a bill of its own backs nothing);
- its void is a person's carry: no authorization, no fold's `merged` move, at the instant and by
  the person of a `merged_in` event of A. Either the server held it so, unchanged, and did not
  hold A `permission_missing` or `identity_unverified` (it accepted the carry), or it is new with
  this push and the push comes from the device that rang the dish at the origin (only that tablet
  carries a raced take-off on, #1447; security round 1), so a carry and its join may come in one
  push and end the same;
- B's copy is a fold copy the server held from a bill C (`Folds.makers`), and C, as the server
  held it (not `identity_unverified`), holds a line of that version with the same dish and
  `sent_at`, taken off by a person before A's carry (or up to the clock tolerance after it), with
  a void that would be allowed on B's copy (`flags.may_void`).

Anything short of that stays held. The residual grows by one copy (security round 1): the tablet
that rang a dish taken off with a manager's PIN, modified, can fold C into A and into B after the
take-off with copies it sends to the kitchen again, carry onto A (#1447's residual) and join A
into B, so two cooked dishes per take-off leave with no PIN; the corte counts the second as a
void of its own (below), so it shows. The server's receive times (#1539 items 4 and 7) are the
way to order the folds against the take-off."""

import datetime as dt
from collections.abc import Callable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderEventKind, OrderLine, SyncFlag
from tamal_pos_core.copy_of import MERGED, Folds, before_join
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.identity import Act, void_act

type Proven = Callable[[Act], bool]

# TODO: #1565 the corte ties a carry only to the take-off on the joined bill, so a carry of a
# carry counts once more than the dish (`corte_voids.carried_once`); tie it to its origin too.


def taken_off(
    line: OrderLine, held: Order | None, kept: Mapping[UUID, OrderLine], proven: Proven
) -> bool:
    """L's void stands: the server held it unchanged (`kept`: its lines by id), or this push
    proves it."""
    assert line.void is not None
    was = kept.get(line.id)
    if (
        held is not None
        and was is not None
        and was.void == line.void
        and SyncFlag.identity_unverified not in held.flags
    ):
        return True
    return proven(void_act(line.id, line.void))


def _marks(order: Order) -> frozenset[tuple[dt.datetime, UUID]]:
    return frozenset((e.at, e.by) for e in order.events if e.kind is OrderEventKind.merged_in)


class Joined:
    """The bill A a join brings into the bill that stays, as pushed and as the server held it,
    read once per push (security round 1: never per pair of lines)."""

    def __init__(self, pushed: Order, held: Order, bills: Mapping[UUID, Order]) -> None:
        self._folds = Folds(held, bills)
        self._lines = {x.id: x for x in held.lines}
        self._held_marks = _marks(held)
        self._marks = _marks(pushed)
        self._accepted = not {SyncFlag.permission_missing, SyncFlag.identity_unverified} & set(
            held.flags
        )

    def _carry_stands(self, line: OrderLine, rang_here: bool) -> bool:
        carry = line.void
        assert carry is not None
        was = self._lines.get(line.id)
        if was is not None and was.void == carry:
            return self._accepted and (carry.at, carry.by) in self._held_marks
        return rang_here and (carry.at, carry.by) in self._marks

    def carries_origin(
        self,
        copy: OrderLine,
        version: UUID,
        line: OrderLine,
        target: Folds,
        staff: Staff | None,
        tolerance: dt.timedelta,
        device: UUID | None,
    ) -> bool:
        """`line`, on this bill and carrying `version`, holds a person's carry whose origin
        take-off would be allowed on `copy`, the copy of `version` on the bill `target` holds
        (see the module)."""
        carry = line.void
        assert carry is not None
        if (
            carry.authorized_by is not None
            or carry.reason_code == MERGED
            or not self._folds.made(line, version, target.target_id)
        ):
            return False
        for source, lines in target.makers(copy, version, self._folds.target_id):
            if SyncFlag.identity_unverified in source.flags:
                continue
            for x in lines:
                if (
                    x.void is not None
                    and x.void.reason_code != MERGED
                    and x.sent_at == copy.sent_at
                    and before_join(x.void, carry.at, tolerance)
                    and may_void(staff, copy, x.void)
                    and self._carry_stands(line, device is not None and x.device_id == device)
                ):
                    return True
        return False
