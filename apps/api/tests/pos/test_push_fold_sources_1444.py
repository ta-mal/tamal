"""#1444, review rounds 2 and 3: a carried void is exempt only when the server held the fold behind
its copy, so a push also reads the bills a stored order's `merged_in` events name, though the push
does not name them (`StoredDocuments.fold_sources`). Only for a void the push brings that a join
may have carried, only the bills whose `copy_of` names that line, and at most
`MAX_FOLD_SOURCES` (past it none: the void is held, the push is never refused). Without a
database: the store and the merge are faked; the fake store answers like
`app.pos_push_documents`, which reads only the device's location (another's ids come back as
`elsewhere`)."""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from pos_documents import T0, at, event, line, order, uid, void

from mermia_api.pos import menu_prices, push_apply, push_store
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest
from tamal_pos_core import UNCHECKED, StoredDocuments
from tamal_pos_core.carried_voids import MAX_FOLD_SOURCES

DEVICE = UUID(int=20)
A_ID, S_ID, C_ID, D_ID, ELSEWHERE = uid(9, 1), uid(9, 7), uid(9, 3), uid(9, 4), uid(9, 8)
JOIN = 400
X = line(1).model_copy(update={"sent_at": at(5)})  # A's copy of C's dish, sent
RECEIPT_READS: list[list[UUID]] = []
"""#1539 items 4 and 7: the orders each read of the server's receipts named, in one `_push`."""


class _Merged(Exception):
    pass


def _fold(n: int, source: UUID, copies: list[UUID], t: float = 10) -> p.OrderEvent:
    entries = [{"copy": str(c), "dish": str(uid(2, 50)), "line": str(uid(2, 50))} for c in copies]
    data = {"from_order_id": str(source), "copy_of": entries}
    return event(n, "merged_in", t=t).model_copy(update={"data": data})


def _push(
    monkeypatch: pytest.MonkeyPatch, held_a: p.Order, pushed: p.Order, bills: list[p.Order]
) -> tuple[list[list[UUID]], StoredDocuments]:
    """`_merge_and_write` of `pushed` over `held_a`: every read the store is asked, and what
    reaches the merge (it ran: nothing refused the push before it)."""
    asked: list[list[UUID]] = []
    RECEIPT_READS.clear()
    here = {doc.id: doc for doc in [held_a, *bills]}

    def load(*args: Any, orders: list[UUID], **kwargs: Any) -> push_store.Stored:
        asked.append(list(orders))
        found = {id: here[id] for id in orders if id in here}
        return push_store.Stored(found, {}, {}, {}, frozenset({ELSEWHERE} & set(orders)))

    seen: list[StoredDocuments] = []

    def merge(request: PushRequest, stored: StoredDocuments, ctx: object) -> None:
        seen.append(stored)
        raise _Merged

    def receipts(
        conn: object, device: UUID, orders: list[UUID]
    ) -> tuple[dict[UUID, dt.datetime], dict[UUID, dt.datetime]]:
        """#1539 items 4 and 7: answers like `app.pos_push_fold_receipts`: a receipt for every
        voided line and `merged_in` event of the bills named."""
        RECEIPT_READS.append(list(orders))
        named = [here[id] for id in orders if id in here]
        voids = {x.id: T0 for doc in named for x in doc.lines if x.void is not None}
        events = {e.id: T0 for doc in named for e in doc.events if e.kind == "merged_in"}
        return voids, events

    monkeypatch.setattr(push_store, "load_fold_receipts", receipts)
    monkeypatch.setattr(push_store, "load_documents", load)
    monkeypatch.setattr(
        push_store, "load_known", lambda *args, **kwargs: push_store.Known(frozenset(), {}, {}, [])
    )
    monkeypatch.setattr(menu_prices, "load", lambda *args, **kwargs: None)
    monkeypatch.setattr(push_apply, "merge_push", merge)
    request = PushRequest(
        device_id=DEVICE,
        location_id=pushed.location_id,
        sent_at=T0 + dt.timedelta(minutes=9),
        orders=[pushed.model_dump(mode="json")],
    )
    device = push_store.PushDevice(
        device_id=DEVICE,
        tenant_id=UUID(int=7),
        location_id=pushed.location_id,
        timezone="America/Mexico_City",
        business_day_cutoff=dt.time(4, 0),
        verifier_key_salt=b"",
        verifier_key_version=1,
    )
    with pytest.raises(_Merged):
        push_apply._merge_and_write(
            object(),  # type: ignore[arg-type]  # every use is faked above
            device,
            request,
            T0 + dt.timedelta(minutes=9),
            lambda *args: UNCHECKED,  # type: ignore[arg-type]
            push_apply._EarlyKeys(device, {}, {}),
        )
    assert len(seen) == 1
    return asked, seen[0]


