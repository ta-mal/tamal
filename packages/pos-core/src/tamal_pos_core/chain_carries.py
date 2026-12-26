"""#1539 item 3 (proposed, recommended default): a join that carries a carried void.

Two tablets that still saw a dish live fold its bill C into two bills A and B of the table while a
person takes it off C; the tablet that rang it carries the take-off on to the copy on the bill the
server holds C merged into, say A (#1447). B's copy stays charged until A and B are joined: the
join carries A's carried void, nobody's PIN on it, onto B's copy. `carried_voids` then reads the
take-off behind A's void at its origin (`Joined.carries_origin`), when all of these hold:

- A's line is a fold copy the server held on A (`copy_of.Folds.made` on A as held: review round
  1, a line a tablet writes on a bill of its own backs nothing);
- its void is a person's carry (no authorization, no fold's `merged` move) that A's own rules
  take as this push leaves A (`carried_voids` of A, which never reads a chain itself): a carry
  the server held and accepted, or one this push brings that #1447 or #1444 takes, so a carry and
  its join in one push end as when they come apart (review round 2);
- B's copy is a fold copy the server held from a bill C (`Folds.makers`), and C, as the server
  held it before this push (not `identity_unverified`), holds a line of that version with the
  same dish and `sent_at`, taken off by a person before A's carry (or up to the clock tolerance
  after it), with a void that would be allowed on B's copy (`flags.may_void`). A take-off on C
  that reaches the server in the push that carries it and joins A stays held (review round 2:
  pushed apart, B goes off); a tablet sends a take-off as it is made.

Anything short of that stays held. The residual grows by one copy (security rounds 1 and 2): once
A holds an accepted carry, any tablet, modified, can write a fold copy of that dish on B (the
#1444 residual: the server cannot tell it from a real fold) and join A into B; and the tablet that
rang a dish taken off with a manager's PIN can fold C into A and into B after the take-off with
copies it sends to the kitchen again, carry onto A (#1447's residual) and join A into B. Either
way two cooked dishes per take-off leave with no PIN. Since #1565 the corte counts an honest
chain once (`corte_voids.carried_once` ties B's carry to A's carry, itself tied to C's
take-off), so the second dish no longer shows there as a void of its own (proposed: an honest
chain counted twice was the common case, the forged one needs a modified tablet). The server's
receive times (#1539 items 4 and 7) are the way to order the folds against the take-off."""

import datetime as dt
from collections.abc import Callable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderLine, SyncFlag
from tamal_pos_core.copy_of import MERGED, Folds, before_join
from tamal_pos_core.flags import Staff, may_void
from tamal_pos_core.identity import Act, void_act

type Proven = Callable[[Act], bool]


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


class Joined:
    """The bill A a join brings into the bill that stays, as the server held it, and the carries
    its own rules take as this push leaves it (`accepted`, read at most once per push and only
    when a line needs it: security round 1, never per pair of lines)."""

    def __init__(
        self, held: Order, bills: Mapping[UUID, Order], accepted: Callable[[], frozenset[UUID]]
    ) -> None:
        self._folds = Folds(held, bills)
        self._read = accepted
        self._accepted: frozenset[UUID] | None = None

    def _carry_stands(self, line: OrderLine) -> bool:
        if self._accepted is None:
            self._accepted = self._read()
        return line.id in self._accepted

    def carries_origin(
        self,
        copy: OrderLine,
        version: UUID,
        line: OrderLine,
        target: Folds,
        staff: Staff | None,
        tolerance: dt.timedelta,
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
                    and self._carry_stands(line)
                ):
                    return True
        return False
