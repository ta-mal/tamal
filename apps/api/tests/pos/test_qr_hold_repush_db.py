"""#944: through the real push, a QR payment a tablet made stays held on every later push.

A tablet that forges a `qr` payment (only the server makes one, contract section 5.10) gets the
order stored, marked `device_qr_fact` and held `permission_missing` (#903): no sales fact. Pushing
the order again (the same copy, a changed one, a pulled copy with its flags dropped, another
tablet's copy that never saw the payment) never lifts the hold. Only a manager's clearance
approves it, and the next change is held again.

Until the database knows `qr` (#871 adds it to `app.payment_method` and the `qr_checkout_*` kinds
to `app.order_event_kind`), it refuses such an order whole (`invalid`): nothing is stored and
nothing counts. The hold tests skip until then; they passed on a stack given those values by hand.
"""

import datetime as dt
from uuid import UUID, uuid4

import pytest
from push_rig import Rig
from sales_rig import LUPITA, edited, found, gap, held_seq, on, paid_order, ticket

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRejection

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 5, 3)
MARK = {p.SyncFlag.permission_missing, p.SyncFlag.device_qr_fact}
HELD = "held: permission_missing"


def _knows_qr(rig: Rig) -> bool:
    return bool(
        rig.count("select count(*) from unnest(enum_range(null::app.payment_method)) v(m) "
                  "where m::text = 'qr'")
    )  # fmt: skip


@pytest.fixture
def knows_qr(rig: Rig) -> None:
    # TODO: #871 drop this skip (and the refusal test) once the database knows `qr`
    if not _knows_qr(rig):
        pytest.skip("the database has no `qr` payment method yet (#871)")


def test_until_the_database_knows_qr_a_device_qr_fact_is_refused_whole(rig: Rig) -> None:
    if _knows_qr(rig):
        pytest.skip("the database knows `qr` (#871): the hold tests below apply")
    order, forged, tablet, _ = _forged(rig)
    event = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.qr_checkout_started, at=on(DAY, 15),
        by=order.opened_by, device_id=tablet,
    )  # fmt: skip
    for copy in (forged, edited(order, events=[*order.events, event])):
        result = rig.push(tablet, orders=[copy]).results[0]
        assert (result.outcome, result.code) == (PushOutcome.rejected, PushRejection.invalid)
        assert rig.stored(order.id) is None and ticket(rig, order.id) is None


def _stored_flags(rig: Rig, order: p.Order) -> set[p.SyncFlag]:
    stored = rig.stored(order.id)
    assert stored is not None
    return set(stored.flags)


def _forged(rig: Rig) -> tuple[p.Order, p.Order, UUID, UUID]:
    tablet, other = rig.device(), rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2800)
    qr = order.payments[0].model_copy(
        update={"method": p.PaymentMethod.qr, "reference": "pi_forged"}
    )
    return order, edited(order, payments=[qr]), tablet, other


@pytest.mark.usefixtures("knows_qr")
def test_a_forged_qr_payment_stays_held_on_every_repush(rig: Rig) -> None:
    order, forged, tablet, other = _forged(rig)
    first = rig.push(tablet, orders=[forged])
    assert set(first.results[0].flags) >= MARK
    assert _stored_flags(rig, order) >= MARK
    assert gap(rig, order.id) == HELD and ticket(rig, order.id) is None

    later = forged.updated_at + dt.timedelta(minutes=5)
    pulled = rig.stored(order.id)
    assert pulled is not None
    washed = pulled.model_copy(update={"flags": []})
    stale = edited(order, payments=[], status=p.OrderStatus.open, closed_at=None, note="mesa 4")
    pushes = (
        (tablet, forged),  # the same copy again
        (tablet, edited(forged, note="otra", updated_at=later)),
        (other, washed),  # a pulled copy, its flags dropped
        (other, edited(washed, guests=3, updated_at=later + dt.timedelta(minutes=1))),
        (other, stale),  # never saw the payment
    )
    for device, copy in pushes:
        answer = rig.push(device, orders=[copy])
        assert set(answer.results[0].flags) >= MARK, copy.updated_at
        assert _stored_flags(rig, order) >= MARK
        assert gap(rig, order.id) == HELD
        assert ticket(rig, order.id) is None  # the forged payment never counts


@pytest.mark.usefixtures("knows_qr")
def test_after_a_managers_clearance_the_next_change_is_held_again(rig: Rig) -> None:
    order, forged, tablet, _ = _forged(rig)
    rig.push(tablet, orders=[forged])
    seq = held_seq(rig, order.id)
    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, order.id, change_seq=seq, user_id=LUPITA
    )
    assert done.code == "cleared"
    cleared = found(rig, order.id)
    assert gap(rig, order.id) is None

    rig.push(tablet, orders=[forged])
    assert gap(rig, order.id) is None  # nothing new: the clearance stands

    pulled = rig.stored(order.id)
    assert pulled is not None
    changed = edited(
        pulled, flags=[], note="otra", updated_at=forged.updated_at + dt.timedelta(minutes=9)
    )
    answer = rig.push(tablet, orders=[changed])
    assert set(answer.results[0].flags) >= MARK
    assert _stored_flags(rig, order) >= MARK
    assert gap(rig, order.id) == HELD
    assert found(rig, order.id) == cleared  # the facts stay as the manager approved them
