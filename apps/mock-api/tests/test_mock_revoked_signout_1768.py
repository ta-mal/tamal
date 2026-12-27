"""#1768 (follow-up of #1764 "personal-al-momento") in the mock.

- A person given up (dado de baja) while signed in on a tablet: what the tablet pushes for them
  afterwards (their PIN session, a sale they recorded) is stored and flagged, never refused, as
  the real server does (#1485): a sale that happened is never lost.
- The review nices of #1764: a person added in Personal may mark a dish agotado and shows by
  name in "Ventas de hoy", and the scopes the mock keeps are capped.
"""

import datetime as dt
import itertools
from collections.abc import Iterator
from decimal import Decimal as D
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from test_mock_kitchen_sold_out_1664 import LAST, _restore
from test_mock_personal_al_momento_1764 import LOC, MANAGER, Tablet, _add, _give_up
from test_mock_sales_today_1757 import _bill, _local, _push, _report
from test_mock_staff_today_1736 import _pin_token

from tamal_contracts import identity as i
from tamal_contracts import pos as p
from tamal_contracts.money import compute_order
from tamal_contracts.permissions import Role
from tamal_contracts.sync import PushOutcome, PushRequest, PushResponse, as_json
from tamal_mock_api import demo, roster, routes_erp
from tamal_mock_api.app import app

client = TestClient(app)


def _order(tablet: Tablet, who: UUID) -> p.Order:
    """An open table of `who` on `tablet`: one P001, not paid."""
    now = dt.datetime.now(dt.UTC)
    check_id = uuid4()
    item = demo.ITEM[demo.item_id("P001")]
    zero = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
    device = tablet.pairing.device.id
    line = p.OrderLine(
        id=uuid4(), menu_item_id=item.id, name=item.name, qty=D("1"), price=item.price,
        tax_rate=item.tax_rate, check_id=check_id, created_at=now, created_by=who,
        device_id=device, amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )  # fmt: skip
    head: dict[str, Any] = {
        "id": uuid4(), "location_id": demo.LOC, "business_date": now.date(), "folio": "R-1768",
        "channel": p.OrderChannel.dine_in, "status": p.OrderStatus.open, "opened_at": now,
        "opened_by": who, "assigned_to": who, "device_id": device, "updated_at": now,
        "checks": [p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=zero)],
        "lines": [line], "totals": zero,
    }  # fmt: skip
    return compute_order(p.Order.model_validate(head))


def _push_from(
    tablet: Tablet,
    *,
    orders: list[p.Order] | None = None,
    sessions: list[p.PinSession] | None = None,
) -> PushResponse:
    body = PushRequest(
        device_id=tablet.pairing.device.id,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json(orders or []),
        pin_sessions=as_json(sessions or []),
    )
    sent = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers=tablet.headers | {"content-type": "application/json"},
    )
    assert sent.status_code == 200, sent.text
    return PushResponse.model_validate(sent.json())


def test_what_a_tablet_pushes_for_a_person_given_up_is_stored_and_flagged_never_refused() -> None:
    tablet = Tablet(str(uuid4()))
    pepe = _add(tablet.scope, "Pepe")
    verifier = next(s.pin for s in tablet.snapshot().staff if s.id == pepe.id)
    assert verifier is not None
    # Pepe signs in (his session reaches the server) and starts a table, still offline
    signed_in = tablet.session(verifier, pepe.id, "5555")
    assert isinstance(tablet.start(signed_in), str)
    sale = _order(tablet, pepe.id)
    _give_up(tablet.scope, pepe.id)
    # the tablet comes back: his sale and a session it wrote just before it heard go up
    late = tablet.session(verifier, pepe.id, "5555")
    answer = _push_from(tablet, orders=[sale], sessions=[signed_in, late])
    by_id = {r.id: r for r in answer.results}
    assert by_id[sale.id].outcome is PushOutcome.applied
    assert p.SyncFlag.unknown_staff in by_id[sale.id].flags
    # the session written after he was given up proves nothing: kept, flagged
    assert by_id[late.id].outcome is PushOutcome.applied
    assert by_id[late.id].flags == [p.SyncFlag.identity_unverified]
    # the one that reached the server before stays as it was
    assert by_id[signed_in.id].outcome is PushOutcome.unchanged
    # and the sale is there for a manager to review, line for line
    again = _push_from(tablet, orders=[sale])
    assert again.results[0].outcome is PushOutcome.unchanged


