"""#858 (proposed): a tip over 30 % of the check needs a manager's PIN.

The cashier takes a 100-peso check with a 40-peso tip. With a manager's proof for that payment and
tip, the server stores the sale clean and keeps the approval; without it, or with a proof that does
not check, it stores the sale all the same (never refused) and flags it.
"""

import datetime as dt
from uuid import uuid4

import pytest
from push_rig import Rig
from sales_rig import edited, on, paid_order

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag

pytestmark = [pytest.mark.db]

DAY = on(dt.date(2027, 1, 5))


def _paid(rig: Rig, tip: int, *, approval: str | None = None, wrong: str | None = None) -> p.Order:
    """A 100-peso order the cashier took with `tip`. `approval`: a manager allowed it; `wrong`:
    ... with a proof for another payment (`for`) or another tip (`tip`)."""
    device, cashier = rig.devices[-1], rig.person("cashier")
    order = paid_order(rig, device, cashier, DAY, 10000)
    payment = order.payments[0].model_copy(update={"tip": tip})
    if approval is not None:
        manager = rig.person("manager")
        payment = payment.model_copy(
            update={
                "tip_approval": rig.tip_approval(
                    device,
                    manager,
                    payment,
                    proof_for=uuid4() if wrong == "for" else None,
                    proof_tip=tip - 1 if wrong == "tip" else None,
                )
            }
        )
    return edited(order, payments=[payment])


def _flags(rig: Rig, order: p.Order) -> list[SyncFlag]:
    return rig.push(rig.devices[-1], orders=[order]).results[0].flags


def test_a_small_tip_needs_nobody(rig: Rig) -> None:
    rig.device()
    rig.prove = True
    flags = _flags(rig, _paid(rig, 3000))  # (the old pinned date raises `clock_skew`, not ours)
    assert SyncFlag.permission_missing not in flags
    assert SyncFlag.identity_unverified not in flags


def test_a_big_tip_without_a_manager_is_stored_and_flagged(rig: Rig) -> None:
    rig.device()
    rig.prove = True
    order = _paid(rig, 4000)
    assert SyncFlag.permission_missing in _flags(rig, order)
    kept = rig.stored(order.id)  # never refused
    assert kept is not None and kept.payments[0].tip == 4000


def test_a_big_tip_with_a_managers_proof_is_clean_and_kept(rig: Rig) -> None:
    rig.device()
    rig.prove = True
    order = _paid(rig, 4000, approval="manager")
    flags = _flags(rig, order)
    assert SyncFlag.permission_missing not in flags
    assert SyncFlag.identity_unverified not in flags
    kept = rig.stored(order.id)
    assert kept is not None
    assert kept.payments[0].tip_approval == order.payments[0].tip_approval
    assert SyncFlag.identity_unverified not in _flags(rig, order)  # the same push again


@pytest.mark.parametrize("wrong", ["for", "tip"])
def test_a_proof_for_another_payment_or_tip_is_stored_and_flagged(rig: Rig, wrong: str) -> None:
    rig.device()
    rig.prove = True
    order = _paid(rig, 4000, approval="manager", wrong=wrong)
    assert SyncFlag.identity_unverified in _flags(rig, order)
    assert rig.stored(order.id) is not None
