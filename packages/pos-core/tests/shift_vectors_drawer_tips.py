"""#1632: the shared corte cases of the tips a drawer owes waiters (`tips_owed_to_waiters`,
`tips_paid_to_waiters`, see `build_shift_vectors.py`). They run where waiters collect
(`COLLECTS`), so the tablet reads the location the same way."""

from typing import Any
from uuid import UUID

from pos_documents import (
    CASHIER,
    MANAGER,
    TABLE,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    reversal,
    shift,
    uid,
)

from tamal_contracts import pos as p

S1, S2 = uid(8, 1), uid(8, 2)
ANA = UUID(int=15)
COLLECTS = frozenset(
    {
        "drawer_tips_owed",
        "drawer_tips_paid_elsewhere",
        "drawer_tips_paid_then_reversed",
        "drawer_tips_table_when_paid",
        "drawer_tips_not_cash",
        "drawer_tips_payout_corrected",
        "drawer_tips_payouts_unmatched",
        "drawer_tips_short_payout_reversed",
    }
)


def _closed(n: int, pay: p.Payment, *events: p.OrderEvent, table: UUID | None = TABLE) -> p.Order:
    doc = order(
        [line(n, pay.amount)], payments=[pay], id=uid(9, n), folio=f"A-{n:04d}", table_id=table
    )
    t = (pay.created_at - at(0)).total_seconds() + 1
    instant: dict[str, Any] = {"closed_at": at(t)}
    every = [*events, event(n, "closed", t=t)]
    return edit(doc, t, status=p.OrderStatus.closed, events=every, **instant)


def _pay(n: int, amount: int, tip: int, *, method: str = "cash", by: UUID = MANAGER,
         table: bool = False, t: float = 20, into: UUID = S1) -> p.Payment:  # fmt: skip
    pay = payment(n, amount, method=method, tip=tip, t=t, shift_id=into)
    return pay.model_copy(update={"created_by": by, "at_table": table})


def _payout(n: int, who: UUID, amount: int, covers: list[UUID], *, into: UUID = S1,
            t: float = 60) -> p.CashMovement:  # fmt: skip
    return p.CashMovement(
        id=uid(6, n),
        shift_id=into,
        kind=p.CashMovementKind.tip_payout,
        amount=amount,
        reason_code="waiter_card_tips",
        from_staff_id=who,
        covers_payment_ids=covers,
        created_at=at(t),
        created_by=CASHIER,
        device_id=UUID(int=20) if into == S1 else UUID(int=21),
    )


def _handed_to_ana(t: float) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(5, 90),
        kind=p.OrderEventKind.waiter_changed,
        at=at(t),
        by=WAITER,
        device_id=UUID(int=21),
        data={"from": str(WAITER), "to": str(ANA)},
    )


def _documents() -> tuple[list[p.Order], list[p.CashMovement]]:
    drawer = _closed(1, _pay(1, 57900, 5790))  # Pedro's table, Marisol at the register
    card = _closed(2, _pay(2, 10000, 3683, method="card", by=WAITER, t=22))
    kept = _closed(3, _pay(3, 13000, 6000, by=WAITER, table=True, t=24))  # in Pedro's hand
    rung = _closed(4, _pay(4, 8000, 800, by=WAITER, t=26))  # Pedro rang it in himself
    handed = _pay(5, 20000, 2000, t=40)
    to_ana = _closed(5, handed, _handed_to_ana(30))  # Ana's table when it was paid
    counter = _closed(6, _pay(6, 9000, 900, t=28), table=None)  # a counter sale: the drawer's
    orders = [drawer, card, kept, rung, to_ana, counter]
    moves = [
        _payout(1, WAITER, 5790, [drawer.payments[0].id]),  # pays the drawer tip
        _payout(2, WAITER, 2000, [handed.id], t=61),  # not Pedro's: pays nothing, still left
    ]
    return orders, moves


