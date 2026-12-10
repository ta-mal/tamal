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


def _items(headers: dict[str, str] = OWNER, **query: Any) -> list[s.ReviewItem]:
    answer = client.get("/v1/sales/review", params=query, headers=headers)
    assert answer.status_code == 200, answer.text
    return Page[s.ReviewItem].model_validate(answer.json()).items


def _rows(headers: dict[str, str] = OWNER, **query: Any) -> list[s.SalesReviewItem]:
    return [row for row in _items(headers, **query) if isinstance(row, s.SalesReviewItem)]


def _shifts(headers: dict[str, str] = OWNER, **query: Any) -> list[s.ShiftReviewItem]:
    return [row for row in _items(headers, **query) if isinstance(row, s.ShiftReviewItem)]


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
    assert causes == {
        s.HoldCause.sync_conflict,
        s.HoldCause.merged_into,
        s.HoldCause.identity_unverified,
        s.HoldCause.price_changed,
    }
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
    assert _error(refused, 403) == "forbidden"  # no `sales.review` (#344), before the role rule
    assert not _cutover(support).can_set
    assert _error(_set("2026-12-01", support), 403) == "forbidden"


def test_the_three_writes_need_sales_review_and_the_reads_reports_read() -> None:
    paths = client.get("/openapi.json").json()["paths"]
    need = {
        (path, method): op["x-permission"]
        for path, item in paths.items()
        if path.startswith("/v1/sales/")
        for method, op in item.items()
    }
    writes = {
        ("/v1/sales/review/{order_id}/clear", "post"),
        ("/v1/sales/review/{order_id}/acknowledge", "post"),
        ("/v1/sales/cutovers/{location_id}", "put"),
    }
    assert {k for k, v in need.items() if v == "sales.review"} == writes
    assert {v for k, v in need.items() if k not in writes} == {"reports.read"}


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


def test_a_move_answers_the_days_it_re_counts() -> None:
    """v0.11 (#394): the answer to a move names the days still being re-counted when it is
    built; the mock re-counts right after its answer, so a later read has none left."""
    first = SR_SALES_UNTIL + dt.timedelta(days=1)
    answer = s.LocationCutover.model_validate(_set(first.isoformat()).json())
    # From no date: the date on, named up to business today (later days have no sales yet).
    assert (answer.recounting_from, answer.recounting_to) == (first, demo.TODAY)
    assert answer.recounting_es == s.recounting_es(first, demo.TODAY)
    assert _cutover().recounting_from is None and _cutover().recounting_es is None
    # The same date again re-counts nothing.
    assert s.LocationCutover.model_validate(_set(first.isoformat()).json()).recounting_from is None
    # A move between two dates: from the earlier one to the day before the later one (the held
    # examples are cleared first, or their day could not go back to SR).
    for row in _rows():
        if row.action is s.ReviewAction.clear:
            path = f"/v1/sales/review/{row.order_id}/clear"
            client.post(path, json={"change_seq": row.change_seq}, headers=OWNER)
    later = first + dt.timedelta(days=1)
    moved = s.LocationCutover.model_validate(_set(later.isoformat()).json())
    assert (moved.recounting_from, moved.recounting_to) == (first, first)


# Held cash shifts (v0.8, #293) ------------------------------------------------------------------


def _clear_shift(
    row: s.ShiftReviewItem, shift: dict[str, Any] | None, seq: int | None = None
) -> Any:
    body = {"change_seq": row.change_seq if seq is None else seq, "shift": shift}
    return client.post(f"/v1/sales/review/{row.shift_id}/clear", json=body, headers=OWNER)


def test_a_held_shift_is_listed_with_every_value_the_tablets_sent() -> None:
    (row,) = _shifts(location_id=LOC)
    assert (row.kind, row.reason, row.held_because) == (
        "shift",
        s.ReviewReason.held,
        s.HoldCause.sync_conflict,
    )
    assert row.action is s.ReviewAction.clear and row.can_act and row.why_es == s.WHY_SHIFT_ES
    counts = {(r.device_id, r.close.counted_cash) for r in row.received if r.close}
    assert len(counts) == 2 and len({device for device, _ in counts}) == 2
    assert row.counted_cash in {count for _, count in counts}
    manager = {"authorization": "Bearer mock-manager"}
    assert _shifts(manager)[0].can_act  # Marisol neither opened nor closed it


