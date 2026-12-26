"""#533 (#481, #517): without a database, the order in which a push writes the orders of a table
merge, and the hold of the order merged into.

Order A is merged into order B. `merge_push` says B's copies of A's lines are backed by A
(`PushMerge.backed_by`). `push_apply` then writes A before B (the push names B first), in a call
of its own so that it knows whether A was stored; when it was not, B is stored with
`price_changed`, in the document and in the answer. The store is a fake: `write_all` records
what it is given and refuses the orders a test names.

#655: when the database refuses B, A's merge void is no move (B's copy was never stored), so
the writes are undone and A is merged again with B refused (`test_a_target_refused_...`).
"""

import datetime as dt
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

import psycopg
import pytest
from pos_documents import T0, at, event, line, order, uid, void
from pydantic import BaseModel

from mermia_api.pos import menu_prices, push_apply, push_store, sales_reproject
from tamal_contracts import pos as p
from tamal_contracts.sync import (
    PushEntity,
    PushOutcome,
    PushRejection,
    PushRequest,
    PushResult,
)
from tamal_pos_core import UNCHECKED, PushMerge

DEVICE = UUID(int=20)
A_ID, B_ID = uid(9, 1), uid(9, 2)
PRICE = p.SyncFlag.price_changed


def _order(order_id: UUID, n: int) -> p.Order:
    return order([line(n)], id=order_id)


class FakeStore:
    """What `push_apply` reads and writes through `push_store`, in memory."""

    def __init__(
        self,
        refuse: frozenset[UUID] = frozenset(),
        refuse_in_pass: dict[int, frozenset[UUID]] | None = None,
    ) -> None:
        self.refuse = refuse
        self.refuse_in_pass = refuse_in_pass or {}
        """Documents refused only in the pass of that number (0 is the first), as when a row an
        earlier-ordered document wrote makes the database refuse another."""
        self.pass_no = 0
        self.calls: list[list[BaseModel]] = []
        """One entry per `write_all` call: the documents of the call, in the order given."""

    def write_all(
        self, conn: object, device_id: UUID, tenant_id: UUID, items: list[push_store.ToWrite]
    ) -> list[push_store.Written]:
        self.calls.append([item.document for item in items])
        refusal = push_store.Refusal("23505", "pos_push_id_taken", "")
        return [
            push_store.Written(
                refused=refusal
                if getattr(item.document, "id", None)
                in self.refuse | self.refuse_in_pass.get(self.pass_no, frozenset())
                else None
            )
            for item in items
        ]

    def ids(self) -> list[list[UUID]]:
        return [[doc.id for doc in call if isinstance(doc, p.Order)] for call in self.calls]


class FakeConn:
    """The push's connection, as far as its savepoints go: one rolled back drops the store's
    calls made inside it, as the database drops their writes."""

    def __init__(self, store: FakeStore) -> None:
        self.store = store
        self.rollbacks = 0

    @contextmanager
    def transaction(self) -> Iterator[None]:
        mark = len(self.store.calls)
        try:
            yield
        except psycopg.Rollback:
            del self.store.calls[mark:]
            self.rollbacks += 1
            self.store.pass_no = self.rollbacks


def _run(
    monkeypatch: pytest.MonkeyPatch,
    store: FakeStore,
    backed_by: dict[UUID, frozenset[UUID]],
) -> list[PushResult]:
    """Push B then A (as the device names them) and answer as the merge does."""
    a, b = _order(A_ID, 1), _order(B_ID, 2)
    merged = PushMerge(
        results=[
            PushResult(entity=PushEntity.order, id=doc.id, outcome=PushOutcome.applied)
            for doc in (b, a)
        ],
        orders=[b, a],
        shifts=[],
        cash_movements=[],
        backed_by=backed_by,
    )
    monkeypatch.setattr(push_apply, "merge_push", lambda *args, **kwargs: merged)
    return _push(monkeypatch, store, [b, a])


def _push(
    monkeypatch: pytest.MonkeyPatch,
    store: FakeStore,
    orders: list[p.Order],
    conn: FakeConn | None = None,
) -> list[PushResult]:
    """Push `orders` with nothing stored before, through a fake store and connection."""
    request = PushRequest(
        device_id=DEVICE,
        location_id=orders[0].location_id,
        sent_at=T0 + dt.timedelta(minutes=5),
        orders=[doc.model_dump(mode="json") for doc in orders],
    )
    device = push_store.PushDevice(
        device_id=DEVICE,
        tenant_id=UUID(int=7),
        location_id=orders[0].location_id,
        timezone="America/Mexico_City",
        business_day_cutoff=dt.time(4, 0),
        verifier_key_salt=b"",
        verifier_key_version=1,
    )
    nothing: Callable[..., Any] = lambda *args, **kwargs: None  # noqa: E731
    monkeypatch.setattr(
        push_store,
        "load_documents",
        lambda *args, **kwargs: push_store.Stored({}, {}, {}, {}, frozenset()),
    )
    monkeypatch.setattr(
        push_store,
        "load_known",
        lambda *args, **kwargs: push_store.Known(frozenset(), {}, {}, []),
    )
    monkeypatch.setattr(menu_prices, "load", nothing)
    monkeypatch.setattr(push_store, "write_all", store.write_all)
    monkeypatch.setattr(push_store, "flag_folio_twins", lambda *args, **kwargs: set())
    # #1539 items 4 and 7: the folds here are new, so nothing the server held has a receipt
    monkeypatch.setattr(push_store, "load_fold_receipts", lambda *args, **kwargs: ({}, {}))
    early = push_apply._EarlyKeys(device, {}, {})
    return push_apply._merge_and_write(
        conn or FakeConn(store),  # type: ignore[arg-type]  # every other use is faked above
        device,
        request,
        T0 + dt.timedelta(minutes=5),
        lambda *args: UNCHECKED,  # type: ignore[arg-type]
        early,
    )