def drawer_tips() -> list[tuple[Any, ...]]:
    """Tips a drawer owes waiters: a cash tip taken at the register on Pedro's table (paid), his
    card tip (owed), a cash tip he took at the table and one he rang in himself (owed by
    nobody), a cash tip on a table handed to Ana before it was paid, which a payout to Pedro
    does not pay (owed to Ana), and a counter sale's cash tip with no table (owed by nobody).
    Then the same tips with Pedro's paid from another drawer."""
    orders, moves = _documents()
    open_shift = shift(1)
    other = shift(2, device_id=UUID(int=21))
    elsewhere = [m.model_copy(update={"shift_id": S2, "device_id": UUID(int=21)}) for m in moves]
    return [
        (
            "drawer_tips_owed",
            "Cash tips taken at the register on a waiter's table are owed to the waiter who held "
            "it when paid, like card tips; one the waiter collected or rang in herself is not; "
            "a payout to the wrong waiter pays nothing but still leaves the drawer (#1632).",
            S1, [open_shift, other], orders, moves, [],
        ),
        (
            "drawer_tips_paid_elsewhere",
            "The same tips paid out from another drawer: this corte owes and pays nothing of "
            "Pedro's, and its drawer still holds the cash tip (#1632).",
            S1, [open_shift, other], orders, elsewhere, [],
        ),
        (
            "drawer_tips_paid_then_reversed",
            "Pedro's cash tip refunded after its payout, and his card tip refunded before "
            "another drawer's payout paid it: both stay paid, neither is owed again, and the "
            "corte lists both as paid but no longer earned (#1592).",
            S1, [open_shift, other], *_reversed_after_payouts(orders, moves), [],
        ),
        (
            "drawer_tips_table_when_paid",
            "The drawer reads the table an order had when its cash tip was paid (#1693): a bar "
            "tab seated after its tip leaves the tip the drawer's; a table taken off its table "
            "after its tip (Deshacer) still owes it to the waiter.",
            S1, [open_shift, other], _moved_after_tips(), [], [],
        ),
        (
            "drawer_tips_not_cash",
            "Tips paid by transfer, voucher and Otro are owed like card tips (#1708, "
            "spei-caja): Pedro's transfer tip paid from the drawer, his Otro and voucher tips "
            "owed, and a transfer tip refunded after its payout "
            "stays paid, listed as no longer earned (#1592).",
            S1, [open_shift, other], *_not_cash(), [],
        ),
        (
            "drawer_tips_payout_corrected",
            "A payout is never corrected (#1758, pago-sin-corregir): a correction of +80.00 that "
            "would take Pedro's 57.90 payout below zero, and one of -30.00 that would pay past "
            "his tip, change nothing in the drawer, nor does a marked one of another drawer's "
            "payout; the tip stays paid and the corte's paid to waiters stays 57.90.",
            S1, [open_shift, other], orders, [*moves, *_payout_fixes(moves[0])], [],
        ),
        (
            "drawer_tips_payouts_unmatched",
            "TM-2298 (skeptic review round 2): Pedro's drawer tip paid 5.00 long, paid a second "
            "time, and paid by a payout held as not a cashier's: the corte's paid to waiters "
            "counts all of it, and what pays no tip prints as Pagadas sin propina, never as "
            "outside this corte.",
            S1, [open_shift, other], orders, _unmatched_payouts(orders), [],
        ),
        (
            "drawer_tips_short_payout_reversed",
            "TM-2298 (skeptic review round 3): a 5.00 payout of Pedro's 57.90 drawer tip, which "
            "is then refunded before the close, puts 5.00 outside this corte, never the whole tip.",
            S1, [open_shift, other], *_short_then_reversed(orders), [],
        ),
    ]  # fmt: skip


def _short_then_reversed(orders: list[p.Order]) -> tuple[list[p.Order], list[p.CashMovement]]:
    pay = orders[0].payments[0]
    gone = pay.model_copy(update={"reversal": reversal(70)})
    short = _payout(1, WAITER, 500, [pay.id])
    return [edit(orders[0], 70, payments=[gone]), *orders[1:]], [short]


