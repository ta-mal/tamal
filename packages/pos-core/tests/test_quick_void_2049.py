"""#2049 (proposed, recommended default "anulacion-rapida"): the waiter who sent a dish takes it
back with no manager's PIN for a few seconds after Enviar, before the kitchen started it. The
server decides by its own receipts (the send stored in an earlier push, the void received within
`QUICK_VOID.receipt` of it) and the document (only the sender, her own line, once, not started).
Anything else is stored, never refused, and flagged `permission_missing`."""

import json
from dataclasses import replace
from datetime import datetime, timedelta
from decimal import Decimal as D
from pathlib import Path
from uuid import UUID

import pytest
from pos_documents import (
    CTX,
    ITEMS,
    STAFF,
    WAITER,
    at,
    event,
    line,
    order,
    priced,
    void,
    with_line,
)

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.context import PushContext
from tamal_pos_core.corte_detail import void_items
from tamal_pos_core.quick_void import QUICK_VOID

OTHER_WAITER = UUID(int=15)
BEER = line(1, 4500, t=5)
SENT = at(10)
"""The tablet's `sent_at` of the beer."""
SENT_GOT = at(10.4)
"""When the server stored the beer as sent."""
VECTORS = Path(__file__).parents[2] / "api-contracts/vectors/quick_void.json"


def staff() -> dict[UUID, frozenset[Permission]]:
    return {**STAFF, OTHER_WAITER: ROLE_PERMISSIONS[Role.waiter]}


def at_server(
    seconds: float,
    *,
    sent: datetime | None = SENT_GOT,
    void_got: datetime | None = None,
    events: dict[UUID, datetime] | None = None,
) -> PushContext:
    """The server `seconds` after it stored the send."""
    return replace(
        CTX,
        staff=staff(),
        menu_item_ids=ITEMS,
        received_at=SENT_GOT + timedelta(seconds=seconds),
        sends_received={} if sent is None else {BEER.id: sent},
        voids_received={} if void_got is None else {BEER.id: void_got},
        events_received=events or {},
    )


def sent_order(*events: p.OrderEvent) -> p.Order:
    beer = BEER.model_copy(update={"sent_at": SENT})
    sent = p.OrderEvent(
        id=UUID(int=7_000_900),
        kind=p.OrderEventKind.sent,
        at=SENT,
        by=WAITER,
        device_id=BEER.device_id,
        data={"line_ids": [str(BEER.id)]},
    )
    return order([beer], events=[sent, *events], t=10)


def stored(*events: p.OrderEvent) -> p.Order:
    document = merge_order(None, sent_order(*events), at_server(0, sent=None)).document
    assert document is not None
    return document


def quick(t: float = 20, *, by: UUID = WAITER, **changes: object) -> p.LineVoid:
    return void(t, by=by).model_copy(update={"quick": True, **changes})


def voided(document: p.Order, gone: p.LineVoid, *events: p.OrderEvent) -> p.Order:
    lines = with_line(document, BEER.id, void=gone)
    return priced(
        document.model_copy(
            update={"lines": lines, "events": [*document.events, *events], "updated_at": gone.at}
        )
    )


def flags(document: p.Order, ctx: PushContext, base: p.Order | None = None) -> list[SyncFlag]:
    held = base if base is not None else stored()
    merged = merge_order(held, document, ctx)
    assert merged.document is not None  # stored, never refused
    return merged.result.flags


def test_a_waiter_has_no_pos_void() -> None:
    assert Permission.pos_void not in ROLE_PERMISSIONS[Role.waiter]


def test_inside_the_window_the_sender_needs_no_manager() -> None:
    assert flags(voided(stored(), quick()), at_server(10)) == []


def test_an_ordinary_void_by_the_same_waiter_still_needs_a_manager() -> None:
    plain = void(20, by=WAITER)
    assert SyncFlag.permission_missing in flags(voided(stored(), plain), at_server(10))


def test_received_after_the_servers_window_is_flagged_not_refused() -> None:
    edge = QUICK_VOID.receipt.total_seconds()
    assert flags(voided(stored(), quick()), at_server(edge)) == []
    late = flags(voided(stored(), quick()), at_server(edge + 1))
    assert SyncFlag.permission_missing in late


def test_a_backdated_void_is_judged_by_the_servers_clock() -> None:
    # The tablet dates it 10 s after Enviar; the server gets it an hour later.
    assert SyncFlag.permission_missing in flags(voided(stored(), quick()), at_server(3600))


def test_dated_past_the_window_by_the_tablet_is_flagged() -> None:
    late = quick(10 + QUICK_VOID.dates.total_seconds() + 1)
    assert SyncFlag.permission_missing in flags(voided(stored(), late), at_server(10))
    early = quick(9)  # before the send: not a take-back of a sent dish
    assert SyncFlag.permission_missing in flags(voided(stored(), early), at_server(10))


def test_another_waiter_cannot_quick_void_the_line() -> None:
    other = quick(by=OTHER_WAITER)
    assert SyncFlag.permission_missing in flags(voided(stored(), other), at_server(10))


