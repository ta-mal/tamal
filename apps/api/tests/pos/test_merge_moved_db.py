"""#626 (proposed) against the database: a table merge's void is a move only when the order it
was merged into holds a copy of the line, and the server looks at that order as it holds it.

Pedro rings a taco on table 1 (order A) and sends it to the kitchen. At minute 10 he merges
table 1 into table 2 (order B): B with its copy reaches the server in one push, and A, merged,
with the taco voided at the merge's instant (marked prepared by the tablet), in the next. The
server finds the copy on the stored B: the void is stored not prepared and needs no `pos.void`.
Without the copy the dish is on no order: the void stays as sent and a waiter needs a manager.
"""

from uuid import uuid4

import pytest
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResponse

pytestmark = [pytest.mark.db]


def _merge(rig: Rig, *, copied: bool) -> tuple[p.Order | None, PushResponse]:
    """A as the server holds it after the merge, and the answer to the push that brought A."""
    tablet, pedro = rig.device(), rig.person("waiter")
    check, b_check, merge = uuid4(), uuid4(), at(10)
    taco = rig.line(tablet, check, pedro, t=1).model_copy(update={"sent_at": at(1)})
    a = rig.order(tablet, pedro, [taco], check=check, t=1)
    rig.push(tablet, orders=[a])

    def event(kind: p.OrderEventKind) -> p.OrderEvent:
        return p.OrderEvent(id=uuid4(), kind=kind, at=merge, by=pedro, device_id=tablet)

    copy = taco.model_copy(update={"id": uuid4(), "check_id": b_check, "created_at": merge})
    b = rig.order(tablet, pedro, [copy] if copied else [], check=b_check, t=10,
                  events=[event(p.OrderEventKind.merged_in)])  # fmt: skip
    rig.push(tablet, orders=[b])
    gone = p.LineVoid(at=merge, by=pedro, reason_code="union_de_mesas", was_prepared=True)
    a_merged = rig.order(
        tablet, pedro, [taco.model_copy(update={"void": gone})], check=check, t=10, id=a.id,
        folio=a.folio, merged_into_order_id=b.id, events=[event(p.OrderEventKind.merged_out)],
    )  # fmt: skip
    answer = rig.push(tablet, orders=[a_merged])
    return rig.stored(a.id), answer


def test_a_copy_the_server_already_holds_makes_the_merge_a_move(rig: Rig) -> None:
    stored, answer = _merge(rig, copied=True)
    assert stored is not None and stored.lines[0].void is not None
    assert stored.lines[0].void.was_prepared is False
    assert p.SyncFlag.permission_missing not in answer.results[0].flags


def test_with_no_copy_the_void_stays_as_sent_and_needs_the_permission(rig: Rig) -> None:
    stored, answer = _merge(rig, copied=False)
    assert stored is not None and stored.lines[0].void is not None
    assert stored.lines[0].void.was_prepared is True
    assert p.SyncFlag.permission_missing in answer.results[0].flags
