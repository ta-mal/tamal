"""#1806 (proposed, recommended default "propina-quien-cobra", waiter loop r45): a tip belongs to
whoever holds the table when the guest pays; a tip paid before a hand-over stays with the earlier
waiter, for one table ("Cambiar mesero") or a waiter's whole section ("Pasar todas sus mesas").

The server merges each device's push fact by fact, so the payments of Ana's and Pepe's tablets and
the manager's hand-overs end the same in any order of arrival; whose each tip is comes from
`waiter_at` (never `assigned_to`), and the sales report's row of each waiter (`day_sales`, what
each one's Mi turno says) adds them up. The cases are shared with the tablet
(`packages/api-contracts/vectors/hand_over_tips.json`,
`apps/app/src/local/handOverTips.vectors.test.ts`)."""

import json
from dataclasses import replace
from itertools import permutations
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, ITEMS, STAFF, T0, at, edit, line, order, payment, priced, uid

from tamal_contracts import pos as p
from tamal_contracts.finance import SalesGroupBy
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_contracts.sync import PushOutcome
from tamal_pos_core import merge_order
from tamal_pos_core.day_sales import day_sales
from tamal_pos_core.hand_overs import waiter_at

VECTORS = json.loads(
    (Path(__file__).parents[2] / "api-contracts" / "vectors" / "hand_over_tips.json").read_text(
        encoding="utf-8"
    )
)
CASES: list[dict[str, Any]] = VECTORS["cases"]
PEOPLE: dict[str, UUID] = {name: UUID(int=n) for name, n in VECTORS["people"].items()}
NAMES = {who: name for name, who in PEOPLE.items()}
ROLES = {
    "laura": Role.manager,
    "ana": Role.waiter,
    "beto": Role.waiter,
    "carla": Role.waiter,
    "pepe": Role.waiter,
}
KNOWS = replace(
    CTX,
    staff={**STAFF, **{PEOPLE[name]: ROLE_PERMISSIONS[role] for name, role in ROLES.items()}},
    menu_item_ids=ITEMS,
)
ANA = PEOPLE["ana"]


def _base(n: int) -> p.Order:
    """Ana's table: order n, opened by her at second 0 with a $100.00 dish, nothing paid."""
    return order(
        [line(1, 10000, by=ANA)],
        id=uid(9, n),
        folio=f"A-{n:04d}",
        opened_by=ANA,
        assigned_to=ANA,
    )


def _push(n: int, device: dict[str, Any]) -> p.Order | None:
    """What one tablet pushes of order n: its payments, then its hand-overs, each of which sets
    `assigned_to` under its clock. None: this tablet did nothing to the order."""
    pays = [each for each in device["payments"] if each[0] == n]
    moves = [each for each in device["moves"] if each[0] == n]
    if not pays and not moves:
        return None
    doc = _base(n)
    if pays:
        doc = priced(
            doc.model_copy(
                update={
                    "payments": [payment(k, amount, t=t, tip=tip) for _, k, t, amount, tip in pays]
                }
            )
        )
    for _, k, t, frm, to, by in moves:
        event = p.OrderEvent(
            id=uid(5, k),
            kind=p.OrderEventKind.waiter_changed,
            at=at(t),
            by=PEOPLE[by],
            device_id=UUID(int=20 + device["device"]),
            data={"from": str(PEOPLE[frm]), "to": str(PEOPLE[to])},
        )
        doc = edit(doc, t, assigned_to=PEOPLE[to], events=[*doc.events, event])
    return doc


def _stored(n: int, arrival: tuple[p.Order, ...]) -> p.Order:
    held: p.Order | None = None
    for pushed in arrival:
        merged = merge_order(held, pushed, KNOWS)
        # the server stores what happened: never refused
        assert merged.result.outcome in (PushOutcome.applied, PushOutcome.merged)
        held = merged.document
    assert held is not None, n
    return held


def _tips(orders: list[p.Order]) -> dict[str, int]:
    rows, _ = day_sales(
        orders,
        group_by=SalesGroupBy.staff,
        start=T0.date(),
        end=T0.date(),
        timezone="America/Mexico_City",
        names=NAMES,
    )
    # a waiter's row always carries its tips (`day_sales` by staff); none: no tip of theirs
    return {row.label: row.tips for row in rows if row.tips}


@pytest.mark.parametrize("case", CASES, ids=lambda c: c["name"])
def test_a_tip_is_whoever_held_the_table_when_paid_in_any_order_of_arrival(
    case: dict[str, Any],
) -> None:
    pushes = {
        n: [doc for d in case["devices"] if (doc := _push(n, d)) is not None]
        for n in case["orders"]
    }
    arrivals = {n: list(permutations(docs)) for n, docs in pushes.items()}
    rounds = max(len(each) for each in arrivals.values())
    marked_ids = {uid(5, k) for k in case["unproven"]}
    expect = case["expect"]
    paid_in = {k: n for each in case["devices"] for n, k, *_ in each["payments"]}
    for i in range(rounds):
        stored = {n: _stored(n, each[i % len(each)]) for n, each in arrivals.items()}
        marked = {e.id for doc in stored.values() for e in doc.events if e.unproven}
        assert marked == marked_ids
        for doc in stored.values():
            # a marked hand-over flags its order for a manager; the money adds up either way
            flagged = SyncFlag.hand_over_unverified in doc.flags
            assert flagged is any(e.unproven for e in doc.events), doc.id
            assert SyncFlag.totals_mismatch not in doc.flags, doc.id
        for k, who in expect["waiter_at"]:
            doc = stored[paid_in[k]]
            pay = next(each for each in doc.payments if each.id == uid(6, k))
            assert waiter_at(doc, pay.created_at) == PEOPLE[who], (k, who)
        assert _tips(list(stored.values())) == expect["tips"]


def test_the_cases_cover_one_table_a_bulk_and_a_payment_before_and_after() -> None:
    names = " ".join(c["name"] for c in CASES)
    assert "Cambiar mesero" in names and "Pasar todas" in names
    # some tip is paid before its table's hand-over and some after, in one case
    mixed = [
        c
        for c in CASES
        if {who for _, who in c["expect"]["waiter_at"]} >= {"ana", "pepe"} and not c["unproven"]
    ]
    assert len(mixed) >= 3
