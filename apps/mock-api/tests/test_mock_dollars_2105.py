"""TM-2105 (proposed, recommended default, waiter loop r116) in the mock: US dollar payments.

A manager sets today's dollar rate from Caja (`PUT /v1/locations/{id}/dollar-rate`) in a PIN
session (the server enforces it: a cashier or a waiter gets `403`); the rate reaches every tablet
as a `settings` change (`PosSettings.dollar_rate`). A dollar payment pushed with a rate that did
not stand is stored as it came and flagged `dollar_rate_mismatch`; the corte counts its dollars
apart (`ShiftReport.expected_usd`)."""

import datetime as dt
from decimal import Decimal as D
from uuid import uuid4

from fastapi.testclient import TestClient
from test_mock_staff_today_1736 import _bearer, _pin_token

from tamal_contracts import pos as p
from tamal_contracts.money import compute_order, usd_value
from tamal_contracts.sync import PosSnapshot, PullResponse, PushRequest, as_json
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import PosState
from tamal_pos_core import UNCHECKED, business_date

client = TestClient(app)
LOC = str(demo.LOC)
PATH = f"/v1/locations/{LOC}/dollar-rate"
ZERO = p.Totals(gross=0, subtotal=0, discount=0, tax=0, total=0, tip=0, paid=0, due=0)
JSON = {"content-type": "application/json"}


def _snapshot_rate() -> p.DollarRate | None:
    answer = client.get("/v1/pos/snapshot", params={"location_id": LOC})
    assert answer.status_code == 200, answer.text
    return PosSnapshot.model_validate(answer.json()).settings.dollar_rate


def test_a_manager_in_a_pin_session_sets_todays_rate_and_every_tablet_hears_of_it() -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    cursor = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": "0"}).json()
    ).cursor
    before = dt.datetime.now(dt.UTC)
    answer = client.put(PATH, json={"rate": "17.25"}, headers=manager)
    assert answer.status_code == 200, answer.text
    entry = p.DollarRate.model_validate(answer.json())
    assert entry.rate == D("17.25") and answer.json()["rate"] == "17.25"
    assert entry.location_id == demo.LOC and entry.set_by == demo.MARISOL
    assert before <= entry.set_at <= dt.datetime.now(dt.UTC)
    zone, cutoff = demo.LOCATION.timezone, demo.LOCATION.business_day_cutoff
    assert entry.business_date == business_date(entry.set_at, zone, cutoff)
    assert _snapshot_rate() == entry
    pulled = PullResponse.model_validate(
        client.get("/v1/pos/sync/pull", params={"location_id": LOC, "cursor": cursor}).json()
    )
    assert pulled.changes.settings is not None
    assert pulled.changes.settings.dollar_rate == entry


def test_a_null_rate_turns_dollars_off_for_the_rest_of_the_day() -> None:
    manager = _bearer(_pin_token(demo.MARISOL))
    assert client.put(PATH, json={"rate": "17.5"}, headers=manager).status_code == 200
    off = client.put(PATH, json={"rate": None}, headers=manager)
    assert off.status_code == 200, off.text
    assert off.json()["rate"] is None
    standing = _snapshot_rate()
    assert standing is not None and standing.rate is None


def test_a_manager_account_may_set_it_too() -> None:
    answer = client.put(PATH, json={"rate": "17.3"}, headers=_bearer("mock-manager"))
    assert answer.status_code == 200, answer.text


def test_a_cashier_or_a_waiter_in_a_pin_session_is_refused() -> None:
    for who in (demo.BETO, demo.ANA):
        answer = client.put(PATH, json={"rate": "99"}, headers=_bearer(_pin_token(who)))
        assert answer.status_code == 403, (who, answer.text)
    for role in ("cashier", "waiter", "kitchen", "support"):
        answer = client.put(PATH, json={"rate": "99"}, headers=_bearer(f"mock-{role}"))
        assert answer.status_code == 403, role
    standing = _snapshot_rate()
    assert standing is None or standing.rate != D("99")


def test_a_refused_caller_learns_nothing_and_another_location_is_404() -> None:
    other = f"/v1/locations/{uuid4()}/dollar-rate"
    assert (
        client.put(other, json={"rate": "17"}, headers=_bearer("mock-cashier")).status_code == 403
    )
    assert (
        client.put(other, json={"rate": "17"}, headers=_bearer("mock-manager")).status_code == 404
    )


def test_a_bad_rate_is_422() -> None:
    for rate in ("0", "10000", "17.12345", 17.25):
        answer = client.put(PATH, json={"rate": rate}, headers=_bearer("mock-manager"))
        assert answer.status_code == 422, rate


def test_with_no_rate_set_today_the_settings_carry_none() -> None:
    assert PosState().pos_settings().dollar_rate is None


