"""TM-2126 (waiter loop r122): two tablets tapping "Enviar" on one table within a few seconds left
two `sent` events naming one dish, and Cocina drew a second "Adición" ticket for it while the bill
counted it once. A station draws a dish from the earliest `sent` event of that station naming it,
the send the line's set-once `sent_at` keeps; a later event draws only what is new, and nothing
when all was sent (no ticket, no print). The cases are shared with the tablet
(`vectors/kitchen_tickets.json`, `firstSends.vectors.test.ts`), in every order of arrival.
"""

import itertools
import json
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, at, event, line, order

from tamal_contracts import pos as p
from tamal_pos_core import merge_order
from tamal_pos_core.kitchen_tickets import ticket_lines

VECTORS = json.loads((Path(__file__).parent / "vectors/kitchen_tickets.json").read_text())
CASES: list[dict[str, Any]] = VECTORS["cases"]
IDS: dict[str, str] = VECTORS["ids"]
LINES: dict[str, str] = VECTORS["lines"]


def _event(spec: dict[str, Any]) -> p.OrderEvent:
    station = spec["station"]
    data: dict[str, Any] = {"line_ids": [LINES[x] for x in spec["line_ids"]]}
    if station is not None:
        data["station_id"] = VECTORS["stations"][station]
    return p.OrderEvent(
        id=UUID(IDS[spec["id"]]),
        kind=p.OrderEventKind.sent,
        at=at(spec["at"]),
        by=UUID(VECTORS["people"][spec["by"]]),
        device_id=UUID(VECTORS["devices"][spec["device"]]),
        data=data,
    )


@pytest.mark.parametrize("case", CASES, ids=[c["name"] for c in CASES])
def test_the_vectors_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    events = [_event(spec) for spec in case["events"]]
    want = {
        UUID(IDS[name]): [UUID(LINES[x]) for x in lines] for name, lines in case["expect"].items()
    }
    for arrival in itertools.permutations(events):
        assert ticket_lines(order(events=list(arrival))) == want, case["name"]


STATION = str(UUID(int=30))


def _sent(n: int, device: int, t: float, *dishes: p.OrderLine) -> p.OrderEvent:
    """A tablet's "Enviar" at Cocina: its `sent` event naming the dishes."""
    return event(n, "sent", t=t, device=device).model_copy(
        update={"data": {"station_id": STATION, "line_ids": [str(d.id) for d in dishes]}}
    )


def _tablet(device: int, t: float, sent: list[p.OrderLine], unsent: list[p.OrderLine]) -> p.Order:
    """The order as one tablet pushes it after its "Enviar" at `t` of the dishes `sent`."""
    round_id = UUID(int=40 + device)
    marked = [d.model_copy(update={"sent_at": at(t), "round_id": round_id}) for d in sent]
    return order([*marked, *unsent], events=[_sent(1, device, t, *sent)], t=t)


def _merged(first: p.Order, second: p.Order) -> p.Order:
    stored = merge_order(None, first, CTX).document
    assert stored is not None
    both = merge_order(stored, second, CTX).document
    assert both is not None
    return both


def _drawn(document: p.Order) -> list[list[UUID]]:
    """The tickets the station draws, oldest first (a send that draws nothing is no ticket)."""
    tickets = ticket_lines(document)
    sends = sorted(
        (e for e in document.events if e.kind is p.OrderEventKind.sent),
        key=lambda e: (e.at, e.id),
    )
    return [tickets[e.id] for e in sends if tickets[e.id]]


@pytest.mark.parametrize("a_first", [True, False])
def test_two_sends_of_the_same_dish_merged_in_either_order_give_one_ticket(a_first: bool) -> None:
    gringa = line(1)
    on_a = _tablet(1, 10, [gringa], [])
    on_b = _tablet(2, 11.5, [gringa], [])
    document = _merged(on_a, on_b) if a_first else _merged(on_b, on_a)
    # Both events are kept (a union by id) and the dish keeps Ana's earlier send.
    assert len([e for e in document.events if e.kind is p.OrderEventKind.sent]) == 2
    (kept,) = document.lines
    assert (kept.sent_at, kept.round_id) == (at(10), UUID(int=41))
    assert _drawn(document) == [[gringa.id]]


@pytest.mark.parametrize("a_first", [True, False])
def test_a_send_with_new_and_already_sent_dishes_draws_only_the_new(a_first: bool) -> None:
    gringa, beer = line(1), line(2)
    on_a = _tablet(1, 10, [gringa], [beer])
    on_b = _tablet(2, 11.5, [gringa, beer], [])
    document = _merged(on_a, on_b) if a_first else _merged(on_b, on_a)
    assert _drawn(document) == [[gringa.id], [beer.id]]


@pytest.mark.parametrize("a_first", [True, False])
def test_the_print_owed_for_a_later_send_of_the_same_dish_prints_nothing(a_first: bool) -> None:
    """A tablet prints an owed ticket (a take-out's fire time) from its own `sent` event: what that
    event draws, so the tablet whose send came second prints no second slip."""
    gringa = line(1)
    on_a = _tablet(1, 10, [gringa], [])
    on_b = _tablet(2, 11.5, [gringa], [])
    document = _merged(on_a, on_b) if a_first else _merged(on_b, on_a)
    tickets = ticket_lines(document)
    assert tickets[on_a.events[0].id] == [gringa.id]
    assert tickets[on_b.events[0].id] == []


def test_a_send_with_no_line_ids_draws_nothing() -> None:
    bare = event(1, "sent").model_copy(update={"data": {"station_id": STATION, "line_ids": "x"}})
    assert ticket_lines(order(events=[bare])) == {bare.id: []}


def test_an_id_in_another_spelling_draws_nothing() -> None:
    dish = line(1)
    loud = event(1, "sent").model_copy(
        update={"data": {"station_id": STATION, "line_ids": [str(dish.id).upper()]}}
    )
    assert ticket_lines(order([dish], events=[loud])) == {loud.id: []}
