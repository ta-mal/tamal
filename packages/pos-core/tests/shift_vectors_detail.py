"""#1686: the shared corte case of the listed voids, remakes and reversed payments (see
`build_shift_vectors.py`)."""

from typing import Any

from pos_documents import (
    CASHIER,
    MANAGER,
    WAITER,
    at,
    edit,
    event,
    line,
    order,
    payment,
    shift,
    shift_close,
    uid,
    void,
)

from tamal_contracts import pos as p

S1 = uid(8, 1)


def _sent(one: p.OrderLine, t: float) -> p.OrderLine:
    return one.model_copy(update={"sent_at": at(t)})


def _reversed(pay: p.Payment, t: float, *, undo: bool = False) -> p.Payment:
    gone = p.PaymentReversal(
        at=at(t), by=CASHIER, authorized_by=None if undo else MANAGER,
        reason_code="undo_charge" if undo else "charged_wrong",
        note=None if undo else "Era de otra mesa",
    )  # fmt: skip
    return pay.model_copy(update={"reversal": gone})


def corte_detail() -> list[tuple[Any, ...]]:
    """Waiter loop round 24: a Coca-Cola taken off after the bar made it with a manager's PIN, a
    partial void of two of three tacos, a remake with its cost and one with none, a card payment
    reverted with a manager's PIN (the bill reopened), and a cash payment undone with no PIN."""
    closed = shift(1, close=shift_close(200, counted=154500, by=MANAGER))
    quesadilla = _sent(line(1, 4500, item=1), 5)
    coca = _sent(line(2, 3000, item=2), 5).model_copy(
        update={
            "void": void(20, by=WAITER, authorized_by=MANAGER, was_prepared=True).model_copy(
                update={"reason_code": "quality", "note": "Sin gas"}
            )
        }
    )
    tacos = _sent(line(3, 2000, "3", item=3), 6).model_copy(
        # the same instant as the Coca-Cola's; the bill's order already puts the Coca-Cola first,
        # so the id tie-break is proven by the case `carried_take_off_by_a_join_from_a_copy`
        # (two voids at one instant across bills: without the id the tablet's twin disagrees)
        update={"void": void(20, by=WAITER, authorized_by=MANAGER)}
    )
    kept = _sent(line(4, 2000, "1", item=3), 6).model_copy(
        update={"created_at": at(20), "created_by": WAITER, "round_id": tacos.round_id}
    )
    remakes = [
        event(1, "line_remade", t=25, by=WAITER).model_copy(
            update={
                "data": {"line_id": str(quesadilla.id), "station_id": str(uid(40, 1))},
                "reason_code": "mal_hecho", "waste_cost": 1101,
            }
        ),
        event(2, "line_remade", t=26, by=WAITER).model_copy(
            update={
                "data": {"line_id": str(kept.id), "station_id": str(uid(40, 1))},
                "note": "Sin cebolla",
            }
        ),
    ]  # fmt: skip
    mesa2 = order(
        [quesadilla, coca, tacos, kept],
        payments=[payment(1, 6500, t=40, method="cash", shift_id=S1)],
        id=uid(9, 2),
        folio="D-0002",
    )
    mesa2 = edit(
        mesa2, 41, status=p.OrderStatus.closed, closed_at=at(41),
        events=[*remakes, event(3, "closed", t=41)],
    )  # fmt: skip
    mesa1 = order(
        [_sent(line(1, 15000, device=1), 5)],
        payments=[
            _reversed(payment(1, 15000, t=30, device=1, tip=2250, shift_id=S1), 60),
            _reversed(payment(2, 4000, t=31, device=1, method="cash", shift_id=S1), 35, undo=True),
        ],
        id=uid(9, 1),
        folio="D-0001",
    )
    return [*_corte_detail(closed, mesa2, mesa1), *_held_takeout(closed)]


def _held_takeout(closed: p.Shift) -> list[tuple[Any, ...]]:
    """TM-2138 (proposed): a take-out for later (fires at second 900) whose beer was taken off
    while it was still "Programado" (no PIN, never in the kitchen) and whose flan was taken off
    after "Mandar ya" with a manager's PIN. Both are listed; only the beer is `kitchen_held`."""
    beer = _sent(line(1, 3500, item=4), 5).model_copy(update={"void": void(60, by=WAITER)})
    flan = _sent(line(2, 4000, item=5), 5).model_copy(
        update={"void": void(130, by=WAITER, authorized_by=MANAGER)}
    )
    taco = _sent(line(3, 2500, item=3), 5)
    nena = order(
        [beer, flan, taco],
        payments=[payment(1, 2500, t=150, method="cash", shift_id=S1)],
        events=[event(4, "sent", t=5), event(5, "kitchen_fired", t=120)],
        id=uid(9, 3),
        folio="D-0003",
        channel=p.OrderChannel.takeout,
        name="Nena",
        pickup_at=at(1800),
        pickup_due_at=at(1800),
    )
    nena = edit(
        nena, 151, status=p.OrderStatus.closed, closed_at=at(151),
        events=[*nena.events, event(6, "closed", t=151)],
    )  # fmt: skip
    return [
        (
            "corte_detail_held_takeout",
            "A take-out for later: a dish taken off while it was still held from the kitchen is "
            "listed marked as never in the kitchen; one taken off after Mandar ya is not.",
            closed.id,
            [closed],
            [nena],
            [],
            [],
        )
    ]


def _corte_detail(closed: p.Shift, mesa2: p.Order, mesa1: p.Order) -> list[tuple[Any, ...]]:
    return [
        (
            "corte_detail",
            "Each void, remake and reversed payment the corte counts, one row each with who did "
            "it and who allowed it: a void after the bar made it, a partial void at the same "
            "instant, a remake with "
            "its cost and one with none, a card reverted with a manager's PIN and a cash payment "
            "undone with none.",
            closed.id,
            [closed],
            [mesa2, edit(mesa1, 60, reopen_count=1)],
            [],
            [],
        )
    ]
