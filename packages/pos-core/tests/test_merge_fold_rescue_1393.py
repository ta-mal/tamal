"""#1393 (follow-up of #1268, proposed, recommended default): the push of a fold rescue.

Three bills A, B, C of one table, opened a minute apart by three tablets. B's tablet folded B into
A (JOIN_B); C's tablet knew only B, folded C into B (JOIN_C) and, once it saw B had gone into A,
moved its dishes on: the copy of its dish on B is voided and copied on A (RESCUE), with an
automatic `merged_out` event on B into A and a `merged_in` event on A from B. Each tablet had sent
a taco, and every move of a sent dish is a `pos.void` act: the server must not hold any bill for a
manager when the whole chain is automatic, however the pushes arrive, and must still hold a chain
with a missing copy.
"""

from dataclasses import replace
from typing import Any

from pos_documents import CTX, STAFF, at, event, line, order, priced, uid, void
from test_flags_price import KNOWS as KNOWS_PRICED

from tamal_contracts import pos as p
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome, PushRequest, as_json
from tamal_pos_core import StoredDocuments, merge_push

KNOWS = replace(CTX, staff=STAFF)
TABLE = uid(5, 1)
A, B, C = uid(9, 1), uid(9, 2), uid(9, 3)
JOIN_B, JOIN_C, RESCUE = 300, 310, 400


def _sent(n: int, t: float) -> p.OrderLine:
    return line(n, t=t).model_copy(update={"sent_at": at(t + 1)})


def _copy(dish: p.OrderLine, n: int, t: float) -> p.OrderLine:
    return dish.model_copy(update={"id": uid(2, n), "created_at": at(t), "void": None})


def _moved(dish: p.OrderLine, t: float) -> p.OrderLine:
    return dish.model_copy(update={"void": void(t).model_copy(update={"reason_code": "merged"})})


def _ev(kind: str, n: int, t: float, **data: Any) -> p.OrderEvent:
    automatic = kind != "cancelled"
    return event(n, kind, t=t).model_copy(
        update={"data": {**data, **({"automatic": True} if automatic else {})}}
    )


def _cancelled(n: int, t: float, into: Any) -> p.OrderEvent:
    return _ev("cancelled", n, t, reason="merged", into_order_id=str(into), cycle=0)


A1, B1, C1 = _sent(1, 1), _sent(2, 31), _sent(3, 61)
B1_ON_A, C1_ON_B, C1_ON_A = _copy(B1, 12, JOIN_B), _copy(C1, 13, JOIN_C), _copy(C1, 14, RESCUE)


def _bill(n: int, lines: list[p.OrderLine], events: list[p.OrderEvent], **header: Any) -> p.Order:
    return order(
        lines,
        id=header.pop("id"),
        folio=f"A-000{n}",
        table_id=TABLE,
        opened_at=at(30 * (n - 1)),
        events=[event(40 + n, "sent", t=30 * (n - 1) + 1), *events],
        **header,
    )


def _gone(into: Any, t: float) -> dict[str, Any]:
    return {
        "merged_into_order_id": into,
        "status": p.OrderStatus.cancelled,
        "cancelled_at": at(t + 1),
    }


# What the server holds after B's tablet pushed.
A_HELD = _bill(1, [A1, B1_ON_A], [_ev("merged_in", 1, JOIN_B, from_order_id=str(B))], id=A)
B_HELD = _bill(
    2,
    [_moved(B1, JOIN_B)],
    [_ev("merged_out", 2, JOIN_B, into_order_id=str(A)), _cancelled(3, JOIN_B, A)],
    id=B,
    **_gone(A, JOIN_B),
)

# C's tablet: its own bill folded into B, then its dish moved on from B to A.
C_DOC = _bill(
    3,
    [_moved(C1, JOIN_C)],
    [_ev("merged_out", 4, JOIN_C, into_order_id=str(B)), _cancelled(5, JOIN_C, B)],
    id=C,
    **_gone(B, JOIN_C),
)
B_RESCUED = _bill(
    2,
    [_moved(B1, JOIN_B), _moved(C1_ON_B, RESCUE)],
    [
        _ev("merged_out", 2, JOIN_B, into_order_id=str(A)),
        _cancelled(3, JOIN_B, A),
        _ev("merged_in", 6, JOIN_C, from_order_id=str(C)),
        _ev("merged_out", 7, RESCUE, into_order_id=str(A)),
    ],
    id=B,
    **_gone(A, JOIN_B),
)
A_RESCUED = _bill(
    1,
    [A1, B1_ON_A, C1_ON_A],
    [
        _ev("merged_in", 1, JOIN_B, from_order_id=str(B)),
        _ev("merged_in", 8, RESCUE, from_order_id=str(B)),
    ],
    id=A,
)


def _push(
    orders: list[p.Order], held: dict[Any, p.Order] | None = None
) -> tuple[dict[Any, list[SyncFlag]], dict[Any, p.Order]]:
    request = PushRequest(
        device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(RESCUE + 60),
        orders=as_json(orders),
    )  # fmt: skip
    done = merge_push(request, StoredDocuments(orders=dict(held or {})), KNOWS)
    assert all(r.outcome is not PushOutcome.rejected for r in done.results)
    return {r.id: r.flags for r in done.results}, (held or {}) | {o.id: o for o in done.orders}


