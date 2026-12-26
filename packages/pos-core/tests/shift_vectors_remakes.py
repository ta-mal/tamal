"""#1597: the shared corte case of the remakes ("Rehacer", see `build_shift_vectors.py`)."""

from typing import Any

from pos_documents import (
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


def _remake(n: int, line_id: str, cost: int | None, t: float) -> p.OrderEvent:
    data = {"line_id": line_id, "station_id": str(uid(40, 1))}
    return event(n, "line_remade", t=t, by=WAITER).model_copy(
        update={"data": data, "note": "Sin cebolla", "reason_code": "cliente", "waste_cost": cost}
    )


def _closed(doc: p.Order, t: float, *events: p.OrderEvent) -> p.Order:
    instant: dict[str, Any] = {"closed_at": at(t)}
    return edit(
        doc,
        t,
        status=p.OrderStatus.closed,
        events=[*events, event(1, "closed", t=t)],
        **instant,
    )


def remakes() -> list[tuple[Any, ...]]:
    """Remakes of two sold checks: one at its recipe cost, one with none ("sin costo
    registrado"), one naming its line in capitals (counted), and two that name no line of their
    order (another order's line, a braced id): those count nowhere. A remake changes no price,
    so the sales are the dishes' once. An open order's remake waits for its sale."""
    closed = shift(1, close=shift_close(200, counted=150000))
    first = order(
        [line(1, 8500, "2").model_copy(update={"sent_at": at(10)})],
        payments=[payment(1, 17000, t=20, shift_id=S1)],
        id=uid(9, 1),
        folio="A-0001",
    )
    taken_off = line(4, 2500).model_copy(update={"sent_at": at(11), "void": void(19)})
    second = order(
        [line(2, 4000).model_copy(update={"sent_at": at(11)}), taken_off],
        payments=[payment(2, 4000, t=21, shift_id=S1)],
        id=uid(9, 2),
        folio="A-0002",
    )
    still_open = order(
        [line(3, 3000).model_copy(update={"sent_at": at(12)})], id=uid(9, 3), folio="A-0003"
    )
    one, two, three = (str(uid(2, n)) for n in (1, 2, 3))
    docs = [
        _closed(
            first,
            30,
            _remake(5, one, 6300, 25),
            _remake(6, one.upper(), 6300, 26),
            _remake(7, two, 900, 27),  # another order's line: no remake of this one
        ),
        _closed(
            second,
            31,
            _remake(8, two, None, 28),
            _remake(9, "{" + two + "}", 100, 29),
            # A dish taken off (another tablet's void raced the remake): the void counts it.
            _remake(11, str(uid(2, 4)), 700, 18),
        ),
        edit(still_open, 32, events=[_remake(10, three, 2000, 32)]),
    ]
    return [
        (
            "remakes",
            "Remakes count on the sold checks' corte with their recipe cost, or none; one naming "
            "no line of its order, or naming it in another form than the canonical id, counts "
            "nowhere; one of a dish taken off counts as the void only; an open order's waits "
            "for its sale.",
            closed.id,
            [closed],
            docs,
            [],
            [],
        )
    ]