def test_an_order_merged_into_another_is_written_first_in_a_call_of_its_own(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeStore()
    answer = _run(monkeypatch, store, {B_ID: frozenset({A_ID})})
    assert store.ids() == [[A_ID], [B_ID]]
    stored_b = store.calls[1][0]
    assert isinstance(stored_b, p.Order) and PRICE not in stored_b.flags
    assert [r.id for r in answer] == [B_ID, A_ID]  # the answer keeps the push's order
    assert all(PRICE not in r.flags and r.code is None for r in answer), answer


def test_the_target_is_held_when_the_order_merged_into_it_is_not_stored(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeStore(refuse=frozenset({A_ID}))
    answer = _run(monkeypatch, store, {B_ID: frozenset({A_ID})})
    assert store.ids() == [[A_ID], [B_ID]]  # B is still written, after A
    stored_b = store.calls[1][0]
    assert isinstance(stored_b, p.Order) and PRICE in stored_b.flags
    held_b, refused_a = answer
    assert PRICE in held_b.flags and held_b.outcome is PushOutcome.applied, answer
    assert refused_a.outcome is PushOutcome.rejected, answer


def test_with_nothing_merged_the_orders_go_in_one_call_unheld(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    store = FakeStore()
    answer = _run(monkeypatch, store, {})
    assert store.ids() == [[B_ID, A_ID]]
    assert all(PRICE not in r.flags for r in answer), answer


MERGE_T = 3600


def _table_merge(*, prepared: bool = True, k: int = 0) -> list[p.Order]:
    """B with its copy of A's sent taco, then A merged into B at MERGE_T, its void marked
    prepared (the real merge, not a fake one). `k` makes another merge of its own, with its
    own ids, to push several together."""
    sent = {"sent_at": at(5)}
    gone = void(MERGE_T, was_prepared=prepared)
    taco = line(1 + 20 * k, t=5).model_copy(update={**sent, "void": gone})
    out = event(1 + 20 * k, "merged_out", t=MERGE_T)
    in_ = event(2 + 20 * k, "merged_in", t=MERGE_T)
    a_id, b_id = (A_ID, B_ID) if k == 0 else (uid(9, 10 + 2 * k), uid(9, 11 + 2 * k))
    a = order([taco], id=a_id, events=[out], merged_into_order_id=b_id)
    copy = line(10 + 20 * k, t=MERGE_T).model_copy(update={"sent_at": at(5)})
    return [order([copy], id=b_id, folio=f"A-{2 + k:04d}", events=[in_]), a]


def _a_as_written(store: FakeStore) -> list[bool]:
    (a,) = [doc for call in store.calls for doc in call if getattr(doc, "id", None) == A_ID]
    assert isinstance(a, p.Order)
    return [x.void.was_prepared for x in a.lines if x.void is not None]


def test_a_target_refused_when_written_moves_nothing(monkeypatch: pytest.MonkeyPatch) -> None:
    """#655: B passes every check before writing; then the database refuses it, or it grows
    past the document limit. Its copy was never stored, so the taco is on no order: A's void is
    stored as sent (waste), and B is answered `rejected`."""
    store = FakeStore()
    _push(monkeypatch, store, _table_merge())
    assert _a_as_written(store) == [False]  # stored together: the dish moved

    store = FakeStore(refuse=frozenset({B_ID}))
    b, a = _push(monkeypatch, store, _table_merge())
    assert _a_as_written(store) == [True]
    assert b.outcome is PushOutcome.rejected and a.outcome is PushOutcome.applied, (b, a)

    store = FakeStore()
    monkeypatch.setattr(push_apply, "_too_big", lambda doc: getattr(doc, "id", None) == B_ID)
    b, a = _push(monkeypatch, store, _table_merge())
    assert _a_as_written(store) == [True]
    assert b.code is PushRejection.out_of_range, b
    assert b.outcome is PushOutcome.rejected and a.outcome is PushOutcome.applied, (b, a)


def test_an_order_pushed_twice_still_gets_its_second_pass(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#670: the device sends A twice; only the second copy has the merge's void marked
    prepared. B is refused when written and the second pass must still run."""
    b, a_unprepared = _table_merge(prepared=False)
    (_, a_prepared) = _table_merge()
    store = FakeStore(refuse=frozenset({B_ID}))
    conn = FakeConn(store)
    answers = _push(monkeypatch, store, [b, a_unprepared, a_prepared], conn)
    assert conn.rollbacks == 1, conn.rollbacks
    assert {r.id: r.outcome for r in answers}[B_ID] is PushOutcome.rejected, answers
    assert PushOutcome.rejected not in {r.outcome for r in answers if r.id == A_ID}, answers


def test_a_refusal_in_an_undone_pass_is_not_logged_as_not_stored(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """#670: the second pass refuses B before writing, so the database never refused B in the
    pass that stands: only the "rejected" line says so. With no second pass the line stays."""
    store = FakeStore(refuse=frozenset({B_ID}))
    conn = FakeConn(store)
    with caplog.at_level("WARNING"):
        _push(monkeypatch, store, _table_merge(), conn)
    assert conn.rollbacks == 1
    assert "not stored" not in caplog.text, caplog.text
    assert f"order {B_ID}" in caplog.text and "rejected" in caplog.text

    caplog.clear()
    store = FakeStore(refuse=frozenset({B_ID}))
    conn = FakeConn(store)
    with caplog.at_level("WARNING"):
        _push(monkeypatch, store, _table_merge(prepared=False), conn)
    assert conn.rollbacks == 0
    assert caplog.text.count("not stored") == 1, caplog.text


def test_the_passes_are_capped_and_the_last_pass_moves_no_line(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """#670: five merges, each target refused by the database only in a pass of its own, so
    each pass shows one more. After 3 passes undone, the next pass is the last: no merge moves a
    line, and no order is refused for the cap (the fourth target is the database's refusal)."""
    docs = [doc for k in range(5) for doc in _table_merge(k=k)]
    targets = [doc.id for doc in docs[0::2]]
    docs_a = {doc.id for doc in docs[1::2]}
    store = FakeStore(refuse_in_pass={k: frozenset({targets[k]}) for k in range(5)})
    conn = FakeConn(store)
    answers = _push(monkeypatch, store, docs, conn)
    assert conn.rollbacks == 3, conn.rollbacks
    rejected = {r.id for r in answers if r.outcome is PushOutcome.rejected}
    assert rejected == set(targets[:4]), answers  # the fourth is a refusal of the last pass
    assert all(r.outcome is PushOutcome.applied for r in answers if r.id in docs_a), answers
    voids = [
        x.void.was_prepared
        for call in store.calls
        for doc in call
        if isinstance(doc, p.Order) and doc.id in docs_a
        for x in doc.lines
        if x.void is not None
    ]
    assert voids == [True] * 5, voids  # stored as sent: nothing moved


def test_the_last_pass_stands_whatever_it_shows(monkeypatch: pytest.MonkeyPatch) -> None:
    """#670: a pass that always finds one more target refused (a held void can do that) ends
    at the cap: 3 undone, and the fourth stands."""
    docs = [doc for k in range(6) for doc in _table_merge(k=k)]
    targets = [doc.id for doc in docs[0::2]]
    seen: list[UUID] = []

    def more(merged: PushMerge, refused: Any, *, before: Any, sent_prepared: Any) -> Any:
        new = next(t for t in targets if (PushEntity.order, t) not in before)
        seen.append(new)
        return {(PushEntity.order, new): (PushRejection.out_of_range, "x")}

    monkeypatch.setattr(push_apply, "_targets_refused_when_written", more)
    store = FakeStore()
    conn = FakeConn(store)
    _push(monkeypatch, store, docs, conn)
    assert conn.rollbacks == 3 and len(seen) == 4, (conn.rollbacks, seen)


def test_only_a_merge_that_moved_a_line_is_written_again(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A tablet that keeps rule 17 sends the merge's void not prepared: nothing moved, so a
    refused B costs no second pass. When one is needed, only the pass that stands logs its
    sales facts (the undone one wrote none)."""
    gaps: list[UUID] = []
    monkeypatch.setattr(sales_reproject, "log_gap", lambda id, *_: gaps.append(id))
    store = FakeStore(refuse=frozenset({B_ID}))
    conn = FakeConn(store)
    _push(monkeypatch, store, _table_merge(prepared=False), conn)
    assert conn.rollbacks == 0 and _a_as_written(store) == [False]
    assert gaps == [A_ID]

    gaps.clear()
    conn = FakeConn(FakeStore(refuse=frozenset({B_ID})))
    _push(monkeypatch, conn.store, _table_merge(), conn)
    assert conn.rollbacks == 1 and _a_as_written(conn.store) == [True]
    assert gaps == [A_ID], gaps  # once, not once per pass
