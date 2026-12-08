"""#312: the real sales review routes refuse with the mock's codes and words (contract 5.9).

Each refusal is caused on the mock with its example rows, and compared with what the real route
module answers for the same database code (`sales_review._raise_for` and `_set`), so the app can
build its screens against the mock. The real answers themselves run in
tests/pos/test_sales_review_route_db.py.
"""

import datetime as dt
import json
from collections.abc import Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app as real_app
from mermia_api.pos import sales_rules
from mermia_api.v1 import sales_review as real
from mermia_api.v1 import sales_review_shifts as shifts
from mermia_api.v1.errors import ApiError
from mermia_api.v1.sales_review_data import Refused, Who
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s
from tamal_contracts.permissions import Role
from tamal_mock_api import demo
from tamal_mock_api import sales_review as mock_review
from tamal_mock_api.app import app as mock_app
from tamal_mock_api.kit import ApiError as MockError
from tamal_mock_api.sales_review import REVIEW, SR_SALES_UNTIL

OWNER = {"Authorization": "Bearer mock-owner"}
SUPPORT = {"Authorization": "Bearer mock-support"}
HELD, MERGED_AWAY = demo.uid("review:overpaid"), demo.uid("review:merged-away")
SHIFT = demo.uid("review:shift")
CONTRACT = Path(__file__).parents[4] / "packages/api-contracts/openapi/tamal.v1.json"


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
    except Refused as exc:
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


def shift_ours(code: str, *, counted: bool = True) -> tuple[int, str, str, str]:
    try:
        shifts.raise_for(code, counted=counted)
    except ApiError as exc:
        return exc.status, exc.body.code.value, exc.body.message, exc.body.message_es
    raise AssertionError(f"{code} raised nothing")


def raised(e: ApiError) -> tuple[int, str, str, str]:
    return e.status, e.body.code.value, e.body.message, e.body.message_es


def test_a_shift_clear_refuses_as_the_mock_does_in_the_databases_order(mock: TestClient) -> None:
    """v0.8: the version first (a clearance moves it by one), then `not_held`, as
    `app.pos_shift_clear_conflict`; a decision that does not fit the shift is `422`."""
    clear = f"/v1/sales/review/{SHIFT}/clear"
    picked = {"opening_float": 100000, "counted_cash": 115000}

    def post(seq: int, **shift: Any) -> Any:
        return mock.post(clear, json={"change_seq": seq, "shift": shift or None}, headers=OWNER)

    assert said(post(11, **picked)) == shift_ours("changed")
    assert said(post(12)) == raised(shifts.shift_needed())
    assert said(post(12, opening_float=100000, counted_cash=None)) == shift_ours(
        "invalid", counted=False
    )
    assert said(post(12, opening_float=100000, counted_cash=99999)) == shift_ours("reason_needed")
    role = mock.post(clear, json={"change_seq": 12, "shift": picked}, headers=SUPPORT)
    assert said(role) == ours("forbidden")
    assert post(12, **picked).status_code == 200
    assert said(post(12, **picked)) == shift_ours("changed")  # the version before not_held
    assert said(post(13, **picked)) == shift_ours("not_held")
    on_order = mock.post(
        f"/v1/sales/review/{HELD}/clear", json={"change_seq": 7, "shift": picked}, headers=OWNER
    )
    assert said(on_order) == raised(shifts.not_a_shift())


def test_a_shift_row_lists_a_standing_recount_pushed_out_of_received(mock: TestClient) -> None:
    """#365 (v0.8.1): the real row's `received` is `values_of(shift)`. The mock's held shift has
    no `recount`. The same shift with a standing recount that its tablet's next close pushed out
    of `received` lists as the mock's row plus that recount; what stands while it is held (the
    kept close) does not move."""
    items = mock.get("/v1/sales/review", headers=OWNER).json()["items"]
    want = s.ShiftReviewItem.model_validate(
        next(i for i in items if i.get("shift_id") == str(SHIFT))
    )
    (opening,) = [r.opening for r in want.received if r.opening]
    closes = sorted((r.close for r in want.received if r.close), key=lambda c: c.at)
    kept, latest = closes[0], closes[-1]
    counted = latest.counted_cash - 1000
    recount = p.ShiftReceived(
        device_id=opening.device_id,
        received_at=latest.at - dt.timedelta(minutes=5),
        close=latest.model_copy(
            update={
                "at": latest.at - dt.timedelta(minutes=5),
                "by": uuid4(),
                "counted_cash": counted,
                "difference": counted - latest.expected_cash,
                "recount_reason": "Recontado",
            }
        ),
    )
    shift = p.Shift(
        id=want.shift_id, location_id=want.location_id, device_id=opening.device_id,
        business_date=want.business_date, opened_at=opening.opened_at,
        opened_by=opening.opened_by, opening_float=opening.opening_float, status=want.status,
        close=kept, updated_at=latest.at, flags=[p.SyncFlag.sync_conflict],
        received=want.received, recount=recount,
    )  # fmt: skip
    owner = Who(tenant_id=uuid4(), user_id=uuid4(), role=Role.owner, pin=False)
    got = shifts._item(shift, want.change_seq, owner, None)
    assert got.model_dump(exclude={"received"}) == want.model_dump(exclude={"received"})
    assert recount in got.received
    assert [r for r in got.received if r != recount] == want.received


def _operation(spec: dict[str, Any], path: str, method: str) -> tuple[Any, ...]:
    op = spec["paths"][path][method]
    body = op.get("requestBody", {}).get("content", {}).get("application/json", {})
    return (
        sorted((p["name"], p["in"], p.get("required", False)) for p in op.get("parameters", [])),
        body.get("schema"),
        op["responses"]["200"]["content"]["application/json"]["schema"],
        op.get("x-permission"),
        op.get("security"),
    )


@pytest.mark.parametrize(
    ("path", "method"),
    [
        ("/v1/sales/review", "get"),
        ("/v1/sales/review/{order_id}/clear", "post"),
        ("/v1/sales/review/{order_id}/acknowledge", "post"),
    ],
)
def test_the_real_api_describes_the_review_as_the_contract(path: str, method: str) -> None:
    """The list answers `Page[ReviewItem]` (orders and, since v0.8, shifts) and `clear` takes
    `SalesReviewDecision` with its `shift`, as `packages/api-contracts/openapi/tamal.v1.json`."""
    theirs = json.loads(CONTRACT.read_text())
    assert _operation(real_app.openapi(), path, method) == _operation(theirs, path, method)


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
