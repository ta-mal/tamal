"""#362 and #363 against the database (contract 03 v0.8.1, section 5.1 rule 6 and 5.9).

One tablet that three people share. The cashier closes the shift; a manager recounts on the
same tablet and it stands; another cashier then recounts there: the shift is held (#363), the
manager's count is still stored apart from the tablet's values (`pos_shift.recount`, #362),
the back office's read shows it, and the owner picks it without a reason (a tablet sent it).

Money in centavos: 100500 is $1,005.00.
"""

from typing import Any
from uuid import UUID, uuid4

import pytest
from psycopg.types.json import Jsonb
from push_rig import Rig, at
from test_shift_clear_db import clear, seq_of
from test_shift_conflict_db import closed, opened, pushed, stored_shift

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import standing_count

pytestmark = pytest.mark.db

CONFLICT = SyncFlag.sync_conflict
CLOSED_COUNT, MANAGERS_COUNT, OTHERS_COUNT = 100500, 100300, 100100


def recount(shift: p.Shift, minutes: float, by: UUID, counted: int) -> p.Shift:
    assert shift.close is not None
    close = shift.close.model_copy(
        update={
            "at": at(minutes),
            "by": by,
            "counted_cash": counted,
            "difference": counted - shift.close.expected_cash,
            "recount_reason": "Recontado",
        }
    )
    return shift.model_copy(update={"close": close, "updated_at": close.at})


def counts(shift: p.Shift) -> list[int]:
    return [r.close.counted_cash for r in shift.received if r.close]


@pytest.fixture
def shared(rig: Rig) -> tuple[UUID, UUID, UUID, UUID]:
    """One tablet where the cashier, a manager and another cashier each typed their PIN."""
    tablet = rig.device()
    cashier, manager, other = rig.person("cashier"), rig.person("manager"), rig.person("cashier")
    rig.push(
        tablet, sessions=[rig.session(tablet, who, at(-40)) for who in (cashier, manager, other)]
    )
    return tablet, cashier, manager, other


def test_a_shared_tablets_next_recount_holds_and_keeps_the_managers_count(
    rig: Rig, shared: tuple[UUID, UUID, UUID, UUID]
) -> None:
    tablet, cashier, manager, other = shared
    shift = closed(opened(uuid4(), tablet, cashier, 100000, rig), 60, cashier, CLOSED_COUNT)
    assert pushed(rig, tablet, shift) == ("applied", [])
    assert pushed(rig, tablet, recount(shift, 62, manager, MANAGERS_COUNT)) == ("merged", [])
    stood = stored_shift(rig, shift.id)
    assert stood.recount is not None and standing_count(stood) == MANAGERS_COUNT

    # another cashier recounts on the same tablet: held, and the manager's count stays stored
    assert pushed(rig, tablet, recount(shift, 64, other, OTHERS_COUNT)) == ("merged", [CONFLICT])
    held = stored_shift(rig, shift.id)
    assert standing_count(held) == CLOSED_COUNT  # the kept close, while held
    assert MANAGERS_COUNT not in counts(held)  # the tablet's slot moved on ...
    assert held.recount is not None and held.recount.close is not None
    assert held.recount.close.counted_cash == MANAGERS_COUNT  # ... the standing recount did not
    assert (held.recount.device_id, held.recount.close.by) == (tablet, manager)

    # the manager's count sent again is not new
    assert pushed(rig, tablet, recount(shift, 62, manager, MANAGERS_COUNT)) == (
        "unchanged",
        [CONFLICT],
    )

    # the owner picks the manager's count with no reason: a tablet sent it
    done = clear(
        rig, shift.id, seq_of(rig, shift.id), opening_float=100000, counted_cash=MANAGERS_COUNT
    )
    assert done.code == "cleared"
    after: Any = rig.conn.execute(
        """select after from public.audit_log where entity_id = %s
           and action = 'pos_shift.conflict_cleared'""",
        (shift.id,),
    ).fetchone()
    rig.conn.rollback()
    assert after is not None and after[0]["sent_by_a_device"] is True
    assert standing_count(stored_shift(rig, shift.id)) == MANAGERS_COUNT


def test_the_write_refuses_to_drop_a_stored_recount(
    rig: Rig, shared: tuple[UUID, UUID, UUID, UUID]
) -> None:
    tablet, cashier, manager, _ = shared
    shift = closed(opened(uuid4(), tablet, cashier, 100000, rig), 60, cashier, CLOSED_COUNT)
    pushed(rig, tablet, shift)
    pushed(rig, tablet, recount(shift, 62, manager, MANAGERS_COUNT))
    document = stored_shift(rig, shift.id).model_copy(update={"recount": None})
    with pytest.raises(Exception, match="recount"):
        rig.conn.execute(
            "select app.pos_push_write_shift(%s, %s)",
            (tablet, Jsonb(document.model_dump(mode="json"))),
        )
    rig.conn.rollback()
