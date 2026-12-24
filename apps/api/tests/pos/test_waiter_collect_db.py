"""#1250 (contract v0.79.0): a waiter's payment at the table. The server holds it
(`permission_missing`, stored, never refused) unless the location lets its waiters collect
(`location.waiters_collect`); then the waiter holds `pos.pay` and only that: a void of a sent
dish is still held."""

from uuid import uuid4

import pytest
from push_rig import Rig, at, waiters_collect

from mermia_api.pos import push_store
from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role


def _waiter_charges(rig: Rig) -> list[p.SyncFlag]:
    """A waiter takes 84.00 in cash on her phone into the cashier tablet's open shift."""
    rig.prove = True
    tablet, phone = rig.device(), rig.device()
    waiter, cashier = rig.person("waiter"), rig.person("cashier")
    shift = p.Shift(
        id=uuid4(), location_id=rig.here, device_id=tablet, business_date=at(0).date(),
        opened_at=at(-30), opened_by=cashier, opening_float=100000,
        status=p.ShiftStatus.open, updated_at=at(-30),
    )  # fmt: skip
    check = uuid4()
    lines = [rig.line(phone, check, waiter, price=2800, qty="3")]
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=shift.id, method=p.PaymentMethod.cash, amount=8400,
        created_at=at(5), created_by=waiter, device_id=phone,
    )  # fmt: skip
    order = rig.order(phone, waiter, lines, check=check, payments=[pay])
    rig.push(tablet, shifts=[shift], sessions=[rig.session(tablet, cashier, at(-40))])
    answer = rig.push(phone, orders=[order], sessions=[rig.session(phone, waiter, at(-1))])
    assert [r.outcome.value for r in answer.results][:1] == ["applied"], answer.results
    stored = rig.stored(order.id)
    assert stored is not None
    return stored.flags


@pytest.mark.db
def test_a_waiters_payment_is_held_while_the_location_does_not_let_her_collect(rig: Rig) -> None:
    assert p.SyncFlag.permission_missing in _waiter_charges(rig)


@pytest.mark.db
def test_a_waiters_payment_stands_when_the_location_lets_her_collect(rig: Rig) -> None:
    waiters_collect(rig.db_url, rig.here, True)
    try:
        assert p.SyncFlag.permission_missing not in _waiter_charges(rig)
    finally:
        waiters_collect(rig.db_url, rig.here, False)


@pytest.mark.parametrize("on", [False, True])
def test_the_setting_gives_a_waiter_the_payment_and_nothing_else(on: bool) -> None:
    waiter = ROLE_PERMISSIONS[Role.waiter]
    got = push_store.permissions_of_role("waiter", waiters_collect=on)
    assert got == (waiter | {Permission.pos_pay} if on else waiter)
    # a cashier's list and an unknown role's do not change with it
    assert (
        push_store.permissions_of_role("cashier", waiters_collect=on)
        == ROLE_PERMISSIONS[Role.cashier]
    )
    assert push_store.permissions_of_role("ghost", waiters_collect=on) == frozenset()
