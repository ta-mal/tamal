"""#1575 (proposed): the server marks a kitchen event whose person it could not prove
(`OrderEvent.unproven`, migration 20261226030000), stores it all the same (never refused), and the
order document answers the mark. A modified tablet pushing a "Revisado" in a real cook's name, with
no PIN of hers on it, checks no dish; the cook's own "Revisado" from the Cocina tablet does. Either
order of arrival ends the same, and what a device writes in the mark is ignored."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import allergy_checked_at

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
PEANUT = p.LineAllergy(allergens=[Allergen.peanut])


def _checked(device: UUID, by: UUID, at: dt.datetime, line: UUID) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.allergy_checked,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(uuid4()), "line_ids": [str(line)]},
    )


def _forged_push(rig: Rig, tablet: UUID, waiter: UUID, document: p.Order) -> list[SyncFlag]:
    """A push from a tablet where only the waiter typed a PIN."""
    sent = document.updated_at
    rig.push(
        tablet, sessions=[rig.session(tablet, waiter, sent - dt.timedelta(minutes=1))], sent=sent
    )
    was, rig.prove = rig.prove, False
    try:
        answer = rig.push(tablet, orders=[document], sent=sent)
    finally:
        rig.prove = was
    (result,) = answer.results
    assert result.outcome in {PushOutcome.applied, PushOutcome.merged}, result
    return result.flags


@pytest.mark.parametrize("first", ["modified", "kitchen"])
def test_a_forged_cooks_revisado_is_stored_marked_and_checks_nothing(rig: Rig, first: str) -> None:
    kitchen, modified = rig.device(), rig.device()
    waiter, cook = rig.person("cashier"), rig.person("kitchen")
    base = paid_order(rig, kitchen, waiter, on(DAY, 13), 2800)
    base = edited(base, lines=[x.model_copy(update={"allergy": PEANUT}) for x in base.lines])
    dish = base.lines[0].id
    rig.sent_on_order_day = True
    try:
        pushed(rig, kitchen, [base])
        early = on(DAY, 13) + dt.timedelta(minutes=5)
        late = early + dt.timedelta(minutes=2)
        # The modified tablet's "Revisado" names the cook; the cook's own one says it is proven.
        forged = _checked(modified, cook, early, dish).model_copy(update={"unproven": False})
        honest = _checked(kitchen, cook, late, dish).model_copy(update={"unproven": True})
        from_modified = edited(base, events=[*base.events, forged], updated_at=early)
        from_kitchen = edited(base, events=[*base.events, honest], updated_at=late)
        if first == "modified":
            flags = _forged_push(rig, modified, waiter, from_modified)
            pushed(rig, kitchen, [from_kitchen])
        else:
            pushed(rig, kitchen, [from_kitchen])
            flags = _forged_push(rig, modified, waiter, from_modified)
    finally:
        rig.sent_on_order_day = False
    assert SyncFlag.identity_unverified in flags, "stored and flagged, never refused"

    stored = rig.stored(base.id)
    assert stored is not None
    marks = {e.id: e.unproven for e in stored.events if e.kind is p.OrderEventKind.allergy_checked}
    assert marks == {forged.id: True, honest.id: False}
    staff = {cook: ROLE_PERMISSIONS[Role.kitchen]}
    assert allergy_checked_at(stored, staff=staff) == {dish: late}
