"""#1930: the shared corte case of the dishes not on the menu ("Fuera de menú", see
`build_shift_vectors.py`)."""

from typing import Any

from pos_documents import (
    ITEMS,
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
OFF_MENU_ITEM = ITEMS[5]
OFF_MENU_CASES = {"off_menu_dishes": [OFF_MENU_ITEM]}
"""The cases whose catalog has an off-menu item, and its id: the vector's `off_menu`."""


def _dish(n: int, name: str, price: int, qty: str = "1") -> p.OrderLine:
    return line(n, price, qty, item=5).model_copy(update={"name": name})


def _closed(doc: p.Order, t: float) -> p.Order:
    return edit(
        doc,
        t,
        status=p.OrderStatus.closed,
        closed_at=at(t),
        events=[event(1, "closed", t=t)],
    )


def off_menu_dishes() -> list[tuple[Any, ...]]:
    """Two bills with the same dish at one price (units summed) and at another, a dish that ties
    on amount with another (name order), a dish taken off, an ordinary dish, and an open order's
    dish: only the live lines of the closed sales are listed."""
    closed = shift(1, close=shift_close(200, counted=150000))
    flor = "Quesadillas de flor"
    first = _closed(
        order(
            [_dish(1, flor, 9500, "2"), line(2, 3000, item=1), _dish(3, "Tamal", 8000)],
            payments=[payment(1, 30000, t=20, shift_id=S1)],
            id=uid(9, 1),
            folio="A-0001",
        ),
        30,
    )
    second = _closed(
        order(
            [
                _dish(1, flor, 9500),
                _dish(2, flor, 12000),
                _dish(3, "Atole", 8000),
                _dish(4, "Mole", 50000).model_copy(update={"void": void(19)}),
            ],
            payments=[payment(2, 29500, t=21, shift_id=S1)],
            id=uid(9, 2),
            folio="A-0002",
        ),
        31,
    )
    still_open = order([_dish(1, "Flautas", 7000)], id=uid(9, 3), folio="A-0003")
    return [
        (
            "off_menu_dishes",
            "The corte lists the dishes not on the menu its closed sales sold, one row per name "
            "and unit price with the units summed, the biggest amount first then the name; a "
            "dish taken off, an ordinary dish and an open order's dish are not listed.",
            closed.id,
            [closed],
            [first, second, still_open],
            [],
            [],
        )
    ]
