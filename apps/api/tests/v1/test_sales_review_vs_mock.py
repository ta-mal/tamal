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
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient

from mermia_api.main import app as real_app
from mermia_api.pos import sales_rules
from mermia_api.pos.sales_rules import NoDate, WhoMay
from mermia_api.v1 import sales_review as real
from mermia_api.v1 import sales_review_shifts as shifts
from mermia_api.v1.errors import ApiError, forbidden
from mermia_api.v1.sales_review_data import Refused, Who
from tamal_contracts import pos as p
from tamal_contracts import sales_review as s
from tamal_contracts.permissions import Role
from tamal_mock_api import demo
from tamal_mock_api import sales_review as mock_review
from tamal_mock_api import sales_review_rules as mock_rules
from tamal_mock_api.app import app as mock_app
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
    # support lacks `sales.review` (#344): the permission answer, before the role rule's
    assert said(role) == raised(forbidden())
    r = sales_rules.ROLE_NOT_ALLOWED
    assert said(role) != (403, r.code.value, r.message, r.message_es)
    # the database's own `forbidden` (a role that got past the permission) still says so
    assert ours("forbidden") == (403, r.code.value, r.message, r.message_es)


def test_an_app_that_cannot_show_a_merge_chain_is_told_to_update() -> None:
    """#472: a clear with no `lines_go_to_order_id` (an app before v0.20) of a held merge whose
    lines would go down a chain is answered `426 upgrade_required` with the mock's words, not
    a `409` it would get again on every reload. The mock never answers it (its examples keep
    their lines), so both the real API and the contract describe the `426` on the clear."""
    assert ours("update_app") == (
        426,
        "upgrade_required",
        mock_review.UPDATE_APP,
        mock_review.UPDATE_APP_ES,
    )
    path = "/v1/sales/review/{order_id}/clear"
    real_426, contract_426 = (
        spec["paths"][path]["post"]["responses"]["426"]["description"]
        for spec in (real_app.openapi(), json.loads(CONTRACT.read_text()))
    )
    assert real_426 == contract_426
    for spec in (real_app.openapi(), json.loads(CONTRACT.read_text())):
        assert (
            "lines_go_to_order_id" in spec["paths"][path]["post"]["responses"]["426"]["description"]
        )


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
    assert said(role) == raised(forbidden())  # no `sales.review` (#344)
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
        ("/v1/sales/cutovers/{location_id}", "put"),
    ],
)
def test_the_real_api_describes_the_review_as_the_contract(path: str, method: str) -> None:
    """The list answers `Page[ReviewItem]` (orders and, since v0.8, shifts) and `clear` takes
    `SalesReviewDecision` with its `shift`, as `packages/api-contracts/openapi/tamal.v1.json`."""
    theirs = json.loads(CONTRACT.read_text())
    assert _operation(real_app.openapi(), path, method) == _operation(theirs, path, method)


def _words(r: sales_rules.Refusal | mock_rules.Refusal | None) -> tuple[str, str, str] | None:
    return None if r is None else (r.code.value, r.message, r.message_es)


_OWN = {
    None: None,
    "own": (sales_rules.OWN_HOLD, mock_rules.OWN_HOLD),
    "unverified": (sales_rules.UNVERIFIED, mock_rules.UNVERIFIED),
    "unlinked": (sales_rules.UNLINKED, mock_rules.UNLINKED),
}


@pytest.mark.parametrize("role", list(Role))
@pytest.mark.parametrize("pin", [False, True])
def test_the_mock_answers_the_shipped_rules_for_every_role(role: Role, pin: bool) -> None:
    """#346: the mock's rules are the real API's shipped answer (`ownerdate`, `warn`), with the
    same codes and words, for every role, a PIN session, each action and each reason a hold may
    be the caller's."""
    assert sales_rules.WHO_MAY is WhoMay.ownerdate and sales_rules.NO_DATE is NoDate.warn
    theirs = mock_rules.Caller(role=role, pin=pin)
    assert _words(theirs.set_refusal()) == _words(sales_rules.set_refusal(role, pin=pin))
    for action in s.ReviewAction:
        for pair in _OWN.values():
            real_own, mock_own = pair if pair else (None, None)
            assert _words(theirs.act_refusal(action, mock_own)) == _words(
                sales_rules.act_refusal(role, pin=pin, action=action, own=real_own)
            )


