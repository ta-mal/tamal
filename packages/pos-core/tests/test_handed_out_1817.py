"""#1817 (approved by ERMO 2026-12-27, waiter loop r49, "para-llevar-en-mesas"): a take-out paid
before pickup stays on Mesas until "Entregar" (a `picked_up` event, set once).

The shared cases are `vectors/handed_out.json` (the tablet reads them too); here the server also
merges each device's push in every order of arrival and checks who may tap it.
"""

import itertools
import json
from dataclasses import replace
from pathlib import Path
from typing import Any
from uuid import UUID

import pytest
from pos_documents import CTX, STAFF, at, event, line, order, payment, uid

from tamal_contracts import pos as p
from tamal_contracts.permissions import ROLE_PERMISSIONS, Role
from tamal_contracts.pos import SyncFlag
from tamal_pos_core import merge_order
from tamal_pos_core.handed_out import add_on_of, awaiting_pickup, handed_out_at

SPEC: dict[str, Any] = json.loads((Path(__file__).parent / "vectors/handed_out.json").read_text())
PEOPLE: dict[str, int] = SPEC["people"]
COOK = UUID(int=PEOPLE["cook"])
STATION = "00000000-0000-0000-0000-000000000031"


def _event(n: int, spec: dict[str, Any], *, own_id: UUID, line_id: UUID) -> p.OrderEvent:
    base = event(
        n,
        spec["kind"],
        t=spec["t"],
        device=spec.get("device", 0),
        by=UUID(int=PEOPLE[spec.get("by", "beto")]),
    )
    data = json.loads(
        json.dumps(spec.get("data", {}))
        .replace('"SELF"', f'"{own_id}"')
        .replace('"LINE"', f'"{line_id}"')
    )
    return base.model_copy(update={"data": data})


def _takeout(status: str = "closed", channel: str = "takeout") -> p.Order:
    """A take-out of one dish sent to the kitchen, paid in full when `status` is closed."""
    dish = line(1, t=0).model_copy(update={"sent_at": at(1)})
    unpaid = order([dish], channel=p.OrderChannel(channel), id=uid(9, 2))
    paid = [payment(1, unpaid.totals.total, t=60, method="transfer")]
    return order(
        [dish],
        channel=p.OrderChannel(channel),
        id=uid(9, 2),
        status=p.OrderStatus(status),
        closed_at=at(60) if status == "closed" else None,
        cancelled_at=at(60) if status == "cancelled" else None,
        payments=paid if status == "closed" else [],
    )


@pytest.mark.parametrize("case", SPEC["cases"], ids=lambda c: c["name"])
def test_what_waits_on_mesas_is_the_vectors(case: dict[str, Any]) -> None:
    base = _takeout(case["order"]["status"], case["order"]["channel"])
    events = [
        _event(n, spec, own_id=base.id, line_id=base.lines[0].id)
        for n, spec in enumerate(case["order"]["events"], 1)
    ]
    doc = base.model_copy(update={"events": events})
    expect = case["expect"]
    assert awaiting_pickup(doc) is expect["awaiting"]
    got_at = handed_out_at(doc)
    assert got_at == (None if expect["handed_out_at"] is None else at(expect["handed_out_at"]))
    named = add_on_of(doc)
    assert (None if named is None else str(named)) == expect["add_on_of"]


def _base() -> p.Order:
    doc = _takeout()
    opened = event(1, "opened", t=0, by=UUID(int=PEOPLE["beto"]))
    sent = event(2, "sent", t=1, by=UUID(int=PEOPLE["beto"]))
    closed = event(3, "closed", t=60, by=UUID(int=PEOPLE["beto"]))
    return doc.model_copy(update={"events": [opened, sent, closed]})


def _known() -> Any:
    staff = {
        **STAFF,
        UUID(int=PEOPLE["beto"]): ROLE_PERMISSIONS[Role.cashier],
        UUID(int=PEOPLE["ana"]): ROLE_PERMISSIONS[Role.waiter],
        COOK: ROLE_PERMISSIONS[Role.kitchen],
    }
    return replace(CTX, staff=staff)


@pytest.mark.parametrize("case", SPEC["merge"], ids=lambda c: c["name"])
def test_two_devices_in_any_order_end_the_same(case: dict[str, Any]) -> None:
    base = merge_order(None, _base(), _known()).document
    assert base is not None and awaiting_pickup(base)
    line_id = base.lines[0].id
    pushes = []
    for device_events in case["devices"]:
        added = [
            _event(n, spec, own_id=base.id, line_id=line_id)
            for n, spec in enumerate(device_events, 1)
        ]
        pushes.append(base.model_copy(update={"events": [*base.events, *added]}))
    ends = []
    for arrival in itertools.permutations(pushes):
        stored: p.Order | None = base
        for pushed in arrival:
            result = merge_order(stored, pushed, _known())
            assert result.document is not None  # stored, never refused
            stored = result.document
        assert stored is not None
        ends.append(stored)
    assert all(end == ends[0] for end in ends)
    end = ends[0]
    expect = case["expect"]
    assert awaiting_pickup(end) is expect["awaiting"]
    got_at = handed_out_at(end)
    assert got_at == (None if expect["handed_out_at"] is None else at(expect["handed_out_at"]))
    picked = [e for e in end.events if e.kind is p.OrderEventKind.picked_up]
    assert len(picked) == expect["picked_up_events"]
    assert end.status is p.OrderStatus.closed  # the paid bill is never reopened
    assert end.payments == base.payments
    assert SyncFlag.permission_missing not in end.flags


def test_entregar_is_a_sale_act_a_cook_without_pos_sell_is_flagged_and_it_still_counts() -> None:
    base = merge_order(None, _base(), _known()).document
    assert base is not None
    by_cook = event(9, "picked_up", t=300, device=1, by=COOK)
    pushed = base.model_copy(update={"events": [*base.events, by_cook]})
    stored = merge_order(base, pushed, _known()).document
    assert stored is not None
    assert SyncFlag.permission_missing in stored.flags
    assert handed_out_at(stored) == at(300)  # stored and counted, never refused


def test_entregar_by_a_waiter_or_a_cashier_needs_no_pin() -> None:
    base = merge_order(None, _base(), _known()).document
    assert base is not None
    for n, who in enumerate(("ana", "beto"), 1):
        tap = event(10 + n, "picked_up", t=300, device=n, by=UUID(int=PEOPLE[who]))
        assert tap.authorized_by is None
        pushed = base.model_copy(update={"events": [*base.events, tap]})
        stored = merge_order(base, pushed, _known()).document
        assert stored is not None
        assert SyncFlag.permission_missing not in stored.flags, who
        assert not awaiting_pickup(stored)


def test_a_take_out_given_back_in_full_no_longer_waits_one_dish_back_still_does() -> None:
    """#1851's "Devolver toda la cuenta" on a take-out still in "Para llevar": nothing is left to
    hand over, so it leaves Mesas for "Cuentas cerradas" ("Cuenta devuelta por completo"); one
    dish given back leaves the rest of the bag waiting."""
    from test_dish_refund_1679 import _refund, _with
    from test_whole_bill_refund_1851 import CORONA, _mesa1, _whole

    doc = _mesa1().model_copy(update={"channel": p.OrderChannel.takeout, "table_id": None})
    assert awaiting_pickup(doc)
    assert awaiting_pickup(_with(doc, _refund(1, doc, [(CORONA, "1")])))
    assert not awaiting_pickup(_with(doc, *_whole(doc)))
