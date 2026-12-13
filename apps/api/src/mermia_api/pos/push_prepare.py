"""TM-162: what the documents of a push go through before the merge (`push_apply`).

1. Each document is checked on its own (`tamal_pos_core.check_push`). One that does not pass the
   models stays in the push and the merge answers it `invalid`.
2. A document with an instant outside every calendar the business can have (before 1970, from
   2200 on: a broken clock or a hostile device) is answered `invalid` here and never merged: the
   arithmetic of the merge (business dates, PIN session windows) is not defined that far out.
3. What a device brings for the first time is its own: a new order, line, payment, event, shift
   or cash movement takes the pushing device as its `device_id`, whatever the body says. A
   device cannot pin its sales on another tablet, or dodge `shift_closed` by naming the shift's
   own device. The database does the same on insert.

The merge then reads a request with the refused documents left out, and `in_push_order` puts
the answers back in the order of the push.
"""

import datetime as dt
import logging
from collections.abc import Iterator, Mapping
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

from pydantic import BaseModel, JsonValue

from tamal_contracts.pos import (
    CashMovement,
    Order,
    OrderEvent,
    OrderLine,
    Payment,
    PinSession,
    Shift,
)
from tamal_contracts.sync import PushEntity, PushOutcome, PushRejection, PushRequest, PushResult
from tamal_pos_core import check_push

log = logging.getLogger(__name__)

EARLIEST_INSTANT = dt.datetime(1970, 1, 1, tzinfo=dt.UTC)
LATEST_INSTANT = dt.datetime(2200, 1, 1, tzinfo=dt.UTC)
"""Instants a document may carry: from the first, up to the second (excluded)."""

ENTITIES = (PushEntity.pin_session, PushEntity.shift, PushEntity.order, PushEntity.cash_movement)
"""The order in which a push is merged and answered (contract 03 section 5.1, rule 9)."""

Position = tuple[PushEntity, int]


@dataclass(slots=True)
class Sorted:
    """The documents of a push that pass the models and the calendar, by their position in it."""

    refused: dict[Position, PushResult] = field(default_factory=dict)
    pin_sessions: dict[int, PinSession] = field(default_factory=dict)
    shifts: dict[int, Shift] = field(default_factory=dict)
    orders: dict[int, Order] = field(default_factory=dict)
    cash_movements: dict[int, CashMovement] = field(default_factory=dict)


def _raws(request: PushRequest) -> dict[PushEntity, list[dict[str, JsonValue]]]:
    return {
        PushEntity.pin_session: request.pin_sessions,
        PushEntity.shift: request.shifts,
        PushEntity.order: request.orders,
        PushEntity.cash_movement: request.cash_movements,
    }


def _instants(value: object, path: str = "") -> Iterator[tuple[str, dt.datetime]]:
    if isinstance(value, dt.datetime):
        yield path or "(document)", value
    elif isinstance(value, dict):
        for key, item in value.items():
            yield from _instants(item, f"{path}.{key}" if path else str(key))
    elif isinstance(value, list):
        for n, item in enumerate(value):
            yield from _instants(item, f"{path}.{n}")


def instants(doc: BaseModel) -> Iterator[dt.datetime]:
    return (at for _, at in _instants(doc.model_dump()))


def _out_of_calendar(doc: BaseModel) -> str | None:
    """The field path of the first instant outside the calendar, or None."""
    for path, at in _instants(doc.model_dump()):
        if not EARLIEST_INSTANT <= at < LATEST_INSTANT:
            return path
    return None


def sort_out(request: PushRequest) -> Sorted:
    checked = check_push(request)
    out = Sorted()
    typed: dict[PushEntity, Any] = {
        PushEntity.pin_session: (checked.pin_sessions, out.pin_sessions),
        PushEntity.shift: (checked.shifts, out.shifts),
        PushEntity.order: (checked.orders, out.orders),
        PushEntity.cash_movement: (checked.cash_movements, out.cash_movements),
    }
    for entity in ENTITIES:
        documents, kept = typed[entity]
        for n, doc in enumerate(documents):
            if isinstance(doc, PushResult):
                continue  # the merge answers it `invalid` itself
            path = _out_of_calendar(doc)
            if path is None:
                kept[n] = doc
                continue
            message = (
                f"{path}: an instant before {EARLIEST_INSTANT.year} or from "
                f"{LATEST_INSTANT.year} on; check the device's clock"
            )
            out.refused[(entity, n)] = PushResult(
                entity=entity,
                id=doc.id,
                outcome=PushOutcome.rejected,
                code=PushRejection.invalid,
                message=message,
            )
    return out