MANAGER = {"Authorization": "Bearer mock-manager"}  # Marisol, her PIN linked at the location
UNLINKED = {"Authorization": f"Bearer {mock_rules.UNLINKED_TOKEN}"}
MERGED_PAID, UNVERIFIED = demo.uid("review:merged-paid"), demo.uid("review:unverified")
PRICE = demo.uid("review:price")  # #310: held for a line off the menu price


def _why_not(mock: TestClient, headers: dict[str, str]) -> dict[Any, str | None]:
    items = mock.get("/v1/sales/review", headers=headers).json()["items"]
    return {UUID(i.get("order_id") or i["shift_id"]): i["cannot_act_es"] for i in items}


def test_a_manager_sees_and_gets_the_real_apis_own_hold_refusals(mock: TestClient) -> None:
    """#346: Marisol merged one example (she took part), another is held for an unproven PIN,
    and a manager with no PIN linked can't be shown not to have taken part in any hold."""
    own, unverified, unlinked = (r.message_es for r in _OWN_REFUSALS)
    assert _why_not(mock, MANAGER) == {
        HELD: None, MERGED_PAID: own, MERGED_AWAY: None, UNVERIFIED: unverified,
        demo.uid("review:payments"): None, SHIFT: None, PRICE: None,
    }  # fmt: skip
    assert _why_not(mock, UNLINKED) == {
        HELD: unlinked, MERGED_PAID: unlinked, MERGED_AWAY: None, UNVERIFIED: unverified,
        demo.uid("review:payments"): None, SHIFT: unlinked, PRICE: unlinked,
    }  # fmt: skip
    review = "/v1/sales/review"

    def clear(order: UUID, seq: int, headers: dict[str, str], **body: Any) -> Any:
        return mock.post(
            f"{review}/{order}/clear", json={"change_seq": seq, **body}, headers=headers
        )

    want = [(403, r.code.value, r.message, r.message_es) for r in _OWN_REFUSALS]
    assert said(clear(MERGED_PAID, 4, MANAGER)) == want[0]
    assert said(clear(UNVERIFIED, 5, MANAGER)) == want[1]
    assert said(clear(HELD, 7, UNLINKED)) == want[2]
    picked = {"opening_float": 100000, "counted_cash": 115000}
    assert said(clear(SHIFT, 12, UNLINKED, shift=picked)) == want[2]
    assert said(clear(MERGED_PAID, 3, MANAGER)) == ours("changed")  # checked at its version only
    assert mock.post(f"{review}/{MERGED_AWAY}/acknowledge", json={"change_seq": 3},
                     headers=UNLINKED).status_code == 200  # fmt: skip
    assert clear(HELD, 7, MANAGER).status_code == 200
    assert clear(SHIFT, 12, MANAGER, shift=picked).status_code == 200


_OWN_REFUSALS = (sales_rules.OWN_HOLD, sales_rules.UNVERIFIED, sales_rules.UNLINKED)


def test_a_manager_may_not_set_the_start_date_as_the_real_api_says(mock: TestClient) -> None:
    path = f"/v1/sales/cutovers/{demo.LOC}"
    r = sales_rules.DATE_OWNER_ONLY
    assert sales_rules.set_refusal(Role.manager, pin=False) is r
    row = mock.get(path, headers=MANAGER).json()
    assert (row["can_set"], row["cannot_set_es"]) == (False, r.message_es)
    later = (SR_SALES_UNTIL + dt.timedelta(days=1)).isoformat()
    refused = mock.put(path, json={"cutover_date": later}, headers=MANAGER)
    assert said(refused) == (403, r.code.value, r.message, r.message_es)
    support = mock.get(path, headers=SUPPORT).json()
    assert (support["can_set"], support["cannot_set_es"]) == (False, s.ROLE_NOT_ALLOWED_ES)
    assert mock.get(path, headers=OWNER).json()["can_set"] is True


def test_no_reports_read_is_refused_with_the_real_apis_words(mock: TestClient) -> None:
    waiter = {"Authorization": "Bearer mock-waiter"}
    assert said(mock.get("/v1/sales/review", headers=waiter)) == raised(forbidden())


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
