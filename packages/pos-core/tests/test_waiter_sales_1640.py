"""#1640 (proposed, recommended default "venta-por-cobro"): a closed bill's sale is split by who
held the table when each payment was taken, by the same verified hand-overs that decide whose
tips are whose (`hand_overs.waiter_at`, #1602): an unverified hand-over moves no sale either. A
bill counts as one "cuenta cobrada" for whoever held it when it closed (`holder_at_close`).
Mirror of `apps/app/src/local/waiterSales.test.ts`. Fixed clocks: `at(seconds)`.

Ana and Beto are waiters; Pedro (WAITER) is a third one.
"""

from dataclasses import replace
from typing import Any
from uuid import UUID

from pos_documents import CTX, ITEMS, STAFF, WAITER, at, edit, event, line, order, payment, uid

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.waiter_sales import holder_at_close, sales_by_waiter

ANA, BETO = UUID(int=15), UUID(int=16)
PEOPLE = {**STAFF, ANA: ROLE_PERMISSIONS[Role.waiter], BETO: ROLE_PERMISSIONS[Role.waiter]}
KNOWS = replace(CTX, staff=PEOPLE, menu_item_ids=ITEMS)

# Mesa 5: one 150.00 dish (IVA included), Ana's table
TABLE = order([line(1, 15000)], opened_by=ANA, assigned_to=ANA)
TOTAL = TABLE.totals.total
HALF = TOTAL // 2


def _move(
    n: int, t: float, frm: UUID, to: UUID, *, by: UUID | None = None, device: int = 1
) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(5, n, device),
        kind=p.OrderEventKind.waiter_changed,
        at=at(t),
        by=by or frm,
        device_id=UUID(int=20 + device),
        data={"from": str(frm), "to": str(to)},
    )


def _pay(n: int, t: float, amount: int, who: UUID, *, method: str = "cash", tip: int = 0,
         device: int = 1) -> p.Payment:  # fmt: skip
    pay = payment(n, amount, t=t, method=method, tip=tip, device=device)
    return pay.model_copy(update={"created_by": who})


def _with(doc: p.Order, t: float, *facts: p.OrderEvent | p.Payment) -> p.Order:
    """A device adds facts at second `t`; a hand-over sets `assigned_to` as the app does."""
    events = [*doc.events, *(f for f in facts if isinstance(f, p.OrderEvent))]
    payments = [*doc.payments, *(f for f in facts if isinstance(f, p.Payment))]
    changes: dict[str, Any] = {"events": events, "payments": payments}
    for f in facts:
        if isinstance(f, p.OrderEvent) and f.kind is p.OrderEventKind.waiter_changed:
            changes["assigned_to"] = UUID(str(f.data["to"]))
    return edit(doc, t, **changes)


def _closed(doc: p.Order, t: float, device: int = 2) -> p.Order:
    closing = event(1, "closed", t=t, device=device)
    return edit(doc, t, status=p.OrderStatus.closed, closed_at=at(t), events=[*doc.events, closing])


def _stored(*pushes: p.Order) -> p.Order:
    held: p.Order | None = None
    for pushed in pushes:
        held = merge_order(held, pushed, KNOWS).document
    assert held is not None
    return held