def test_the_operation_is_documented_like_staff_today() -> None:
    op = app.openapi()["paths"]["/v1/locations/{id}/dollar-rate"]["put"]
    assert op["x-permission"] == "pos.reopen"
    assert op["tags"] == ["Staff and devices"]
    assert op["security"] == [{"userAuth": []}]


# A push, on a mock of its own (the shared one keeps the demo's corte) ------------------------


def _paid_in_dollars(day: dt.date, rate: str, now: dt.datetime) -> tuple[p.Order, p.Payment]:
    check = uuid4()
    dish = demo.MENU_ITEMS[0]
    line = p.OrderLine(
        id=uuid4(),
        menu_item_id=dish.id,
        name=dish.name,
        qty=D(1),
        price=dish.price,
        tax_rate=dish.tax_rate,
        check_id=check,
        created_at=now - dt.timedelta(minutes=2),
        created_by=demo.ANA,
        device_id=demo.DEVICE,
        sent_at=now - dt.timedelta(minutes=2),
        amounts=p.LineAmounts(gross=0, discount=0, net=0, tax=0),
    )
    worth = usd_value(2000, D(rate))
    assert worth > dish.price
    paid = p.Payment(
        id=uuid4(),
        check_id=check,
        shift_id=demo.OPEN_SHIFT.id,
        method=p.PaymentMethod.cash,
        amount=dish.price,
        tendered=worth,
        change=worth - dish.price,
        usd=p.UsdTender(amount=2000, rate=D(rate)),
        created_at=now,
        created_by=demo.BETO,
        device_id=demo.DEVICE,
    )
    document = compute_order(
        p.Order(
            id=uuid4(),
            location_id=demo.LOC,
            business_date=day,
            folio=f"USD-{rate}",
            channel=p.OrderChannel.dine_in,
            status=p.OrderStatus.closed,
            opened_at=now - dt.timedelta(minutes=3),
            closed_at=now,
            opened_by=demo.ANA,
            assigned_to=demo.ANA,
            device_id=demo.DEVICE,
            updated_at=now,
            checks=[p.Check(id=check, seq=1, status=p.CheckStatus.open, totals=ZERO)],
            lines=[line],
            payments=[paid],
            totals=ZERO,
        )
    )
    return document, paid


def _push(state: PosState, document: p.Order, now: dt.datetime) -> list[p.SyncFlag]:
    request = PushRequest(
        device_id=demo.DEVICE, location_id=demo.LOC, sent_at=now, orders=as_json([document])
    )
    [result] = state.push(request, received_at=now, device_id=demo.DEVICE, proof_keys=UNCHECKED)
    return list(result.flags)


def test_a_dollar_payment_at_an_old_rate_is_stored_as_it_came_and_flagged() -> None:
    state = PosState()
    now = dt.datetime.now(dt.UTC)
    old = state.set_dollar_rate(D("16.5"), by=demo.MARISOL, now=now - dt.timedelta(hours=1))
    day = old.business_date
    # the old entry was set on today's business day, an hour ago (a cutoff in between: move it)
    state.dollar_rates[-1] = old.model_copy(update={"business_date": day})
    # set 10 minutes before the payment: past the clock skew tolerance, only it stands
    new = state.set_dollar_rate(D("18"), by=demo.MARISOL, now=now - dt.timedelta(minutes=10))
    state.dollar_rates[-1] = new.model_copy(update={"business_date": day})
    document, paid = _paid_in_dollars(day, "16.5", now)
    assert p.SyncFlag.dollar_rate_mismatch in _push(state, document, now)
    kept = state.orders[document.id][1].payments[0]
    assert kept.usd == paid.usd and kept.tendered == paid.tendered  # as it came
    assert p.SyncFlag.dollar_rate_mismatch in state.orders[document.id][1].flags
    # the right rate is not flagged
    right, _ = _paid_in_dollars(day, "18", now)
    assert p.SyncFlag.dollar_rate_mismatch not in _push(state, right, now)


def test_the_corte_counts_the_dollars_apart() -> None:
    state = PosState()
    now = dt.datetime.now(dt.UTC)
    entry = state.set_dollar_rate(D("17.25"), by=demo.MARISOL, now=now)
    before = state.shift_report(demo.SHIFT)
    assert before.expected_usd == 0
    document, paid = _paid_in_dollars(entry.business_date, "17.25", now)
    assert p.SyncFlag.dollar_rate_mismatch not in _push(state, document, now)
    report = state.shift_report(demo.SHIFT)
    assert report.expected_usd == 2000
    assert paid.change is not None
    assert report.expected_cash == before.expected_cash - paid.change
    assert (report.counted_usd, report.usd_difference) == (None, None)  # still open


def test_a_set_marks_the_settings_changed() -> None:
    state = PosState()
    seq = state.settings[0]
    state.set_dollar_rate(D("17"), by=demo.MARISOL, now=dt.datetime.now(dt.UTC))
    assert state.settings[0] > seq
    assert state.pos_settings().dollar_rate is not None
