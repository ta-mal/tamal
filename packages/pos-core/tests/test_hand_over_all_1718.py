"""#1718 (proposed, recommended default "pasar-todas", waiter loop r30): a manager hands every open
order a waiter holds to another in one tap ("Pasar todas sus mesas a…").

Each order gets its own hand-over (`waiter_changed`, its own id, `assigned_to` under its clock), so
the server checks each one as #1602 does: the maker must be the giver, the receiver or a manager
(`pos.reopen`), else it is stored, marked and flags the order, never refused. A tip is whoever
held the table when it was paid. The cases are shared with the tablet
(`vectors/hand_over_all.json`, `apps/app/src/local/handOverAll.vectors.test.ts`)."""

import json
from dataclasses import replace
from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, at, edit, line, order, payment, uid

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Permission, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.event_proofs import unbacked_hand_overs
from tamal_pos_core.hand_over_all import held_orders, may_hand_over_all
from tamal_pos_core.hand_overs import waiter_at
from tamal_pos_core.waiter_sales import holder_at_close

VECTORS = json.loads(
    (Path(__file__).parent / "vectors" / "hand_over_all.json").read_text(encoding="utf-8")
)
PEOPLE: dict[str, UUID] = {name: UUID(int=n) for name, n in VECTORS["people"].items()}
ROLES = {
    "pedro": Role.waiter,
    "marisol": Role.manager,
    "ana": Role.waiter,
    "beto": Role.waiter,
    "carla": Role.waiter,
}
KNOWS = replace(
    CTX,
    staff={**STAFF, **{PEOPLE[name]: ROLE_PERMISSIONS[role] for name, role in ROLES.items()}},
    menu_item_ids=ITEMS,
)
ANA = PEOPLE["ana"]


def _held_order(n: int, holder: str, status: str, t: float) -> p.Order:
    header: dict[str, Any] = {
        "id": uid(9, n),
        "folio": f"A-{n:04d}",
        "status": p.OrderStatus(status),
        "opened_at": at(t),
        "opened_by": PEOPLE[holder],
        "assigned_to": PEOPLE[holder],
    }
    ended = {"closed": "closed_at", "cancelled": "cancelled_at"}.get(status)
    if ended is not None:
        header[ended] = at(t + 1)
    return order(**header)


@pytest.mark.parametrize("case", VECTORS["held"], ids=lambda c: c["name"])
def test_which_orders_go(case: dict[str, Any]) -> None:
    orders = [_held_order(*spec) for spec in case["orders"]]
    got = held_orders(orders, PEOPLE[case["holder"]])
    assert [o.id for o in got] == [uid(9, n) for n in case["expect"]]


@pytest.mark.parametrize("case", VECTORS["may"], ids=lambda c: c["name"])
def test_who_is_offered_it(case: dict[str, Any]) -> None:
    perms = {Permission(each) for each in case["perms"]}
    assert may_hand_over_all(perms, PEOPLE[case["me"]], PEOPLE[case["holder"]]) is case["expect"]


def test_whoever_is_offered_it_makes_hand_overs_the_server_proves() -> None:
    # the tablet offers it only to makers #1602's check accepts: never a hand-over it marks
    for case in VECTORS["may"]:
        me, holder = PEOPLE[case["me"]], PEOPLE[case["holder"]]
        perms = {Permission(each) for each in case["perms"]}
        if not may_hand_over_all(perms, me, holder):
            continue
        base = _base([])
        pushed = _push(base, [[1, 100, case["holder"], "beto", case["me"]]], 1)
        staff = {**(KNOWS.staff or {}), me: frozenset(perms)}
        assert unbacked_hand_overs(None, pushed, staff) == frozenset(), case["name"]


def _base(payments: list[list[int]]) -> p.Order:
    """Ana's table with a 100.00 dish, opened at second 0, and its payments (n, t, amount, tip)."""
    return order(
        [line(1, 10000, by=ANA)],
        opened_by=ANA,
        assigned_to=ANA,
        payments=[payment(n, amount, t=t, tip=tip) for n, t, amount, tip in payments],
    )


def _move(n: int, t: float, frm: str, to: str, by: str, device: int) -> p.OrderEvent:
    return p.OrderEvent(
        id=uid(5, n),
        kind=p.OrderEventKind.waiter_changed,
        at=at(t),
        by=PEOPLE[by],
        device_id=UUID(int=20 + device),
        data={"from": str(PEOPLE[frm]), "to": str(PEOPLE[to])},
    )


def _push(base: p.Order, moves: list[list[Any]], device: int) -> p.Order:
    """What a tablet pushes: each hand-over sets `assigned_to` to its `to`, under its clock."""
    doc = base
    for n, t, frm, to, by in moves:
        doc = edit(
            doc, t, assigned_to=PEOPLE[to], events=[*doc.events, _move(n, t, frm, to, by, device)]
        )
    return doc


@pytest.mark.parametrize("case", VECTORS["bulk"], ids=lambda c: c["name"])
def test_the_server_stores_each_hand_over_and_tips_stay_with_who_earned_them(
    case: dict[str, Any],
) -> None:
    base = _base(case["payments"])
    pushes = [_push(base, d["moves"], d["device"]) for d in case["devices"]]
    ends = []
    for arrival in permutations(pushes):
        held: p.Order | None = None
        for pushed in arrival:
            merged = merge_order(held, pushed, KNOWS)
            # never refused
            assert merged.result.outcome in (PushOutcome.applied, PushOutcome.merged)
            held = merged.document
        assert held is not None
        ends.append(held)
        marked = {e.id for e in held.events if e.unproven}
        assert marked == {uid(5, n) for n in case["unproven"]}
        assert held.assigned_to == PEOPLE[case["assigned_to"]]
        expect = case["expect"]
        for t, who in expect["waiter_at"]:
            assert waiter_at(held, at(t)) == PEOPLE[who], (t, who)
        assert holder_at_close(held) == PEOPLE[expect["holder"]]
        assert (SyncFlag.hand_over_unverified in held.flags) is expect["flagged"]
    # two devices in any order end the same
    first = ends[0]
    for other in ends[1:]:
        assert sorted(other.events, key=lambda e: str(e.id)) == sorted(
            first.events, key=lambda e: str(e.id)
        )
        assert other.assigned_to == first.assigned_to
        assert other.changed_at == first.changed_at
        assert set(other.flags) == set(first.flags)
