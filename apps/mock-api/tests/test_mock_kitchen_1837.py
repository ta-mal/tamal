"""#1837 (contract v0.225.0, proposed, recommended default "ultima-llamada"): the kitchen's last
call and its close on the mock, as on the real API.

- `PUT /v1/pos/kitchen` by a person who holds `pos.sold_out` (a manager's proof, or the cook's own
  PIN session); the latest clock stands in any order of arrival (the shared vectors).
- The snapshot and every pull carry the standing mark.
- After the close, by the mock's own clock (a last call closes by itself at its time), a dish for
  a kitchen station is stored and flagged `kitchen_closed_sent`; a bar's still goes; a manager's
  allowance lets the dish it names through.
- The mark is kept per `X-Mock-Scope`: browser tests share the mock.
"""

import datetime as dt
import itertools
import json
from decimal import Decimal as D
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pin
from tamal_contracts import pos as p
from tamal_contracts.identity import PairResponse
from tamal_contracts.kitchen import KitchenMarkResult, KitchenState
from tamal_contracts.money import compute_order
from tamal_contracts.sync import PosSnapshot, PullResponse, PushRequest, PushResponse, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.devices import ALWAYS_PAIRS, proof_keys

client = TestClient(app)
VECTORS: dict[str, Any] = json.loads(
    (Path(__file__).parents[3] / "packages/api-contracts/vectors/kitchen_state.json").read_text()
)
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
KITCHEN_DISH = next(m for m in demo.MENU_ITEMS if m.station_id == demo.KITCHEN)
BAR_DISH = next(m for m in demo.MENU_ITEMS if m.station_id == demo.BAR)


def _tablet(scope: str) -> tuple[PairResponse, dict[UUID, bytes], dict[str, str]]:
    headers = {"x-mock-scope": scope}
    paired = client.post(
        "/v1/devices/pair",
        json={
            "code": ALWAYS_PAIRS,
            "device_id": str(uuid4()),
            "platform": "android",
            "app_version": "0.1.0",
            "retry_secret": "r" * 42 + "w",
        },
        headers=headers,
    )
    assert paired.status_code == 201, paired.text
    pairing = PairResponse.model_validate(paired.json())
    headers = headers | {"Authorization": f"Bearer {pairing.device_token}"}
    return pairing, proof_keys(pin.unb64(pairing.verifier_key_b64), scope), headers


def _put(
    tablet: tuple[PairResponse, dict[UUID, bytes], dict[str, str]],
    state: str,
    at: dt.datetime,
    *,
    minutes: int | None = None,
    who: UUID = demo.MARISOL,
) -> Any:
    pairing, keys, headers = tablet
    signed = (15 if minutes is None else minutes) if state == "last_call" else None
    message = pin.kitchen_authorization_message(
        who, pairing.device.id, pairing.device.location_id, at, state=state, minutes=signed
    )
    body: dict[str, Any] = {
        "state": state,
        "changed_at": at.isoformat(),
        "authorized_by": str(who),
        "authorization_proof": pin.prove(keys[who], message),
    }
    if minutes is not None:
        body["minutes"] = minutes
    return client.put("/v1/pos/kitchen", json=body, headers=headers)


def _ok(answer: Any) -> KitchenMarkResult:
    assert answer.status_code == 200, answer.text
    return KitchenMarkResult.model_validate(answer.json())


def _order(dish: Any, events: list[p.OrderEvent] | None = None) -> p.Order:
    now = dt.datetime.now(dt.UTC)
    check_id, line_id = uuid4(), uuid4()
    line = p.OrderLine(
        id=line_id,
        menu_item_id=dish.id,
        name=dish.name,
        qty=D("1"),
        price=dish.price,
        tax_rate=dish.tax_rate,
        check_id=check_id,
        created_at=now - dt.timedelta(minutes=20),
        created_by=demo.ANA,
        device_id=demo.DEVICE_2,
        station_id=dish.station_id,
        # The tablet says it went 20 minutes ago, before any close: the server never reads it.
        sent_at=now - dt.timedelta(minutes=20),
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    return compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=demo.TODAY,
            folio="C-1837",
            channel=p.OrderChannel.counter,
            status=p.OrderStatus.open,
            opened_at=now - dt.timedelta(minutes=21),
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE_2,
            updated_at=now,
            checks=[p.Check(id=check_id, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            events=events or [],
            totals=ZERO,
        )
    )


def _push(order: p.Order, scope: str) -> list[p.SyncFlag]:
    body = PushRequest(
        device_id=demo.DEVICE_2,
        location_id=demo.LOC,
        sent_at=dt.datetime.now(dt.UTC),
        orders=as_json([order]),
    )
    answer = client.post(
        "/v1/pos/sync/push",
        content=body.model_dump_json(),
        headers={"content-type": "application/json", "x-mock-scope": scope},
    )
    assert answer.status_code == 200, answer.text
    return PushResponse.model_validate(answer.json()).results[0].flags


def test_the_last_call_stands_and_every_device_reads_it() -> None:
    scope = str(uuid4())
    tablet = _tablet(scope)
    now = dt.datetime.now(dt.UTC)
    got = _ok(_put(tablet, "last_call", now))
    assert (got.state, got.minutes, got.applied) == (KitchenState.last_call, 15, True)
    assert got.closes_at == now + dt.timedelta(minutes=15) and got.by == demo.MARISOL
    snap = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)}, headers=tablet[2])
    kitchen = PosSnapshot.model_validate(snap.json()).kitchen
    assert kitchen is not None and kitchen.state is KitchenState.last_call
    pulled = client.get(
        "/v1/pos/sync/pull",
        params={
            "location_id": str(demo.LOC),
            "cursor": PosSnapshot.model_validate(snap.json()).cursor,
        },
        headers=tablet[2],
    )
    seen = PullResponse.model_validate(pulled.json()).changes.kitchen
    assert seen is not None and seen.closes_at == got.closes_at


