"""#1618 (proposed, recommended default): a dish shared by checks keeps `share_check_ids` on the
server (migration 20261226100000) as part of the line's `check` fact: the document answers it, a
later push with a later clock changes it (sharing and unsharing), and two tablets end the same in
either order of arrival, each check paying its part."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from sales_rig import edited
from test_push_sync_numbers_db import pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db

ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)


def _split(rig: Rig, tablet: UUID, by: UUID) -> tuple[p.Order, UUID, UUID]:
    one, two = sorted([uuid4(), uuid4()])
    lines = [
        rig.line(tablet, one, by, t=1),
        rig.line(tablet, two, by, t=2),
        rig.line(tablet, one, by, t=3),  # the botana
    ]
    checks = [
        p.Check(id=one, seq=1, status=p.CheckStatus.open, totals=ZERO),
        p.Check(id=two, seq=2, status=p.CheckStatus.open, totals=ZERO),
    ]
    order = rig.order(
        tablet,
        by,
        lines,
        checks=checks,
        split_mode=p.SplitMode.by_item,
        changed_at=p.OrderChangedAt(split=at(5)),
    )
    return order, one, two


def _with_botana(order: p.Order, t: float, **change: object) -> p.Order:
    *rest, botana = order.lines
    clocks = botana.changed_at.model_copy(update={"check": at(t)})
    moved = botana.model_copy(update={**change, "changed_at": clocks})
    return edited(order, lines=[*rest, moved], updated_at=at(t))


def _totals(order: p.Order) -> list[int]:
    return [c.totals.total for c in sorted(order.checks, key=lambda c: c.seq)]


def test_a_shared_dish_is_stored_and_a_later_push_unshares_it(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("cashier")
    base, one, two = _split(rig, tablet, waiter)
    shared = _with_botana(base, 10, share_check_ids=[two, one])

    _, answer = pushed(rig, tablet, [shared])

    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    stored = rig.stored(base.id)
    assert stored is not None
    botana = stored.lines[-1]
    assert (botana.check_id, botana.share_check_ids) == (one, [one, two])
    assert botana.changed_at.check == at(10)
    assert _totals(stored) == [2800 + 1400, 2800 + 1400]
    assert p.SyncFlag.totals_mismatch not in answer.results[0].flags

    unshared = _with_botana(shared, 20, check_id=two, share_check_ids=[])
    _, answer = pushed(rig, tablet, [unshared])
    again = rig.stored(base.id)
    assert again is not None
    assert (again.lines[-1].check_id, again.lines[-1].share_check_ids) == (two, [])
    assert _totals(again) == [2800, 2800 * 2]


@pytest.mark.parametrize("first", ["share", "move"])
def test_two_tablets_sharing_and_moving_end_the_same_in_either_order(rig: Rig, first: str) -> None:
    a, b = rig.device(), rig.device()
    waiter = rig.person("cashier")
    base, one, two = _split(rig, a, waiter)
    _, answer = pushed(rig, a, [base])
    assert answer.results[0].outcome is PushOutcome.applied, answer.results[0]
    share = (a, _with_botana(base, 30, share_check_ids=[one, two]))
    move = (b, _with_botana(base, 20, check_id=two))
    for tablet, document in [share, move] if first == "share" else [move, share]:
        _, answer = pushed(rig, tablet, [document])
        assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]

    stored = rig.stored(base.id)
    assert stored is not None
    botana = stored.lines[-1]
    assert (botana.check_id, botana.share_check_ids) == (one, [one, two])
    assert botana.changed_at.check == at(30)
    assert _totals(stored) == [4200, 4200]
    assert stored.updated_at >= at(30) - dt.timedelta(seconds=1)