def test_a_manager_added_in_personal_marks_a_dish_agotado() -> None:
    tablet = Tablet(str(uuid4()))
    made = client.post(
        "/v1/staff",
        json={"display_name": "Laura", "role": "manager", "location_ids": [LOC], "pin": "4826"},
        headers=MANAGER | tablet.scope,
    )
    assert made.status_code == 201, made.text
    laura = i.Staff.model_validate(made.json())
    verifier = next(s.pin for s in tablet.snapshot().staff if s.id == laura.id)
    assert verifier is not None
    session = tablet.session(verifier, laura.id, "4826")
    try:
        marked = client.put(
            f"/v1/pos/menu-items/{LAST}/availability",
            json={
                "is_available": False,
                "changed_at": dt.datetime.now(dt.UTC).isoformat(),
                "pin_session": session.model_dump(mode="json"),
            },
            headers=tablet.headers,
        )
        assert marked.status_code == 200, marked.text
        # given up, she may not any more
        _give_up(tablet.scope, laura.id)
        back = client.put(
            f"/v1/pos/menu-items/{LAST}/availability",
            json={
                "is_available": True,
                "changed_at": dt.datetime.now(dt.UTC).isoformat(),
                "pin_session": session.model_dump(mode="json"),
            },
            headers=tablet.headers,
        )
        assert back.status_code == 403, back.text
    finally:
        _restore()


@pytest.fixture
def evening(monkeypatch: pytest.MonkeyPatch) -> Iterator[dt.date]:
    """The server's clock at 11 p.m. of a day of this test's own (2026-03-12)."""
    day = dt.date(2026, 3, 12)
    monkeypatch.setattr(routes_erp, "_now", lambda: _local(day, 23, 2))
    yield day


def test_ventas_de_hoy_names_a_waiter_added_in_personal(evening: dt.date) -> None:
    scope = {"x-mock-scope": str(uuid4())}
    pepe = _add(scope, "Pepe")
    _push(_bill(pepe.id, _local(evening, 20), _local(evening, 20, 30)))
    rows = _report(_pin_token(demo.MARISOL), group_by="staff").rows
    assert [r.label for r in rows if r.key == str(pepe.id)] == ["Pepe"]


def test_the_mock_keeps_at_most_so_many_scopes_dropping_the_one_that_added_least_recently(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(roster, "MOST_SCOPES", 2)
    team = roster.Roster(itertools.count(1).__next__)
    body = i.StaffCreate(display_name="Pepe", role=Role.waiter, location_ids=[demo.LOC])
    first = team.add("one", body)
    team.add("two", body)
    team.add("one", body)  # "one" adds again: "two" is now the oldest
    team.add("three", body)
    assert sorted(s for s in team._scopes if s is not None) == ["one", "three"]
    assert first.id in {r.id for r in team.rows("one")}
    assert [r.id for r in team.rows("two")] == [r.id for r in demo.STAFF]


def test_the_shared_team_is_never_dropped_by_the_cap(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(roster, "MOST_SCOPES", 2)
    team = roster.Roster(itertools.count(1).__next__)
    body = i.StaffCreate(display_name="Pepe", role=Role.waiter, location_ids=[demo.LOC])
    by_hand = team.add(None, body)  # no header: the shared team, the oldest
    for scope in ("one", "two", "three"):
        team.add(scope, body)
    assert None in team._scopes
    assert by_hand.id in {r.id for r in team.rows(None)}
    assert sorted(s for s in team._scopes if s is not None) == ["three"]