def test_the_rescue_push_with_sent_dishes_holds_no_bill() -> None:
    """The server already holds A and B from B's tablet; C's tablet brings all three."""
    flags, _ = _push([A_RESCUED, B_RESCUED, C_DOC], {A: A_HELD, B: B_HELD})
    assert flags == {A: [], B: [], C: []}


def test_the_whole_chain_in_one_push_holds_no_bill() -> None:
    flags, _ = _push([A_RESCUED, B_RESCUED, C_DOC])
    assert flags == {A: [], B: [], C: []}


def test_the_rescue_is_accepted_when_pushed_again() -> None:
    _, held = _push([A_RESCUED, B_RESCUED, C_DOC], {A: A_HELD, B: B_HELD})
    flags, _ = _push([A_RESCUED, B_RESCUED, C_DOC], held)
    assert flags == {A: [], B: [], C: []}
    assert _push([C_DOC], held)[0] == {C: []}


def test_c_into_b_reaches_the_server_after_b_into_a_and_the_rescue_clears_it() -> None:
    """The pushes arrive one by one: C's first push (its fold into B, which the server already
    holds folded into A) is held; the rescue push then clears it."""
    b_mid = priced(
        B_RESCUED.model_copy(
            update={
                "lines": [_moved(B1, JOIN_B), C1_ON_B],
                "events": [x for x in B_RESCUED.events if x.at != at(RESCUE)],
            }
        )
    )
    flags, held = _push([C_DOC, b_mid], {A: A_HELD, B: B_HELD})
    assert SyncFlag.permission_missing in flags[C]
    flags, _ = _push([A_RESCUED, B_RESCUED, C_DOC], held)
    assert flags == {A: [], B: [], C: []}


def test_c_into_b_while_b_is_open_then_b_into_a_then_the_rescue_clears_every_bill() -> None:
    b_open = _bill(
        2,
        [B1, C1_ON_B],
        [_ev("merged_in", 6, JOIN_C, from_order_id=str(C))],
        id=B,
    )
    a_before = _bill(1, [A1], [], id=A)
    flags, held = _push(
        [C_DOC.model_copy(update={"merged_into_order_id": B}), b_open], {A: a_before}
    )
    assert flags[C] == []
    flags, held = _push([A_HELD, B_HELD], held)
    flags, _ = _push([A_RESCUED, B_RESCUED, C_DOC], held)
    assert flags == {A: [], B: [], C: []}


def test_a_chain_is_judged_against_the_bill_that_stays_not_only_its_neighbour() -> None:
    """Bills opened 0, 4.5 and 9 minutes apart: each hop is near its neighbour, the last is not
    near the one that stays."""
    far = C_DOC.model_copy(update={"opened_at": at(540)})
    mid = {"opened_at": at(270)}
    middle, held_middle = B_RESCUED.model_copy(update=mid), B_HELD.model_copy(update=mid)
    flags, _ = _push([A_RESCUED, middle, far], {A: A_HELD, B: held_middle})
    assert SyncFlag.permission_missing in flags[C]
    # the same chain with C near the bill that stays is accepted
    near = C_DOC.model_copy(update={"opened_at": at(280)})
    flags, _ = _push([A_RESCUED, middle, near], {A: A_HELD, B: held_middle})
    assert flags[C] == []


def test_a_chain_missing_its_last_copy_is_held() -> None:
    """The dish left B but no copy reached A: the dish would vanish, so a manager looks."""
    without = A_RESCUED.model_copy(update={"lines": [A1, B1_ON_A]})
    flags, _ = _push([without, B_RESCUED, C_DOC], {A: A_HELD, B: B_HELD})
    assert SyncFlag.permission_missing in flags[B]


def test_a_chain_whose_middle_bill_took_a_different_dish_is_held() -> None:
    """A different dish on A than the one that left B is no cover."""
    other = C1_ON_A.model_copy(update={"menu_item_id": uid(3, 99)})
    swapped = A_RESCUED.model_copy(update={"lines": [A1, B1_ON_A, other]})
    flags, _ = _push([swapped, B_RESCUED, C_DOC], {A: A_HELD, B: B_HELD})
    assert SyncFlag.permission_missing in flags[B] or SyncFlag.permission_missing in flags[C]


def _at_price(document: p.Order, price: int) -> p.Order:
    return document.model_copy(
        update={"lines": [x.model_copy(update={"price": price}) for x in document.lines]}
    )


def test_a_menu_price_changed_since_the_sale_is_reviewed_by_a_manager_not_held_for_pin() -> None:
    """#1393 item 2, decided: the moved dishes were rung at 110.00 and the menu now says 120.00.
    The copies are new to the server and the bills they leave are already merged (a merge is set
    once), so nothing backs them: a manager reviews them as `price_changed`, which also holds
    every other new line at that price. The moves themselves still need no PIN."""
    knows = KNOWS_PRICED
    request = PushRequest(
        device_id=CTX.device_id, location_id=CTX.location_id, sent_at=at(RESCUE + 60),
        orders=as_json([_at_price(x, 11000) for x in (A_RESCUED, B_RESCUED, C_DOC)]),
    )  # fmt: skip
    held = {A: _at_price(A_HELD, 11000), B: _at_price(B_HELD, 11000)}
    done = merge_push(request, StoredDocuments(orders=held), knows)
    flags = {r.id: r.flags for r in done.results}
    assert SyncFlag.price_changed in flags[A]
    assert all(SyncFlag.permission_missing not in f for f in flags.values())
