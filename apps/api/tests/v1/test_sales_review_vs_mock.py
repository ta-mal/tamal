"""#312: the real sales review routes refuse with the mock's codes and words (contract 5.9).

Each refusal is caused on the mock with its example rows, and compared with what the real route
module answers for the same database code (`sales_review._raise_for` and `_set`), so the app can
build its screens against the mock. The real answers themselves run in
tests/pos/test_sales_review_route_db.py.
"""

import datetime as dt
from collections.abc import Iterator
from typing import Any

import pytest
from fastapi.testclient import TestClient

from mermia_api.pos import sales_rules
from mermia_api.v1 import sales_review as real
from mermia_api.v1.errors import ApiError
from tamal_contracts.permissions import Role
from tamal_mock_api import demo
from tamal_mock_api import sales_review as mock_review
from tamal_mock_api.app import app as mock_app
from tamal_mock_api.kit import ApiError as MockError
from tamal_mock_api.sales_review import REVIEW, SR_SALES_UNTIL

OWNER = {"Authorization": "Bearer mock-owner"}
SUPPORT = {"Authorization": "Bearer mock-support"}
HELD, MERGED_AWAY = demo.uid("review:overpaid"), demo.uid("review:merged-away")


@pytest.fixture
def mock() -> Iterator[TestClient]:
    REVIEW.reset()
    yield TestClient(mock_app)
    REVIEW.reset()


def said(answer: Any) -> tuple[int, str, str, str]:
    e = answer.json()["error"]
    return answer.status_code, e["code"], e["message"], e["message_es"]


def ours(code: str) -> tuple[int, str, str, str]:
    try:
        real._raise_for(code)
    except real.Refused as exc:
        e: ApiError = exc.error
    except ApiError as exc:
        e = exc
    return e.status, e.body.code.value, e.body.message, e.body.message_es


def test_clear_and_acknowledge_refuse_as_the_mock_does(mock: TestClient) -> None:
    review = "/v1/sales/review"
    stale = mock.post(f"{review}/{HELD}/clear", json={"change_seq": 6}, headers=OWNER)
    assert said(stale) == ours("changed")
    not_held = mock.post(f"{review}/{MERGED_AWAY}/clear", json={"change_seq": 3}, headers=OWNER)
    assert said(not_held) == ours("not_held")
    not_info = mock.post(f"{review}/{HELD}/acknowledge", json={"change_seq": 7}, headers=OWNER)
    assert said(not_info) == ours("not_informational")
    role = mock.post(f"{review}/{HELD}/clear", json={"change_seq": 7}, headers=SUPPORT)
    assert said(role) == ours("forbidden")
    r = sales_rules.ROLE_NOT_ALLOWED
    assert said(role) == (403, r.code.value, r.message, r.message_es)


def test_a_pin_session_is_refused_as_the_mock_does() -> None:
    """The mock has no PIN token for this module's example rows, so its refusal is asked
    directly (the real one is `sales_rules.ACCOUNT_NEEDED`)."""
    with pytest.raises(MockError) as refused:
        mock_review._refuse_role(mock_review._Caller(role=Role.manager, pin=True))
    e, r = refused.value.body.error, sales_rules.ACCOUNT_NEEDED
    assert (refused.value.status, e.code, e.message, e.message_es) == (
        403, r.code, r.message, r.message_es,
    )  # fmt: skip


def test_the_start_date_refuses_as_the_mock_does(mock: TestClient) -> None:
    path = f"/v1/sales/cutovers/{demo.LOC}"
    early = mock.put(path, json={"cutover_date": SR_SALES_UNTIL.isoformat()}, headers=OWNER)
    assert said(early)[1:] == (
        "sr_sales_on_or_after",
        "SR sales are applied on or after that date",
        real.sr_sales_es(SR_SALES_UNTIL),
    )
    start = SR_SALES_UNTIL + dt.timedelta(days=1)
    assert (
        mock.put(path, json={"cutover_date": start.isoformat()}, headers=OWNER).status_code == 200
    )
    later = (demo.TODAY + dt.timedelta(days=1)).isoformat()
    held = mock.put(path, json={"cutover_date": later}, headers=OWNER)
    assert said(held)[1:] == (
        "held_sales_in_range",
        "a day that would go back to SR has a held sale",
        real.HELD_IN_RANGE_ES,
    )
