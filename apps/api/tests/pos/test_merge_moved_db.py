"""#626 (proposed) against the database: a table merge's void is a move only when the push that
brings it also brings the copy on the other order.

Pedro rings a taco on table 1 (order A) and sends it to the kitchen. At minute 10 he merges
table 1 into table 2 (order B); the tablet marks the merge's void prepared. With B and its copy
in the same push the void is stored not prepared (the dish moved). With B and its copy stored by
an earlier push, the copy was no part of this merge: the void stays as sent. Either way a
waiter's void of a sent line still needs a manager (`permission_missing`).
"""

from uuid import uuid4

import pytest
from push_rig import Rig, at

from tamal_contracts import pos as p
from tamal_contracts.sync import PushResponse

pytestmark = [pytest.mark.db]


def _merge(rig: Rig, *, together: bool) -> tuple[p.Order | None, PushResponse]:
    """A as the server holds it after the merge, and the answer to the push that brought A."""
    tablet, pedro = rig.device(), rig.person("waiter")
    check, b_check, merge = uuid4(), uuid4(), at(10)
    taco = rig.line(tablet, check, pedro, t=1).model_copy(update={"sent_at": at(1)})
    a = rig.order(tablet, pedro, [taco], check=check, t=1)
    rig.push(tablet, orders=[a])

    def event(kind: p.OrderEventKind) -> p.OrderEvent:
        return p.OrderEvent(id=uuid4(), kind=kind, at=merge, by=pedro, device_id=tablet)

    copy = taco.model_copy(update={"id": uuid4(), "check_id": b_check, "created_at": merge})
    b = rig.order(tablet, pedro, [copy], check=b_check, t=10,
                  events=[event(p.OrderEventKind.merged_in)])  # fmt: skip
    gone = p.LineVoid(at=merge, by=pedro, reason_code="union_de_mesas", was_prepared=True)
    a_merged = rig.order(
        tablet, pedro, [taco.model_copy(update={"void": gone})], check=check, t=10, id=a.id,
        folio=a.folio, merged_into_order_id=b.id, events=[event(p.OrderEventKind.merged_out)],
    )  # fmt: skip
    if together:
        answer = rig.push(tablet, orders=[b, a_merged])
    else:
        rig.push(tablet, orders=[b])
        answer = rig.push(tablet, orders=[a_merged])
    (mine,) = [r for r in answer.results if r.id == a.id]
    return rig.stored(a.id), answer.model_copy(update={"results": [mine]})


def test_a_copy_in_the_same_push_makes_the_merge_a_move(rig: Rig) -> None:
    stored, answer = _merge(rig, together=True)
    assert stored is not None and stored.lines[0].void is not None
    assert stored.lines[0].void.was_prepared is False
    assert p.SyncFlag.permission_missing in answer.results[0].flags


def test_a_copy_stored_by_an_earlier_push_moves_nothing(rig: Rig) -> None:
    stored, answer = _merge(rig, together=False)
    assert stored is not None and stored.lines[0].void is not None
    assert stored.lines[0].void.was_prepared is True
    assert p.SyncFlag.permission_missing in answer.results[0].flags