def test_a_line_another_person_sent_is_not_the_voiders() -> None:
    by_other = p.OrderEvent(
        id=UUID(int=7_000_901),
        kind=p.OrderEventKind.sent,
        at=SENT,
        by=OTHER_WAITER,
        device_id=BEER.device_id,
        data={"line_ids": [str(BEER.id)]},
    )
    base = stored(by_other)
    assert SyncFlag.permission_missing in flags(voided(base, quick()), at_server(10), base)


@pytest.mark.parametrize("kind", ["kitchen_ready", "served", "allergy_checked"])
def test_a_started_dish_needs_a_manager(kind: str) -> None:
    ready = event(50, kind, t=15).model_copy(
        update={"data": {"station_id": str(UUID(int=60)), "line_ids": [str(BEER.id)]}}
    )
    base = stored(ready)
    got = {ready.id: SENT_GOT + timedelta(seconds=5)}
    pushed = voided(base, quick())
    assert SyncFlag.permission_missing in flags(pushed, at_server(10, events=got), base)


def test_a_listo_that_only_comes_after_the_void_keeps_it_quick() -> None:
    first = merge_order(stored(), voided(stored(), quick()), at_server(10)).document
    assert first is not None and first.flags == []
    # The cook clears the ticket that still listed the struck beer, later, after the void.
    ready = event(51, "kitchen_ready", t=40).model_copy(
        update={"data": {"station_id": str(UUID(int=60)), "line_ids": [str(BEER.id)]}}
    )
    later = priced(
        first.model_copy(update={"events": [*first.events, ready], "updated_at": at(40)})
    )
    ctx = at_server(30, void_got=SENT_GOT + timedelta(seconds=10))
    assert SyncFlag.permission_missing not in flags(later, ctx, first)


def test_send_and_void_arriving_together_are_flagged() -> None:
    # Offline: the server never stored the send before the void; a manager looks.
    together = voided(sent_order(), quick())
    merged = merge_order(None, together, at_server(10, sent=None))
    assert merged.document is not None
    assert SyncFlag.permission_missing in merged.result.flags


def test_prepared_or_authorized_is_not_a_quick_void() -> None:
    prepared = quick(was_prepared=True)
    assert SyncFlag.permission_missing in flags(voided(stored(), prepared), at_server(10))


def test_the_verdict_stays_on_later_pushes_from_the_stored_receipts() -> None:
    late = merge_order(stored(), voided(stored(), quick()), at_server(3600)).document
    assert late is not None and SyncFlag.permission_missing in late.flags
    again = at_server(7200, void_got=SENT_GOT + timedelta(seconds=3600))
    assert SyncFlag.permission_missing in flags(late, again, late)
    honest = merge_order(stored(), voided(stored(), quick()), at_server(10)).document
    assert honest is not None and honest.flags == []
    kept = at_server(7200, void_got=SENT_GOT + timedelta(seconds=10))
    assert flags(honest, kept, honest) == []
    # Without the stored void's receipt the server cannot tell: never exempt.
    assert SyncFlag.permission_missing in flags(honest, at_server(7200), honest)


def test_the_units_a_partial_quick_void_left_are_not_quick_voided_again() -> None:
    four = BEER.model_copy(update={"qty": D(4), "sent_at": SENT})
    base_doc = priced(sent_order().model_copy(update={"lines": [four]}))
    base = merge_order(None, base_doc, at_server(0, sent=None)).document
    assert base is not None
    gone = quick(20)
    left = four.model_copy(
        update={"id": UUID(int=2_000_777), "qty": D(3), "created_at": gone.at, "void": None}
    )
    partial = priced(
        base.model_copy(
            update={"lines": [four.model_copy(update={"void": gone}), left], "updated_at": gone.at}
        )
    )
    first = merge_order(base, partial, at_server(10)).document
    assert first is not None and first.flags == []
    again = priced(
        first.model_copy(
            update={"lines": with_line(first, left.id, void=quick(25)), "updated_at": at(25)}
        )
    )
    ctx = replace(
        at_server(15, void_got=SENT_GOT + timedelta(seconds=10)),
        sends_received={BEER.id: SENT_GOT, left.id: SENT_GOT + timedelta(seconds=10)},
    )
    assert SyncFlag.permission_missing in flags(again, ctx, first)


def test_the_corte_marks_a_quick_void() -> None:
    honest = merge_order(stored(), voided(stored(), quick()), at_server(10)).document
    assert honest is not None
    closed = honest.model_copy(update={"status": p.OrderStatus.closed, "closed_at": at(60)})
    (row,) = void_items([closed])
    assert row.quick and row.by == WAITER and row.authorized_by is None
    # One the server held for a manager is not listed as quick on the device's word.
    late = merge_order(stored(), voided(stored(), quick()), at_server(3600)).document
    assert late is not None and SyncFlag.permission_missing in late.flags
    held = late.model_copy(update={"status": p.OrderStatus.closed, "closed_at": at(60)})
    (row,) = void_items([held])
    assert not row.quick


def test_the_windows_are_the_contracts_vectors() -> None:
    windows = json.loads(VECTORS.read_text(encoding="utf-8"))["window"]
    assert windows["ui_ms"] == QUICK_VOID.ui.total_seconds() * 1000
    assert windows["dates_ms"] == QUICK_VOID.dates.total_seconds() * 1000
    assert windows["receipt_ms"] == QUICK_VOID.receipt.total_seconds() * 1000