# A device's own new facts ------------------------------------------------------------------------


def _own[T: (OrderLine, Payment, OrderEvent, Shift, CashMovement)](fact: T, device_id: UUID) -> T:
    if fact.device_id == device_id:
        return fact
    return fact.model_copy(update={"device_id": device_id})


def _own_order(order: Order, stored: Order | None, device_id: UUID) -> Order:
    seen: set[UUID] = set()
    if stored is not None:
        seen = {x.id for x in stored.lines} | {x.id for x in stored.payments}
        seen |= {x.id for x in stored.events}
    return order.model_copy(
        update={
            "device_id": order.device_id if stored is not None else device_id,
            "lines": [x if x.id in seen else _own(x, device_id) for x in order.lines],
            "payments": [x if x.id in seen else _own(x, device_id) for x in order.payments],
            "events": [x if x.id in seen else _own(x, device_id) for x in order.events],
        }
    )


def own_new_facts(
    sorted_: Sorted,
    device_id: UUID,
    *,
    orders: Mapping[UUID, Order],
    shifts: Mapping[UUID, Shift],
    cash_movements: Mapping[UUID, CashMovement],
) -> dict[Position, BaseModel]:
    """The documents that name another device on something the server does not have yet, with
    the pushing device in its place. `orders`, `shifts` and `cash_movements` are the stored
    ones. A PIN session of another device is the merge's `wrong_device`."""
    owned: dict[Position, BaseModel] = {}
    for n, order in sorted_.orders.items():
        mine = _own_order(order, orders.get(order.id), device_id)
        if mine != order:
            owned[(PushEntity.order, n)] = sorted_.orders[n] = mine
    for n, shift in sorted_.shifts.items():
        if shift.id not in shifts and shift.device_id != device_id:
            owned[(PushEntity.shift, n)] = sorted_.shifts[n] = _own(shift, device_id)
    for n, movement in sorted_.cash_movements.items():
        if movement.id not in cash_movements and movement.device_id != device_id:
            owned[(PushEntity.cash_movement, n)] = sorted_.cash_movements[n] = _own(
                movement, device_id
            )
    for entity, n in owned:
        log.warning(
            "pos push: device %s sent new facts of %s %s as another device's; stored as its own",
            device_id,
            entity.value,
            owned[(entity, n)].id,  # type: ignore[attr-defined]
        )
    return owned


# The request the merge reads, and the answers in push order ---------------------------------------


def for_the_merge(
    request: PushRequest,
    refused: Mapping[Position, PushResult],
    owned: Mapping[Position, BaseModel],
) -> PushRequest:
    """The push with the refused documents left out and the owned ones in their new form. The
    rest is passed as it came, so the merge checks it exactly as the device sent it."""
    lists: dict[PushEntity, list[dict[str, JsonValue]]] = {}
    for entity, raws in _raws(request).items():
        lists[entity] = [
            owned[(entity, n)].model_dump(mode="json") if (entity, n) in owned else raw
            for n, raw in enumerate(raws)
            if (entity, n) not in refused
        ]
    return request.model_copy(
        update={
            "pin_sessions": lists[PushEntity.pin_session],
            "shifts": lists[PushEntity.shift],
            "orders": lists[PushEntity.order],
            "cash_movements": lists[PushEntity.cash_movement],
        }
    )


def in_push_order(
    request: PushRequest, refused: Mapping[Position, PushResult], merged: list[PushResult]
) -> list[PushResult]:
    """The merge answers each document it read, entity by entity in push order; the refused
    ones go back in their places."""
    answers = iter(merged)
    raws = _raws(request)
    return [
        refused[(entity, n)] if (entity, n) in refused else next(answers)
        for entity in ENTITIES
        for n in range(len(raws[entity]))
    ]