@pytest.mark.parametrize("case", VECTORS["orders"], ids=lambda c: c["name"])
def test_marks_end_the_same_in_every_order_of_arrival(case: dict[str, Any]) -> None:
    """The vectors' marks, all by the manager (the mock credits the person who signs), each
    shifted to now so they are not ahead of the mock's clock."""
    marks = case["marks"]
    latest = max(dt.datetime.fromisoformat(m["at"]) for m in marks)
    shift = dt.datetime.now(dt.UTC) - latest
    if any(m["by"] is not None for m in marks):
        pytest.skip("the mock credits the signer, so cases that differ by person are pos-core's")
    for arrival in itertools.permutations(marks):
        tablet = _tablet(str(uuid4()))
        for m in arrival:
            at = dt.datetime.fromisoformat(m["at"]) + shift
            _ok(_put(tablet, m["state"], at, minutes=m["minutes"]))
        last = _ok(_put(tablet, "open", dt.datetime(2000, 1, 1, tzinfo=dt.UTC)))
        want = case["ends"]
        assert last.applied is False
        assert last.state.value == want["state"] and last.minutes == want["minutes"]
        assert last.changed_at == dt.datetime.fromisoformat(want["at"]) + shift


def test_a_waiter_may_not_close_the_kitchen() -> None:
    answer = _put(_tablet(str(uuid4())), "closed", dt.datetime.now(dt.UTC), who=demo.ANA)
    assert answer.status_code == 403


def test_a_clock_ahead_is_refused() -> None:
    ahead = dt.datetime.now(dt.UTC) + dt.timedelta(minutes=6)
    assert _put(_tablet(str(uuid4())), "closed", ahead).status_code == 422


def test_a_proof_of_another_change_is_refused() -> None:
    pairing, keys, headers = _tablet(str(uuid4()))
    now = dt.datetime.now(dt.UTC)
    message = pin.kitchen_authorization_message(
        demo.MARISOL, pairing.device.id, pairing.device.location_id, now, state="open", minutes=None
    )
    body = {
        "state": "closed",
        "changed_at": now.isoformat(),
        "authorized_by": str(demo.MARISOL),
        "authorization_proof": pin.prove(keys[demo.MARISOL], message),
    }
    assert client.put("/v1/pos/kitchen", json=body, headers=headers).status_code == 403


def test_after_the_close_a_kitchen_dish_is_flagged_and_a_bar_dish_still_goes() -> None:
    scope = str(uuid4())
    tablet = _tablet(scope)
    assert _push(_order(KITCHEN_DISH), scope) == []
    _ok(_put(tablet, "closed", dt.datetime.now(dt.UTC)))
    assert _push(_order(KITCHEN_DISH), scope) == [p.SyncFlag.kitchen_closed_sent]
    assert _push(_order(BAR_DISH), scope) == []
    _ok(_put(tablet, "open", dt.datetime.now(dt.UTC)))
    assert _push(_order(KITCHEN_DISH), scope) == []


def test_a_last_call_closes_the_kitchen_by_itself_at_its_time() -> None:
    """The last call was called 16 minutes ago for 15: the mock's own clock reads it closed."""
    scope = str(uuid4())
    tablet = _tablet(scope)
    _ok(_put(tablet, "last_call", dt.datetime.now(dt.UTC) - dt.timedelta(minutes=16)))
    assert _push(_order(KITCHEN_DISH), scope) == [p.SyncFlag.kitchen_closed_sent]
    _ok(_put(tablet, "last_call", dt.datetime.now(dt.UTC), minutes=15))
    assert _push(_order(KITCHEN_DISH), scope) == []


def test_a_managers_allowance_lets_the_dish_through() -> None:
    scope = str(uuid4())
    _ok(_put(_tablet(scope), "closed", dt.datetime.now(dt.UTC)))
    order = _order(KITCHEN_DISH)
    allowed = p.OrderEvent(
        id=uuid4(),
        kind=p.OrderEventKind.kitchen_closed_allowed,
        at=dt.datetime.now(dt.UTC),
        by=demo.ANA,
        authorized_by=demo.MARISOL,
        device_id=demo.DEVICE_2,
        data={"line_ids": [str(order.lines[0].id)], "cycle": 0},
    )
    assert _push(order.model_copy(update={"events": [allowed]}), scope) == []


def test_a_closed_kitchen_in_one_scope_leaves_the_others_open() -> None:
    _ok(_put(_tablet(str(uuid4())), "closed", dt.datetime.now(dt.UTC)))
    other = str(uuid4())
    assert _push(_order(KITCHEN_DISH), other) == []
    snap = client.get("/v1/pos/snapshot", params={"location_id": str(demo.LOC)})
    kitchen = PosSnapshot.model_validate(snap.json()).kitchen
    assert kitchen is not None and kitchen.state is KitchenState.open