def _joined(held_a: p.Order, *, carried: bool = True) -> p.Order:
    """S joined into A at JOIN; A's copy X taken off there by the joiner, nobody's PIN."""
    join = event(9, "merged_in", t=JOIN).model_copy(update={"data": {"from_order_id": str(S_ID)}})
    lines = [X.model_copy(update={"void": void(JOIN)})] if carried else [X, line(2)]
    return held_a.model_copy(update={"lines": lines, "events": [*held_a.events, join]})


def test_only_the_bills_of_the_folds_behind_a_carried_void_are_read(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held_a = order([X], id=A_ID, events=[_fold(1, C_ID, [X.id]), _fold(2, D_ID, [uid(2, 60)])])
    held_c, held_d = order([line(3)], id=C_ID), order([line(4)], id=D_ID)
    asked, stored = _push(monkeypatch, held_a, _joined(held_a), [held_c, held_d])
    assert asked[1:] == [[C_ID]]
    assert dict(stored.fold_sources) == {C_ID: held_c}
    assert set(stored.orders) == {A_ID}


def test_a_push_with_no_carried_void_reads_no_fold(monkeypatch: pytest.MonkeyPatch) -> None:
    held_a = order([X], id=A_ID, events=[_fold(1, C_ID, [X.id])])
    asked, stored = _push(
        monkeypatch, held_a, _joined(held_a, carried=False), [order([line(3)], id=C_ID)]
    )
    assert asked == [[A_ID]]
    assert dict(stored.fold_sources) == {}


def test_a_stuffed_order_naming_more_folds_than_the_cap_reads_none(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folds = [_fold(n, uid(9, 100 + n), [X.id]) for n in range(MAX_FOLD_SOURCES + 1)]
    held_a = order([X], id=A_ID, events=folds)
    asked, stored = _push(monkeypatch, held_a, _joined(held_a), [])
    assert asked == [[A_ID]]
    assert dict(stored.fold_sources) == {}


def test_a_bill_of_another_location_named_in_a_fold_is_not_read_and_refuses_nothing(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    held_a = order([X], id=A_ID, events=[_fold(1, ELSEWHERE, [X.id])])
    asked, stored = _push(monkeypatch, held_a, _joined(held_a), [])
    assert asked[1:] == [[ELSEWHERE]]  # asked of this location; the store has none of it
    assert dict(stored.fold_sources) == {}
    assert ELSEWHERE not in stored.orders


def test_a_push_near_a_fold_reads_the_receipts_of_its_bills_and_the_folded_ones(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#1539 items 4 and 7: the server's receipts of the held voids and `merged_in` events, of
    the order pushed and the bill behind its fold, reach the merge."""
    held_a = order([X], id=A_ID, events=[_fold(1, C_ID, [X.id])])
    off = line(3).model_copy(update={"sent_at": at(5), "void": void(8)})
    held_c = order([off], id=C_ID)
    _, stored = _push(monkeypatch, held_a, _joined(held_a), [held_c])
    reads = list(RECEIPT_READS)
    assert reads == [sorted([A_ID, C_ID], key=str)]
    assert dict(stored.voids_received) == {off.id: T0}
    assert dict(stored.events_received) == {held_a.events[0].id: T0}


def test_a_push_with_no_fold_reads_no_receipt(monkeypatch: pytest.MonkeyPatch) -> None:
    held_a = order([X], id=A_ID)
    _, stored = _push(monkeypatch, held_a, held_a.model_copy(update={"lines": [X, line(2)]}), [])
    assert not RECEIPT_READS
    assert dict(stored.voids_received) == {}
