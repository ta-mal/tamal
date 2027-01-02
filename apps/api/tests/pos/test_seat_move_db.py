"""TM-2295 (proposed, recommended default, waiter loop r159): a dish moved to another seat keeps
its seat on the server (migration 20261231090000). The document answers `seat` and its clock
`changed_at.seat`; a push from a tablet that never saw the move leaves it; two tablets end on the
later move in either order of arrival; a move a tablet made without seeing a cobro on the dish's
check is stored, flagged `totals_mismatch` and never applied to the paid check. Every clock is
fixed (`at(minutes)` from `T0`)."""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import ZERO, Rig, at
from sales_rig import edited

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db


def _table(rig: Rig, tablet: UUID, by: UUID, *, split: bool = False) -> p.Order:
    """Two dishes on seats 1 and 2 and a third rung on seat 1 that is seat 2's, all sent; with
    `split`, split by seat (check 1 is seat 1's, check 2 seat 2's)."""
    one, two = uuid4(), uuid4()
    seats = ((1, one), (2, two if split else one), (1, one))
    lines = [
        rig.line(tablet, check, by, t=n).model_copy(update={"seat": seat, "sent_at": at(4)})
        for n, (seat, check) in enumerate(seats, 1)
    ]
    if not split:
        return rig.order(tablet, by, lines, check=one, guests=2)
    checks = [
        p.Check(id=one, seq=1, status=p.CheckStatus.open, totals=ZERO),
        p.Check(id=two, seq=2, status=p.CheckStatus.open, totals=ZERO),
    ]
    return rig.order(tablet, by, lines, guests=2, checks=checks, split_mode=p.SplitMode.by_seat)


def _moved(order: p.Order, seat: int, when: dt.datetime, *, check: UUID | None = None) -> p.Order:
    """The third dish to `seat` at `when` (and to `check` with it, when given)."""
    beer = order.lines[2]
    update: dict[str, object] = {"seat": seat}
    clocks: dict[str, object] = {"seat": when}
    if check is not None:
        update["check_id"] = check
        clocks["check"] = when
    moved = beer.model_copy(
        update={**update, "changed_at": beer.changed_at.model_copy(update=clocks)}
    )
    return edited(order, lines=[*order.lines[:2], moved], updated_at=when)


def _push(rig: Rig, tablet: UUID, order: p.Order) -> list[p.SyncFlag]:
    rig.prove = True  # the PIN sessions behind the order go first: no `identity_unverified`
    answer = rig.push(tablet, orders=[order], sent=order.updated_at)
    assert answer.results[0].outcome is not PushOutcome.rejected, answer.results[0]
    return list(answer.results[0].flags)


def test_a_move_is_stored_answered_and_kept_by_a_push_that_never_saw_it(rig: Rig) -> None:
    tablet, other, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, tablet, waiter)
    assert _push(rig, tablet, base) == []
    assert _push(rig, tablet, _moved(base, 2, at(6))) == []

    stored = rig.stored(base.id)
    assert stored is not None
    assert (stored.lines[2].seat, stored.lines[2].changed_at.seat) == (2, at(6))
    assert stored.lines[0].changed_at.seat is None
    assert stored.totals == base.totals

    # The other tablet still has the dish on seat 1 with no clock, and pushes its copy again.
    assert _push(rig, other, edited(base, updated_at=at(8))) == []
    stored = rig.stored(base.id)
    assert stored is not None
    assert stored.lines[2].seat == 2


@pytest.mark.parametrize("first", ["two", "three"])
def test_two_tablets_end_on_the_later_move_in_either_order(rig: Rig, first: str) -> None:
    a, b, waiter = rig.device(), rig.device(), rig.person("waiter")
    base = _table(rig, a, waiter)
    assert _push(rig, a, base) == []
    two, three = (a, _moved(base, 2, at(6))), (b, _moved(base, 3, at(7)))
    for tablet, doc in [two, three] if first == "two" else [three, two]:
        assert _push(rig, tablet, doc) == []

    stored = rig.stored(base.id)
    assert stored is not None
    assert (stored.lines[2].seat, stored.lines[2].changed_at.seat) == (3, at(7))


@pytest.mark.parametrize("first", ["cobro", "move"])
def test_a_late_move_across_a_cobro_is_stored_flagged_never_applied(rig: Rig, first: str) -> None:
    a, b = rig.device(), rig.device()
    waiter, cashier = rig.person("waiter"), rig.person("cashier")
    base = _table(rig, a, waiter, split=True)
    assert _push(rig, a, base) == []
    one, two = base.checks[0], base.checks[1]
    pay = p.Payment(
        id=uuid4(), check_id=one.id, shift_id=uuid4(), method=p.PaymentMethod.card,
        amount=one.totals.total, tip=0, reference="4242", created_at=at(6),
        created_by=cashier, device_id=a,
    )  # fmt: skip
    charged = (a, edited(base, payments=[pay], updated_at=at(6)))
    moved = (b, _moved(base, 2, at(7), check=two.id))  # never saw the cobro
    flags = [
        _push(rig, tablet, doc)
        for tablet, doc in ([charged, moved] if first == "cobro" else [moved, charged])
    ]
    assert p.SyncFlag.totals_mismatch in flags[-1]

    stored = rig.stored(base.id)
    assert stored is not None
    beer = stored.lines[2]
    assert (beer.seat, beer.check_id, beer.changed_at.seat) == (1, one.id, None)
    assert next(c for c in stored.checks if c.id == one.id).totals.due == 0
    assert p.SyncFlag.totals_mismatch in stored.flags
