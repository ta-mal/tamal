"""#1610 (proposed, recommended default, waiter loop r12): "Deshacer cobro" for a card payment.

A cashier who tapped Cobrar on Tarjeta before the terminal answered, and then saw the terminal
fail, takes her own card payment back with one tap and no manager's PIN, while the Cobrado sheet
is up and inside a short window: the tablet offers it for `UNDO_WINDOWS[card].ui`, the server
accepts it up to `.dates` after the payment by the tablet's dates and up to `.receipt` after it
first stored the payment by its own clock. Later, the manager rule as before (stored and flagged
`permission_missing`, never refused). A transfer, other or QR payment keeps the manager rule.

The windows are the contract's (`packages/api-contracts/vectors/undo_charge.json`), the same
numbers the tablet's test reads."""

import json
from datetime import timedelta
from pathlib import Path

from pos_documents import (
    CASHIER,
    WAITER,
    edit,
    line,
    order,
    payment,
    reversal,
    with_payment,
)
from test_undo_charge_1287 import PAID, charged, flags_of, undone
from test_undo_charge_clock_1334 import at_server

from tamal_contracts import pos as p
from tamal_contracts.pos import PaymentMethod, SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.undo_charge import UNDO_WINDOWS

VECTORS = Path(__file__).parents[3] / "packages/api-contracts/vectors/undo_charge.json"
CARD = UNDO_WINDOWS[PaymentMethod.card]


def card_undone(t: float) -> p.Order:
    """A card payment at t=100 that closed the bill, undone by its charger at `t`."""
    return undone(charged("card"), t=t)


def test_the_charger_undoes_her_card_payment_with_no_manager() -> None:
    assert flags_of(card_undone(130)) == []


def test_the_card_window_by_the_tablets_dates_is_the_edge() -> None:
    edge = CARD.dates.total_seconds()
    assert flags_of(card_undone(100 + edge)) == []
    assert flags_of(card_undone(100 + edge + 1)) == [SyncFlag.permission_missing]


def test_a_card_undo_the_server_received_too_late_needs_a_manager() -> None:
    stored = merge_order(None, charged("card"), at_server(0)).document
    assert stored is not None
    edge = CARD.receipt.total_seconds()
    assert merge_order(stored, card_undone(105), at_server(edge)).result.flags == []
    late = merge_order(stored, card_undone(105), at_server(edge + 1))
    assert late.document is not None and late.document.payments[0].reversal is not None
    assert SyncFlag.permission_missing in late.result.flags


def test_a_card_part_payment_is_undone_by_the_reversal_alone() -> None:
    base = order([line(1, qty="2")])
    paid = edit(base, 100, payments=[payment(1, base.totals.total // 2, t=100, method="card")])
    back = reversal(140, by=CASHIER).model_copy(update={"reason_code": "undo_charge"})
    assert flags_of(edit(paid, 140, payments=with_payment(paid, PAID, reversal=back))) == []


def test_somebody_elses_card_payment_keeps_the_manager_rule() -> None:
    assert SyncFlag.permission_missing in flags_of(undone(charged("card"), by=WAITER))


def test_a_transfer_other_or_qr_payment_keeps_the_manager_rule() -> None:
    for method in ("transfer", "other", "qr"):
        assert SyncFlag.permission_missing in flags_of(undone(charged(method)))


def test_the_cash_windows_did_not_move() -> None:
    cash = UNDO_WINDOWS[PaymentMethod.cash]
    assert (cash.ui, cash.dates, cash.receipt) == (
        timedelta(seconds=10),
        timedelta(seconds=30),
        timedelta(seconds=60),
    )


def test_the_windows_are_the_contracts_vectors() -> None:
    windows = json.loads(VECTORS.read_text(encoding="utf-8"))["windows"]
    assert set(windows) == {method.value for method in UNDO_WINDOWS}
    for method, window in UNDO_WINDOWS.items():
        assert windows[method.value] == {
            "ui_ms": int(window.ui.total_seconds() * 1000),
            "dates_ms": int(window.dates.total_seconds() * 1000),
            "receipt_ms": int(window.receipt.total_seconds() * 1000),
        }