def _unmatched_payouts(orders: list[p.Order]) -> list[p.CashMovement]:
    """A long payout of the drawer tip (57.90 + 5.00), a second payout of it and a held one."""
    tip = orders[0].payments[0].id
    held = _payout(3, WAITER, 700, [tip], t=63)
    return [
        _payout(1, WAITER, 6290, [tip]),
        _payout(2, WAITER, 5790, [tip], t=62),
        held.model_copy(update={"flags": [p.SyncFlag.permission_missing]}),
    ]


def _payout_fixes(payout: p.CashMovement) -> list[p.CashMovement]:
    """#1758: two corrections of `payout` another tablet wrote (the tablet never offers one), and
    one in this drawer of a payout of another drawer, which the corte does not hold: the server
    marked it `tip_amount_mismatch` when it arrived, so it counts nowhere either."""
    fixes = [
        p.CashMovement(
            id=uid(4, n), shift_id=payout.shift_id, kind=p.CashMovementKind.correction,
            amount=amount, reason_code="error_de_captura", corrects_id=aim,
            created_at=at(70 + n), created_by=CASHIER, device_id=payout.device_id,
        )
        for n, amount, aim in ((1, 8000, payout.id), (2, -3000, payout.id), (3, 5000, uid(6, 99)))
    ]  # fmt: skip
    marked = fixes[2].model_copy(update={"flags": [p.SyncFlag.tip_amount_mismatch]})
    return [*fixes[:2], marked]


def _table_changed(n: int, t: float, data: dict[str, Any]) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(5, 100 + n), kind=p.OrderEventKind.table_changed, at=at(t), by=WAITER,
        device_id=UUID(int=20), data=data,
    )  # fmt: skip


def _moved_after_tips() -> list[p.Order]:
    """#1693: a bar tab (no table) with a cash tip at second 20, seated on the table at 30; and
    a table with a cash tip at 20, taken off it at 30."""
    seat = _table_changed(1, 30, {"from_channel": "takeout", "to_table_id": str(TABLE),
                                  "to_table_label": "5"})  # fmt: skip
    off = _table_changed(2, 30, {"from_table_id": str(TABLE), "from_table_label": "5",
                                 "to_channel": "takeout"})  # fmt: skip
    seated = _closed(11, _pay(11, 9000, 900), seat)
    taken_off = _closed(12, _pay(12, 9000, 700), off, table=None)
    return [seated, taken_off]


def _not_cash() -> tuple[list[p.Order], list[p.CashMovement]]:
    """#1708: Pedro took each himself on his phone (`by=WAITER`), as a card tip it is still the
    drawer's to pay. The transfer of 155.00 + 15.50 is paid out at second 60; the one of 330.00 +
    33.00 is paid out at 61 and refunded at 70."""
    spei = _closed(11, _pay(11, 15500, 1550, method="transfer", by=WAITER, t=30))
    vale = _closed(12, _pay(12, 20000, 2000, method="other", by=WAITER, t=31))
    voucher = _closed(13, _pay(13, 10000, 500, method="voucher", by=WAITER, t=32))
    refunded = _closed(14, _pay(14, 33000, 3300, method="transfer", by=WAITER, t=33))
    gone = refunded.payments[0].model_copy(update={"reversal": reversal(70)})
    refunded = edit(refunded, 70, payments=[gone])
    moves = [
        _payout(11, WAITER, 1550, [spei.payments[0].id]),
        _payout(14, WAITER, 3300, [gone.id], t=61),
    ]
    return [spei, vale, voucher, refunded], moves


def _reversed_after_payouts(
    orders: list[p.Order], moves: list[p.CashMovement]
) -> tuple[list[p.Order], list[p.CashMovement]]:
    """#1592: the drawer cash tip (paid at second 60) refunded at 70; the card tip refunded at 50
    and paid at 62 from the other drawer."""
    drawer, card, *rest = orders
    gone = [
        edit(doc, t, payments=[doc.payments[0].model_copy(update={"reversal": reversal(t)})])
        for doc, t in ((drawer, 70), (card, 50))
    ]
    card_payout = _payout(3, WAITER, 3683, [card.payments[0].id], into=S2, t=62)
    return [*gone, *rest], [*moves, card_payout]
