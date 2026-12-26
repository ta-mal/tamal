"""#1539 item 3 (proposed, recommended default): a join that carries a carried void.

Two tablets that still saw a dish live fold its bill C into two bills A and B of the table while a
person takes it off C; the tablet that rang it carries the take-off on to the copy on the bill the
server holds C merged into, say A (#1447). B's copy stays charged until A and B are joined: the
join carries A's carried void, nobody's PIN on it, onto B's copy. `carried_voids` then reads the
take-off behind A's void at its origin: the void on A is a person's carry (no authorization, not
a fold's `merged` move) the server held unchanged or this push proves (`taken_off`: its person's
PIN session, so a carry and its join may come in one push and end the same), B's copy is a fold
copy the server held from a bill C (`copy_of.Folds.makers`), and C holds a line of that version
with the same dish and `sent_at`, taken off by a person before A's carry, with a void the server
held or this push proves that would be allowed on B's copy (`flags.may_void`). Any carry with no
such take-off stays held. What a modified tablet can reach this way is what a join from C could
reach directly: the copies of a dish a person took off at its origin, each a fold copy the
server held."""

import datetime as dt
from collections.abc import Callable, Mapping
from uuid import UUID

from tamal_contracts.pos import Order, OrderLine, SyncFlag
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


def carries_origin(
    copy: OrderLine,
    version: UUID,
    line: OrderLine,
    folds: Folds,
    joined: UUID,
    staff: Staff | None,
    proven: Proven,
    tolerance: dt.timedelta,
) -> bool:
    """`line`, of the bill `joined` and carrying `version`, holds a person's carry whose origin
    take-off would be allowed on `copy`, the copy of `version` on the bill that stays (see the
    module). The caller checks that `line`'s void stands (`taken_off`)."""
    carry = line.void
    assert carry is not None
    if carry.authorized_by is not None or carry.reason_code == MERGED:
        return False
    for source, lines in folds.makers(copy, version, joined):
        kept = {x.id: x for x in source.lines}
        for x in lines:
            if (
                x.void is not None
                and x.void.reason_code != MERGED
                and x.sent_at == copy.sent_at
                and before_join(x.void, carry.at, tolerance)
                and may_void(staff, copy, x.void)
                and taken_off(x, source, kept, proven)
            ):
                return True
    return False