def test_a_manager_may_not_clear_a_hold_that_may_be_theirs_nor_set_the_date() -> None:
    """#346: the real API's shipped rule (`ownerdate`). Marisol merged one example; another is
    held for an unproven PIN; a manager with no PIN linked to the account may clear none."""
    manager = {"authorization": "Bearer mock-manager"}
    unlinked = {"authorization": "Bearer mock-manager-unlinked"}
    refused = {r.held_because for r in _rows(manager) if r.action and not r.can_act}
    assert refused == {s.HoldCause.merged_into, s.HoldCause.identity_unverified}
    assert not any(r.can_act for r in _rows(unlinked) if r.action is s.ReviewAction.clear)
    assert [r.can_act for r in _shifts(unlinked)] == [False]
    merged = next(r for r in _rows(manager) if r.held_because is s.HoldCause.merged_into)
    path = f"/v1/sales/review/{merged.order_id}/clear"
    answer = client.post(path, json={"change_seq": merged.change_seq}, headers=manager)
    assert _error(answer, 403) == "cannot_clear_own_hold"
    assert client.post(path, json={"change_seq": merged.change_seq}, headers=OWNER).is_success
    assert not _cutover(manager).can_set
    assert _error(_set("2026-12-01", manager), 403) == "role_not_allowed"
    me = client.get("/v1/me", headers=unlinked).json()
    assert (me["role"], me["staff_id"]) == ("manager", None)
    assert client.get("/v1/me", headers=manager).json()["staff_id"] == str(demo.MARISOL)


def test_a_held_shift_is_cleared_by_picking_a_value_or_entering_one_with_a_reason() -> None:
    (row,) = _shifts()
    honest = max(r.close.counted_cash for r in row.received if r.close)
    pick = {"opening_float": row.opening_float, "counted_cash": honest}
    assert _error(_clear_shift(row, None), 422) == "validation_error"  # an order's body
    assert _error(_clear_shift(row, pick, row.change_seq + 1), 409) == "version_conflict"
    entered = {**pick, "counted_cash": honest + 1}
    assert _error(_clear_shift(row, entered), 422) == "validation_error"  # no reason
    assert _error(_clear_shift(row, {**pick, "counted_cash": None}), 422) == "validation_error"
    done = _clear_shift(row, {**entered, "reason": "Recontamos el cajón con el gerente."})
    assert done.status_code == 200, done.text
    answer = s.SalesReviewResult.model_validate(done.json())
    assert (answer.order_id, answer.outcome) == (row.shift_id, s.ReviewOutcome.cleared)
    assert _shifts() == []
    # as the database (app.pos_shift_clear_conflict): the version first, a clearance moves it
    assert _error(_clear_shift(row, pick), 409) == "version_conflict"
    assert _error(_clear_shift(row, pick, row.change_seq + 1), 409) == "not_held"


def test_keeping_the_values_that_stand_needs_no_reason() -> None:
    """v0.12 (#368), as `app.pos_shift_clear_conflict`: the float and count the row lists as
    standing are taken as sent. A regression guard only: the example shift has no earlier
    clearance, so its standing values are also ones a tablet sent (the database test
    `test_shift_clear_repick_db.py` covers a typed resolution)."""
    (row,) = _shifts()
    standing = {"opening_float": row.opening_float, "counted_cash": row.counted_cash}
    answer = _clear_shift(row, standing)
    assert answer.status_code == 200, answer.text
    assert _shifts() == []


def test_a_held_merge_names_where_its_lines_go_and_a_clearance_checks_it() -> None:
    """v0.18 (#457): the example merge went into an open order, so a clearance keeps its lines
    (`lines_go_to_order_id` null); a clearance that saw them going elsewhere is refused."""
    merged = next(r for r in _rows() if r.held_because is s.HoldCause.merged_into)
    assert merged.lines_go_to_order_id is None
    assert all(r.lines_go_to_order_id is None for r in _rows() if r is not merged)
    path = f"/v1/sales/review/{merged.order_id}/clear"
    elsewhere = {"change_seq": merged.change_seq, "lines_go_to_order_id": str(uuid4())}
    assert _error(client.post(path, json=elsewhere, headers=OWNER), 409) == "version_conflict"
    seen = {"change_seq": merged.change_seq, "lines_go_to_order_id": None}
    assert client.post(path, json=seen, headers=OWNER).is_success


def test_an_order_is_not_cleared_with_a_shift_decision() -> None:
    held = _row(s.ReviewReason.held)
    body = {"change_seq": held.change_seq, "shift": {"opening_float": 0, "counted_cash": 0}}
    answer = client.post(f"/v1/sales/review/{held.order_id}/clear", json=body, headers=OWNER)
    assert _error(answer, 422) == "validation_error"
