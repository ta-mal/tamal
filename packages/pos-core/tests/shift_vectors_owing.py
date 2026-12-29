"""#2168 (proposed, recommended default): the shared corte case of closed bills that still owe
(`owing_orders`; see `build_shift_vectors.py`).

Lucía's take-out: $160.00 and a $120.00 dish another tablet rang after the cashier charged the
$160.00 in cash and closed it, then "Entregar sin cobrar" (a `picked_up` event). Mesa 1 paid its
$90.00 in full; a bag closed at $0.00 owes nothing. The corte sold $370.00, took $250.00 and
lists Lucía's bag: $120.00 still to charge.
"""

from typing import Any

from pos_documents import event, shift, shift_close
from shift_vectors_open_orders import R1, _closed, _mesa, _pay

from tamal_contracts import pos as p


def lucia_handed_out_owing() -> p.Order:
    """The bag, closed at second 31 owing $120.00, handed out at second 60."""
    bag = _mesa(21, [16000, 12000], [_pay(21, 16000, method="cash", t=30)])
    bag = bag.model_copy(
        update={"channel": p.OrderChannel.takeout, "table_label": None, "name": "Lucía"}
    )
    bag = _closed(bag, 31, 21)
    out = event(721, "picked_up", t=60)
    return bag.model_copy(update={"events": [*bag.events, out]})


def owing_orders() -> list[p.Order]:
    """Lucía's bag, Mesa 1 paid in full and a take-out closed at $0.00."""
    mesa1 = _closed(_mesa(22, [9000], [_pay(22, 9000, t=40)]), 41, 22)
    zero = _mesa(23, [], []).model_copy(update={"channel": p.OrderChannel.takeout})
    return [lucia_handed_out_owing(), mesa1, _closed(zero, 50, 23)]


def owing_shift() -> p.Shift:
    """The drawer, closed at second 300 (counted $660.00: the $500.00 float and $160.00)."""
    return shift(51, close=shift_close(300, counted=66000), opening_float=50000)


FLOOD_DUE_STEP = 37
"""Bill n of the flood owes ((n * 37) mod 52 + 1) pesos: every amount from $1.00 to $52.00 once,
in no order of closing (37 and 52 share no factor). The two smallest, $1.00 and $2.00, are bills
0 and 45 (45 * 37 = 1665 = 32 * 52 + 1)."""


def owing_flood() -> list[p.Order]:
    """52 closed bills owing $1.00 ... $52.00 in no order of closing, each closed a second after
    the one before but the last two at the same instant, handed in with the higher id first:
    the list keeps 50, the biggest dues (bills 0 and 45 out), by close then id, and counts 52."""
    bags = []
    for n in range(52):
        due = 100 * ((n * FLOOD_DUE_STEP) % 52 + 1)
        bag = _mesa(100 + n, [10000, due], [_pay(100 + n, 10000, t=30)])
        bags.append(_closed(bag, 31 + min(n, 50), 100 + n))
    return [*bags[:50], bags[51], bags[50]]


def owing_cases() -> list[tuple[Any, ...]]:
    return [
        (
            "owing_bag_handed_out",
            "A take-out that still owes $120.00 (a dish rung after it was charged and closed), "
            "handed out with Entregar sin cobrar, Mesa 1 paid in full and a bag closed at $0.00 "
            "(#2168): the corte lists the one closed bill with $120.00 still to charge.",
            R1, [owing_shift()], owing_orders(), [], [],
        ),
        (
            "owing_bills_past_the_cap",
            "52 closed bills that still owe $1.00 to $52.00, the last two closed at the same "
            "instant (#2168): 50 listed, the biggest dues, by close then id; all 52 counted.",
            R1, [owing_shift()], owing_flood(), [], [],
        ),
    ]  # fmt: skip
