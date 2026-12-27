"""#1576 (proposed, recommended default "propina-tuya") in the mock: the cashier's "Recibir" pays a
waiter her card tips from the drawer (`tip_payout`, naming the card payments). A snapshot sends
every payout that names a payment of an order it sends, whatever shift paid it: without one paid
in a shift that has closed, a tablet would show those tips owed and a cashier would pay them again
(the real server's `_TIP_PAYOUTS`)."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED
from tamal_pos_core.tip_payout import tips_paid_of, waiter_at


def _push(state: PosState, received: dt.datetime, **docs: list[Any]) -> None:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=received,
        **{kind: as_json(items) for kind, items in docs.items()},
    )  # fmt: skip
    results = state.push(request, received, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    assert all(r.code is None for r in results), results


def _shift(device: UUID, opened: int, by: UUID) -> p.Shift:
    return demo.OPEN_SHIFT.model_copy(
        update={
            "id": uuid4(), "device_id": device, "opened_at": demo.at(opened), "opened_by": by,
            "updated_at": demo.at(opened), "received": [],
        }
    )  # fmt: skip


def test_a_snapshot_sends_the_payout_of_a_tip_of_an_order_it_sends_though_its_shift_closed() -> (
    None
):
    state = PosState()
    drawer = _shift(demo.DEVICE_2, 12, demo.BETO)
    _push(state, demo.at(12), shifts=[drawer])
    table = demo.OPEN_ORDER
    card = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=drawer.id,
        method=p.PaymentMethod.card, amount=1000, tip=300, created_at=demo.at(13),
        created_by=demo.ANA, device_id=demo.DEVICE,
    )  # fmt: skip
    paid = compute_order(
        table.model_copy(update={"payments": [*table.payments, card], "updated_at": demo.at(13)})
    )
    _push(state, demo.at(13), orders=[paid])
    payout = p.CashMovement(
        id=uuid4(), shift_id=drawer.id, kind=p.CashMovementKind.tip_payout, amount=300,
        reason_code="waiter_card_tips", from_staff_id=demo.ANA, covers_payment_ids=[card.id],
        created_at=demo.at(14), created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    _push(state, demo.at(14), cash_movements=[payout])
    close = p.ShiftClose(at=demo.at(15), by=demo.BETO, counted_cash=0, expected_cash=0,
                         difference=0)  # fmt: skip
    _push(state, demo.at(15), shifts=[drawer.model_copy(update={"status": p.ShiftStatus.closed,
                                                               "close": close})])  # fmt: skip
    # the table is still open: the snapshot sends it, and with it the payout of its tip
    assert paid.id in {o.id for o in state.open_orders()}
    assert payout.id not in {m.id for m in state.cash_of_open_shifts()}
    sent = state.snapshot_cash([], state.open_orders())
    assert [m.id for m in sent if m.kind is p.CashMovementKind.tip_payout] == [payout.id]
    # a snapshot that sends no order of it sends no payout of it
    assert payout.id not in {m.id for m in state.snapshot_cash([], [])}


def test_a_payout_to_someone_else_is_flagged_and_an_honest_one_is_not() -> None:
    """#1591 (proposed): the cashier pays the waiter's card tip to herself: stored, flagged, and
    the tip stays the waiter's; her real payout after it is no second one."""
    state = PosState()
    drawer = _shift(demo.DEVICE, 12, demo.BETO)
    _push(state, demo.at(12), shifts=[drawer])
    table = demo.OPEN_ORDER
    card = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=drawer.id,
        method=p.PaymentMethod.card, amount=1000, tip=300, created_at=demo.at(13),
        created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    paid = compute_order(
        table.model_copy(update={"payments": [*table.payments, card], "updated_at": demo.at(13)})
    )
    _push(state, demo.at(13), orders=[paid])
    waiter = waiter_at(paid, card.created_at)
    assert waiter is not None and waiter != demo.BETO

    def payout(to: UUID, minute: int) -> p.CashMovement:
        return p.CashMovement(
            id=uuid4(), shift_id=drawer.id, kind=p.CashMovementKind.tip_payout, amount=300,
            reason_code="waiter_card_tips", from_staff_id=to, covers_payment_ids=[card.id],
            created_at=demo.at(minute), created_by=demo.BETO, device_id=demo.DEVICE,
        )  # fmt: skip

    to_self, honest = payout(demo.BETO, 14), payout(waiter, 15)
    _push(state, demo.at(14), cash_movements=[to_self])
    _push(state, demo.at(15), cash_movements=[honest])
    held = {m.id: m for _, m in state.cash.values()}
    assert held[to_self.id].flags == [p.SyncFlag.tip_not_theirs, p.SyncFlag.tip_paid_self]
    assert held[honest.id].flags == []
    assert tips_paid_of(held.values(), orders=[paid]) == {card.id: honest.id}


def test_a_correction_of_a_payout_is_stored_flagged_and_counts_nowhere() -> None:
    """#1758 (proposed, "pago-sin-corregir"): another tablet corrects the payout by +$80.00
    (it would read -$77.00): stored, flagged, and the corte's drawer stays the payout's."""
    state = PosState()
    drawer = _shift(demo.DEVICE, 12, demo.BETO)
    _push(state, demo.at(12), shifts=[drawer])
    table = demo.OPEN_ORDER
    card = p.Payment(
        id=uuid4(), check_id=table.checks[0].id, shift_id=drawer.id,
        method=p.PaymentMethod.card, amount=1000, tip=300, created_at=demo.at(13),
        created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    paid = compute_order(
        table.model_copy(update={"payments": [*table.payments, card], "updated_at": demo.at(13)})
    )
    _push(state, demo.at(13), orders=[paid])
    waiter = waiter_at(paid, card.created_at)
    assert waiter is not None
    payout = p.CashMovement(
        id=uuid4(), shift_id=drawer.id, kind=p.CashMovementKind.tip_payout, amount=300,
        reason_code="waiter_card_tips", from_staff_id=waiter, covers_payment_ids=[card.id],
        created_at=demo.at(14), created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    _push(state, demo.at(14), cash_movements=[payout])
    before = state.shift_report(drawer.id).expected_cash
    fix = p.CashMovement(
        id=uuid4(), shift_id=drawer.id, kind=p.CashMovementKind.correction, amount=8000,
        reason_code="error_de_captura", corrects_id=payout.id, created_at=demo.at(15),
        created_by=demo.BETO, device_id=demo.DEVICE,
    )  # fmt: skip
    _push(state, demo.at(15), cash_movements=[fix])
    held = {m.id: m for _, m in state.cash.values()}
    assert held[fix.id].flags == [p.SyncFlag.tip_amount_mismatch]
    report = state.shift_report(drawer.id)
    assert report.expected_cash == before
    assert report.tips_paid_to_waiters == 300
    assert fix.id in {m.id for m in report.cash_movements}
