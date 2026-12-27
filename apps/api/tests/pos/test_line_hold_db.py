"""#1714 (proposed, recommended default "en-espera"): a dish held back keeps its hold on the server
(migration 20261227120000). The document answers `held` and its clock `changed_at.hold`; a push
from a tablet that never saw the hold leaves it; a later clock releases it; two tablets end the
same in either order of arrival; a send stands over a hold. Nothing is flagged. Every clock is
fixed (`at(minutes)` from `T0`)."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig, at
from sales_rig import edited

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome
from tamal_pos_core.line_hold import on_hold, waiting_lines

pytestmark = pytest.mark.db


def _table(rig: Rig, tablet: UUID, by: UUID) -> p.Order:
    check = uuid4()
    lines = [rig.line(tablet, check, by, t=n) for n in (1, 2, 3)]
    return rig.order(tablet, by, lines, check=check)


def _held(order: p.Order, n: int, held: bool, when: dt.datetime) -> p.Order:
    lines = [
        one.model_copy(
            update={"held": held, "changed_at": one.changed_at.model_copy(update={"hold": when})}
        )
        if i == n
        else one
        for i, one in enumerate(order.lines)
    ]
    return edited(order, lines=lines, updated_at=when)


def _ok(rig: Rig, tablet: UUID, order: p.Order) -> None:
    rig.prove = True  # the PIN sessions behind the order go first: no `identity_unverified`
    answer = rig.push(tablet, orders=[order], sent=order.updated_at)
    assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]
    assert answer.results[0].flags == [], answer.results[0]


def test_a_hold_is_stored_and_answered(rig: Rig) -> None:
    tablet, waiter = rig.device(), rig.person("waiter")
    doc = _held(_held(_table(rig, tablet, waiter), 1, True, at(5)), 2, True, at(5))

    _ok(rig, tablet, doc)

    stored = rig.stored(doc.id)
    assert stored is not None
    assert [x.held for x in stored.lines] == [False, True, True]
    assert stored.lines[1].changed_at.hold == at(5)
    assert stored.lines[0].changed_at.hold is None
    assert len(waiting_lines(stored)) == 2


def test_a_push_that_never_saw_the_hold_keeps_it_and_a_later_one_releases_it(rig: Rig) -> None:
    tablet, other, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, tablet, waiter)
    _ok(rig, tablet, base)
    _ok(rig, tablet, _held(base, 2, True, at(5)))

    # The other tablet still has the order as first pushed, and adds a dish to it.
    more = rig.line(other, base.checks[0].id, waiter, t=8)
    _ok(rig, other, edited(base, lines=[*base.lines, more], updated_at=at(8)))
    stored = rig.stored(base.id)
    assert stored is not None
    assert [on_hold(x) for x in stored.lines] == [False, False, True, False]

    _ok(rig, other, _held(stored, 2, False, at(9)))
    stored = rig.stored(base.id)
    assert stored is not None
    assert waiting_lines(stored) == []
    assert stored.lines[2].changed_at.hold == at(9)


@pytest.mark.parametrize("first", ["hold", "send"])
def test_a_send_and_a_hold_end_sent_in_either_order(rig: Rig, first: str) -> None:
    a, b, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, a, waiter)
    _ok(rig, a, base)
    held = (a, _held(base, 0, True, at(6)))
    line = base.lines[0].model_copy(update={"sent_at": at(5)})
    sent = (b, edited(base, lines=[line, *base.lines[1:]], updated_at=at(5)))
    for tablet, doc in [held, sent] if first == "hold" else [sent, held]:
        _ok(rig, tablet, doc)

    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[0].sent_at == at(5)
    assert stored.lines[0].held is True  # the fact stays; it holds nothing once sent
    assert waiting_lines(stored) == []
