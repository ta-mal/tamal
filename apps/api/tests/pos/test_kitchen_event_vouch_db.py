"""#1580 (proposed, recommended default): a manager vouches for a kitchen event the server marked
(`event_vouched`, migration 20261226050000). The database stores the vouch like any event and
answers its mark; the marked event keeps its own. A vouch whose authorizer holds `pos.void`, with
the proof of the manager's PIN, makes a forged-looking "Revisado" count, in either order of
arrival; one whose authorizer lacks `pos.void` is stored, flagged and marked, and counts nothing.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, verifier_key
from sales_rig import edited, on, paid_order
from test_kitchen_event_proof_db import PEANUT, _checked, _forged_push
from test_push_sync_numbers_db import pushed

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import allergy_checked_at

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 2)


def _vouch(
    rig: Rig, device: UUID, by: UUID, manager: UUID, order: UUID, target: UUID, at: dt.datetime
) -> p.OrderEvent:
    """What the Cocina tablet writes when `manager` types their PIN to vouch for `target`."""
    event_id = uuid4()
    key = pin.proof_key(verifier_key(rig.salts[device]), rig.pin_keys[manager])
    message = pin.event_authorization_message(
        manager, device, event_id, at, "event_vouched", order, 0
    )
    return p.OrderEvent(
        id=event_id,
        kind=p.OrderEventKind.event_vouched,
        at=at,
        by=by,
        authorized_by=manager,
        authorization_proof=pin.prove(key, message),
        device_id=device,
        data={"event_id": str(target), "cycle": 0},
    )


def _run(rig: Rig, first: str, approver_role: str) -> tuple[p.Order, p.OrderEvent, p.OrderEvent]:
    kitchen, modified = rig.device(), rig.device()
    waiter, cook = rig.person("cashier"), rig.person("kitchen")
    approver = rig.person(approver_role)
    base = paid_order(rig, kitchen, waiter, on(DAY, 13), 2800)
    base = edited(base, lines=[x.model_copy(update={"allergy": PEANUT}) for x in base.lines])
    dish = base.lines[0].id
    rig.sent_on_order_day = True
    try:
        pushed(rig, kitchen, [base])
        early = on(DAY, 13) + dt.timedelta(minutes=5)
        late = early + dt.timedelta(minutes=2)
        forged = _checked(modified, cook, early, dish)
        vouch = _vouch(rig, kitchen, cook, approver, base.id, forged.id, late)
        from_modified = edited(base, events=[*base.events, forged], updated_at=early)
        from_kitchen = edited(base, events=[*base.events, vouch], updated_at=late)
        if first == "modified":
            _forged_push(rig, modified, waiter, from_modified)
            pushed(rig, kitchen, [from_kitchen])
        else:
            pushed(rig, kitchen, [from_kitchen])
            _forged_push(rig, modified, waiter, from_modified)
    finally:
        rig.sent_on_order_day = False
    stored = rig.stored(base.id)
    assert stored is not None
    return stored, forged, vouch


@pytest.mark.parametrize("first", ["modified", "kitchen"])
def test_a_managers_vouch_is_stored_and_makes_the_revisado_count(rig: Rig, first: str) -> None:
    stored, forged, vouch = _run(rig, first, "manager")
    marks = {e.id: e.unproven for e in stored.events if e.id in {forged.id, vouch.id}}
    assert marks == {forged.id: True, vouch.id: False}
    (dish,) = [line.id for line in stored.lines]
    staff = {forged.by: ROLE_PERMISSIONS[Role.kitchen]}
    assert allergy_checked_at(stored, staff=staff) == {dish: forged.at}


def test_a_vouch_by_someone_without_pos_void_is_marked_and_flagged(rig: Rig) -> None:
    stored, forged, vouch = _run(rig, "modified", "cashier")
    marks = {e.id: e.unproven for e in stored.events if e.id in {forged.id, vouch.id}}
    assert marks == {forged.id: True, vouch.id: True}
    assert SyncFlag.permission_missing in stored.flags
    staff = {forged.by: ROLE_PERMISSIONS[Role.kitchen]}
    assert allergy_checked_at(stored, staff=staff) == {}
