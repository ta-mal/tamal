"""#1444, review round 2: a carried void is exempt only when the server held the fold behind its
copy, so the push also reads the bills that the pushed orders' stored `merged_in` events name
(`StoredDocuments.fold_sources`), though the push does not name them. Without a database: the
store and the merge are faked."""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from pos_documents import T0, event, line, order, uid

from mermia_api.pos import menu_prices, push_apply, push_store
from tamal_contracts import pos as p
from tamal_contracts.sync import PushRequest
from tamal_pos_core import UNCHECKED, StoredDocuments

DEVICE = UUID(int=20)
A_ID, C_ID = uid(9, 1), uid(9, 3)


class _Merged(Exception):
    pass


def test_the_bills_a_stored_order_folded_in_reach_the_merge(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    folded = event(1, "merged_in", t=10).model_copy(update={"data": {"from_order_id": str(C_ID)}})
    held_a = order([line(1)], id=A_ID, events=[folded])
    held_c = order([line(2)], id=C_ID)
    asked: list[list[UUID]] = []

    def load(*args: Any, orders: list[UUID], **kwargs: Any) -> push_store.Stored:
        asked.append(list(orders))
        found = {doc.id: doc for doc in (held_a, held_c) if doc.id in orders}
        return push_store.Stored(found, {}, {}, {}, frozenset())

    seen: list[StoredDocuments] = []

    def merge(request: PushRequest, stored: StoredDocuments, ctx: object) -> None:
        seen.append(stored)
        raise _Merged

    monkeypatch.setattr(push_store, "load_documents", load)
    monkeypatch.setattr(
        push_store, "load_known", lambda *args, **kwargs: push_store.Known(frozenset(), {}, {}, [])
    )
    monkeypatch.setattr(menu_prices, "load", lambda *args, **kwargs: None)
    monkeypatch.setattr(push_apply, "merge_push", merge)
    pushed = held_a.model_copy(update={"lines": [*held_a.lines, line(3)]})
    request = PushRequest(
        device_id=DEVICE,
        location_id=pushed.location_id,
        sent_at=T0 + dt.timedelta(minutes=5),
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
            T0 + dt.timedelta(minutes=5),
            lambda *args: UNCHECKED,  # type: ignore[arg-type]
            push_apply._EarlyKeys(device, {}, {}),
        )
    assert asked[-1] == [C_ID]
    assert dict(seen[0].fold_sources) == {C_ID: held_c}
    assert set(seen[0].orders) == {A_ID}
    assert isinstance(seen[0].orders[A_ID], p.Order)