def _round_17() -> tuple[p.Order, p.Order]:
    """Ana's tablet: half by card with a 10 % tip at 10, the table to Beto at 20. Beto's tablet
    (which pulled Ana's): the rest in cash at 30, and the bill closes at 31."""
    anas = _with(
        _with(TABLE, 10, _pay(1, 10, HALF, ANA, method="card", tip=HALF // 10)),
        20,
        _move(1, 20, ANA, BETO),
    )
    betos = _closed(_with(anas, 30, _pay(2, 30, TOTAL - HALF, BETO, device=2)), 31)
    return anas, betos


def test_round_17_each_payment_s_sale_and_tip_go_to_who_held_the_table_then() -> None:
    anas, betos = _round_17()
    held = _stored(anas, betos)
    assert held.status is p.OrderStatus.closed and SyncFlag.hand_over_unverified not in held.flags
    assert sales_by_waiter(held) == {ANA: HALF, BETO: TOTAL - HALF}
    # the tip of her payment is hers, by the same rule
    assert waiter_at(held, held.payments[0].created_at) == ANA
    # the bill is Beto's "cuenta cobrada": he held it when it closed
    assert holder_at_close(held) == BETO
    # nothing is lost or counted twice
    assert sum(sales_by_waiter(held).values()) == held.totals.total


def test_two_devices_in_any_order_end_the_same() -> None:
    anas, betos = _round_17()
    one, two = _stored(anas, betos), _stored(betos, anas)
    assert one == two
    assert sales_by_waiter(one) == sales_by_waiter(two) == {ANA: HALF, BETO: TOTAL - HALF}
    # and with Beto's tablet never having seen Ana's hand-over fact first-hand (each pushes only
    # what it added on top of what it pulled)
    assert _stored(betos) == one


def test_an_unverified_hand_over_moves_no_sale() -> None:
    # Pedro, a third waiter, hands Ana's table to Beto from his tablet: stored, flagged, and
    # Beto's cash at 30 is still taken while the table is (verifiably) Ana's
    forged = _with(
        _with(TABLE, 10, _pay(1, 10, HALF, ANA, method="card", tip=HALF // 10)),
        20,
        _move(1, 20, ANA, BETO, by=WAITER),
    )
    done = _stored(_closed(_with(forged, 30, _pay(2, 30, TOTAL - HALF, BETO, device=2)), 31))
    assert done.events[-2].unproven and SyncFlag.hand_over_unverified in done.flags
    assert done.assigned_to == BETO
    assert sales_by_waiter(done) == {ANA: TOTAL}
    assert holder_at_close(done) == ANA


def test_a_hand_over_and_then_its_undo() -> None:
    # Ana hands the table to Beto at 20 and takes it back at 25 ("Deshacer": she is its
    # receiver); both payments after it are hers
    back = _with(
        _with(TABLE, 10, _pay(1, 10, HALF, ANA, method="card")),
        25,
        _move(1, 20, ANA, BETO),
        _move(2, 25, BETO, ANA, by=ANA),
    )
    done = _stored(_closed(_with(back, 30, _pay(2, 30, TOTAL - HALF, ANA)), 31))
    assert SyncFlag.hand_over_unverified not in done.flags
    assert sales_by_waiter(done) == {ANA: TOTAL}
    assert holder_at_close(done) == ANA
    # Beto took a payment in the five seconds the table was his: that part is his
    between = _with(
        _with(TABLE, 10, _move(1, 20, ANA, BETO)),
        22,
        _pay(1, 22, HALF, BETO, method="card"),
    )
    between = _with(between, 25, _move(2, 25, BETO, ANA, by=ANA))
    split = _stored(_closed(_with(between, 30, _pay(2, 30, TOTAL - HALF, ANA)), 31))
    assert sales_by_waiter(split) == {BETO: HALF, ANA: TOTAL - HALF}


def test_a_payment_on_the_hand_over_s_millisecond_is_the_receiver_s() -> None:
    # and one a millisecond before is the giver's; the clocks are read to the millisecond
    same = edit(
        TABLE,
        40,
        payments=[_pay(1, 19.999, HALF, ANA), _pay(2, 20.0004, TOTAL - HALF, BETO)],
        events=[_move(1, 20, ANA, BETO)],
        assigned_to=BETO,
    )
    assert sales_by_waiter(same) == {ANA: HALF, BETO: TOTAL - HALF}


def test_the_shares_never_pass_the_total_and_what_no_payment_covers_is_the_holder_s() -> None:
    # a reversed payment counts nothing; payments past the total are capped, earliest first
    reversed_pay = _pay(3, 5, TOTAL, BETO).model_copy(
        update={
            "reversal": p.PaymentReversal(
                at=at(6), by=BETO, reason_code="charged_wrong", device_id=UUID(int=21)
            )
        }
    )
    over = edit(
        TABLE,
        40,
        payments=[reversed_pay, _pay(1, 10, TOTAL - 100, ANA), _pay(2, 30, 500, BETO, device=2)],
        events=[_move(1, 20, ANA, BETO)],
        assigned_to=BETO,
    )
    assert sales_by_waiter(over) == {ANA: TOTAL - 100, BETO: 100}
    # a bill with no payment (nothing to pay, or paid outside) is all the holder's
    unpaid = edit(TABLE, 40, events=[_move(1, 20, ANA, BETO)], assigned_to=BETO)
    assert sales_by_waiter(unpaid) == {BETO: TOTAL}
    # a hand-over to an id in no canonical spelling: that holder is nobody
    nobody = edit(
        TABLE,
        40,
        events=[_move(1, 20, ANA, BETO).model_copy(update={"data": {"from": str(ANA), "to": "x"}})],
    )
    assert holder_at_close(nobody) is None
    assert sales_by_waiter(nobody) == {}
