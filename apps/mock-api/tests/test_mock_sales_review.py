"""The mock's held sales, reconcile rows and Tamal start date (contract 5.9, #312)."""

import datetime as dt
from collections.abc import Iterator
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from tamal_contracts import sales_review as s
from tamal_contracts.common import ErrorResponse, Page
from tamal_mock_api import demo
from tamal_mock_api.app import app
from tamal_mock_api.sales_review import REVIEW, SR_SALES_UNTIL

client = TestClient(app)
LOC = str(demo.LOC)
OWNER = {"authorization": "Bearer mock-owner"}


@pytest.fixture(autouse=True)
def _fresh() -> Iterator[None]:
    REVIEW.reset()
    yield
    REVIEW.reset()


def _rows(headers: dict[str, str] = OWNER, **query: Any) -> list[s.SalesReviewItem]:
    answer = client.get("/v1/sales/review", params=query, headers=headers)
    assert answer.status_code == 200, answer.text
    return Page[s.SalesReviewItem].model_validate(answer.json()).items


def _row(reason: s.ReviewReason, **query: Any) -> s.SalesReviewItem:
    return next(row for row in _rows(**query) if row.reason is reason)


def _error(answer: Any, status: int) -> str:
    assert answer.status_code == status, answer.text
    return ErrorResponse.model_validate(answer.json()).error.code.value


def _cutover(headers: dict[str, str] = OWNER) -> s.LocationCutover:
    answer = client.get(f"/v1/sales/cutovers/{LOC}", headers=headers)
    assert answer.status_code == 200, answer.text
    return s.LocationCutover.model_validate(answer.json())


def _set(day: str | None, headers: dict[str, str] = OWNER) -> Any:
    return client.put(f"/v1/sales/cutovers/{LOC}", json={"cutover_date": day}, headers=headers)


def test_the_list_shows_why_each_sale_is_held_and_what_to_do() -> None:
    rows = _rows(location_id=LOC)
    causes = {row.held_because for row in rows if row.reason is s.ReviewReason.held}
    assert causes == {s.HoldCause.sync_conflict, s.HoldCause.merged_into}
    assert {row.reason for row in rows} >= {
        s.ReviewReason.merged_away,
        s.ReviewReason.payments_differ,
    }
    assert all(row.can_act == (row.action is not None) for row in rows)
    overpaid = next(row for row in rows if row.held_because is s.HoldCause.sync_conflict)
    assert overpaid.paid == overpaid.total + 1 and overpaid.counted_total is None


def test_before_cutover_rows_are_listed_only_when_asked() -> None:
    assert s.ReviewReason.before_cutover not in {row.reason for row in _rows()}
    asked = _rows(include_before_cutover="true")
    assert s.ReviewReason.before_cutover in {row.reason for row in asked}


def test_a_clearance_names_the_version_it_saw() -> None:
    held = _row(s.ReviewReason.held)
    path = f"/v1/sales/review/{held.order_id}/clear"
    stale = client.post(path, json={"change_seq": held.change_seq + 1}, headers=OWNER)
    assert _error(stale, 409) == "version_conflict"
    done = client.post(path, json={"change_seq": held.change_seq}, headers=OWNER)
    assert done.status_code == 200, done.text
    assert s.SalesReviewResult.model_validate(done.json()).outcome is s.ReviewOutcome.cleared
    assert held.order_id not in {row.order_id for row in _rows()}
    again = client.post(path, json={"change_seq": held.change_seq}, headers=OWNER)
    assert _error(again, 409) == "not_held"


def test_only_a_merged_away_row_is_acknowledged() -> None:
    held = _row(s.ReviewReason.held)
    wrong = client.post(
        f"/v1/sales/review/{held.order_id}/acknowledge",
        json={"change_seq": held.change_seq},
        headers=OWNER,
    )
    assert _error(wrong, 409) == "not_informational"
    away = _row(s.ReviewReason.merged_away)
    done = client.post(
        f"/v1/sales/review/{away.order_id}/acknowledge",
        json={"change_seq": away.change_seq},
        headers=OWNER,
    )
    assert s.SalesReviewResult.model_validate(done.json()).outcome is s.ReviewOutcome.acknowledged


def test_support_sees_the_list_but_may_not_act() -> None:
    support = {"authorization": "Bearer mock-support"}
    rows = _rows(headers=support)
    assert rows and not any(row.can_act for row in rows)
    assert all(row.cannot_act_es for row in rows if row.action is not None)
    held = next(row for row in rows if row.action is s.ReviewAction.clear)
    refused = client.post(
        f"/v1/sales/review/{held.order_id}/clear",
        json={"change_seq": held.change_seq},
        headers=support,
    )
    assert _error(refused, 403) == "role_not_allowed"
    assert not _cutover(support).can_set
    assert _error(_set("2026-12-01", support), 403) == "role_not_allowed"


def test_a_role_without_reports_is_refused() -> None:
    answer = client.get("/v1/sales/review", headers={"authorization": "Bearer mock-waiter"})
    assert _error(answer, 403) == "forbidden"


def test_an_unknown_order_or_location_is_404() -> None:
    answer = client.post(f"/v1/sales/review/{uuid4()}/clear", json={"change_seq": 1})
    assert _error(answer, 404) == "not_found"
    assert _error(client.get(f"/v1/sales/cutovers/{uuid4()}"), 404) == "not_found"


def test_no_date_warns_that_tamal_sales_do_not_count() -> None:
    cutover = _cutover()
    assert cutover.status is s.CutoverStatus.not_set and cutover.pos_counts_from is None
    assert cutover.warning_es == s.WARNING_NOT_SET_ES
    listed = client.get("/v1/sales/cutovers", headers=OWNER).json()["items"]
    assert [row["location_id"] for row in listed] == [LOC]


def test_setting_moving_and_removing_the_date() -> None:
    day = (SR_SALES_UNTIL + dt.timedelta(days=1)).isoformat()
    assert _error(_set(SR_SALES_UNTIL.isoformat()), 409) == "sr_sales_on_or_after"
    answer = _set(day)
    assert answer.status_code == 200, answer.text
    cutover = s.LocationCutover.model_validate(answer.json())
    assert cutover.status is s.CutoverStatus.set and cutover.warning_es is None
    assert _set(day).status_code == 200  # the same date again changes nothing
    # Removing it, or moving it past the held sales, hands their day back to SR: refused.
    assert _error(_set(None), 409) == "held_sales_in_range"
    later = (demo.TODAY + dt.timedelta(days=1)).isoformat()
    assert _error(_set(later), 409) == "held_sales_in_range"
    for row in _rows():
        if row.action is s.ReviewAction.clear:
            path = f"/v1/sales/review/{row.order_id}/clear"
            client.post(path, json={"change_seq": row.change_seq}, headers=OWNER)
    assert _set(None).status_code == 200
    assert _cutover().status is s.CutoverStatus.not_set
