"""#1547 (proposed): a dish marked "Alergia" keeps its allergy on the server, fixed like its note,
and the kitchen's "Revisado" is an `allergy_checked` event stored with its order (migration
20261226020000). Two devices, in either order of arrival, leave the server with the same lines,
both events and the earliest "Revisado" standing for each dish."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.catalog import Allergen
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import allergy_checked_at

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)
PEANUT = p.LineAllergy(allergens=[Allergen.sesame, Allergen.peanut])


def _allergic(order: p.Order, allergy: p.LineAllergy = PEANUT) -> p.Order:
    first, *rest = order.lines
    return edited(order, lines=[first.model_copy(update={"allergy": allergy}), *rest])


def _checked(device: UUID, by: UUID, at: dt.datetime, lines: list[UUID]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.allergy_checked,
        at=at,
        by=by,
        device_id=device,
        data={"station_id": str(uuid4()), "line_ids": [str(x) for x in lines]},
    )


def test_a_lines_allergy_is_stored_and_a_later_push_never_changes_it(rig: Rig) -> None:
    tablet = rig.device()
    waiter = rig.person("cashier")
    order = _allergic(paid_order(rig, tablet, waiter, on(DAY, 13), 2800, 1500))

    _, answer = pushed(rig, tablet, [order])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(order.id)
    assert stored is not None
    first, second = sorted(stored.lines, key=lambda x: x.id != order.lines[0].id)
    assert first.allergy == p.LineAllergy(allergens=[Allergen.peanut, Allergen.sesame])
    assert second.allergy is None

    # Another copy of the same lines with other allergies: what a line is stays as first stored.
    other = p.LineAllergy(allergens=[Allergen.milk], other=True)
    second_line = order.lines[1].model_copy(update={"allergy": other})
    late = edited(_allergic(order, other), updated_at=on(DAY, 13) + dt.timedelta(minutes=1))
    late = edited(late, lines=[late.lines[0], second_line])
    pushed(rig, tablet, [late])
    again = rig.stored(order.id)
    assert again is not None
    kept = {x.id: x.allergy for x in again.lines}
    assert kept == {order.lines[0].id: first.allergy, order.lines[1].id: None}


@pytest.mark.parametrize("first", ["a", "b"])
def test_two_cocina_screens_tapping_revisado_end_the_same_in_either_order(
    rig: Rig, first: str
) -> None:
    a, b = rig.device(), rig.device()
    cook = rig.person("cashier")
    base = paid_order(rig, a, cook, on(DAY, 13), 2800, 1500)
    base = edited(base, lines=[x.model_copy(update={"allergy": PEANUT}) for x in base.lines])
    rig.sent_on_order_day = True
    try:
        _, answer = pushed(rig, a, [base])
    finally:
        rig.sent_on_order_day = False
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    assert answer.results[0].flags == [], answer.results[0]
    one, two = base.lines[0].id, base.lines[1].id
    early = on(DAY, 13) + dt.timedelta(minutes=5)
    late = early + dt.timedelta(minutes=2)
    # Screen A checks the first dish; B, not yet synced, checks both a little later.
    tapped_a, tapped_b = _checked(a, cook, early, [one]), _checked(b, cook, late, [one, two])
    from_a = edited(base, events=[*base.events, tapped_a], updated_at=early)
    from_b = edited(base, events=[*base.events, tapped_b], updated_at=late)
    arrivals = [(a, from_a), (b, from_b)] if first == "a" else [(b, from_b), (a, from_a)]

    rig.sent_on_order_day = True
    try:
        for tablet, document in arrivals:
            _, answer = pushed(rig, tablet, [document])
            assert answer.results[0].outcome in {PushOutcome.applied, PushOutcome.merged}
            assert answer.results[0].flags == [], answer.results[0]
    finally:
        rig.sent_on_order_day = False

    stored = rig.stored(base.id)
    assert stored is not None
    assert sum(e.kind is p.OrderEventKind.allergy_checked for e in stored.events) == 2
    staff = {cook: ROLE_PERMISSIONS[Role.cashier]}  # a cashier holds pos.kitchen (#1571)
    assert allergy_checked_at(stored, staff=staff) == {one: early, two: late}
    assert all(
        x.allergy == p.LineAllergy(allergens=[Allergen.peanut, Allergen.sesame])
        for x in stored.lines
    )
