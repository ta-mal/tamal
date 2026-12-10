"""#416 (contract v0.26) in the mock: `GET /v1/shifts/{id}/stray-payments` pages every stray
payment of a shift, biggest first, so the first page of 50 is the report's `stray_payments` and a
real one the report left out is on a later page. Owners, admins and managers only."""

import datetime as dt
from collections.abc import Iterator
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import pos as p
from tamal_contracts.common import Page
from tamal_contracts.pos import SHIFT_REPORT_LIST_MAX as MAX
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.state import STATE

client = TestClient(app)
PATH = f"/v1/shifts/{demo.SHIFT}/stray-payments"
NOWHERE = uuid4()
"""A shift id no shift of the mock has."""


def _as(role: str) -> dict[str, str]:
    return {"authorization": f"Bearer mock-{role}"}


def _stray(amount: int, seconds: int) -> p.Order:
    """A copy of a paid demo order whose one payment of `amount` names no shift of the mock."""
    base = next(o for _, o in STATE.orders.values() if o.payments and o.location_id == demo.LOC)
    shift = STATE.shifts[demo.SHIFT][1]
    pay = base.payments[0].model_copy(
        update={
            "id": uuid4(), "shift_id": NOWHERE, "amount": amount, "tip": 0, "reversal": None,
            "created_at": dt.datetime(2026, 11, 28, 15, tzinfo=dt.UTC)
            + dt.timedelta(seconds=seconds),
        }
    )  # fmt: skip
    return base.model_copy(
        update={"id": uuid4(), "business_date": shift.business_date, "payments": [pay]}
    )


@pytest.fixture
def flood(monkeypatch: pytest.MonkeyPatch) -> Iterator[tuple[list[p.Order], p.Order]]:
    """50 fake strays of 9,999.00 and one real one of 450.00, in the mock's state for one test."""
    fakes = [_stray(999900, 10 + i) for i in range(MAX)]
    real = _stray(45000, 5)
    for order in [real, *fakes]:
        monkeypatch.setitem(STATE.orders, order.id, (0, order))
    yield fakes, real


def _page(cursor: str | None = None, limit: int = 50, role: str = "owner") -> Page[p.StrayPayment]:
    params: dict[str, str | int] = {"limit": limit} | ({} if cursor is None else {"cursor": cursor})
    answer = client.get(PATH, params=params, headers=_as(role))
    assert answer.status_code == 200, answer.text
    return Page[p.StrayPayment].model_validate(answer.json())


def test_the_real_stray_the_report_left_out_is_on_page_two(
    flood: tuple[list[p.Order], p.Order],
) -> None:
    _, real = flood
    report = STATE.shift_report(demo.SHIFT)
    assert report.stray_payments_omitted >= 1
    assert real.id not in {s.order_id for s in report.stray_payments}
    first = _page()
    assert {s.payment_id for s in first.items} == {s.payment_id for s in report.stray_payments}
    assert first.next_cursor is not None
    second = _page(first.next_cursor)
    assert real.id in {s.order_id for s in second.items}
    assert second.items[-1].amount == 45000 and second.next_cursor is None


def test_small_pages_list_every_stray_once(flood: tuple[list[p.Order], p.Order]) -> None:
    fakes, real = flood
    seen: list[UUID] = []
    cursor: str | None = None
    for _ in range(100):
        page = _page(cursor, limit=7, role="manager")
        seen += [s.order_id for s in page.items]
        cursor = page.next_cursor
        if cursor is None:
            break
    expected = {o.id for o in [real, *fakes]}
    assert len(seen) == len(set(seen)) and expected <= set(seen)


@pytest.mark.parametrize("role", ["support", "cashier", "waiter", "kitchen"])
def test_only_an_owner_admin_or_manager_may_list_them(role: str) -> None:
    answer = client.get(PATH, headers=_as(role))
    assert answer.status_code == 403, answer.text
    assert answer.json()["error"]["code"] == "forbidden"
    assert client.get(PATH, headers=_as("admin")).status_code == 200


def test_a_cursor_the_mock_did_not_write_and_an_unknown_shift() -> None:
    bad = client.get(PATH, params={"cursor": "bm9wZQ"}, headers=_as("owner"))
    assert (bad.status_code, bad.json()["error"]["code"]) == (422, "validation_error")
    assert bad.json()["error"]["details"][0]["field"] == "cursor"
    unknown = f"/v1/shifts/{uuid4()}/stray-payments"
    # the cursor is read before the shift, as the real API reads it
    assert client.get(unknown, params={"cursor": "bm9wZQ"}).status_code == 422
    gone = client.get(unknown, headers=_as("owner"))
    assert (gone.status_code, gone.json()["error"]["code"]) == (404, "not_found")
    for limit in ("0", "201"):
        assert client.get(PATH, params={"limit": limit}).status_code == 422
