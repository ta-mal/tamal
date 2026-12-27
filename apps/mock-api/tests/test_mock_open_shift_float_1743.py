"""#1743 in the mock: `GET /v1/shifts` lists a shift still open, with its float, only to someone
who may reopen (`pos.reopen`), as `GET /v1/shifts/{id}` answers its report (#1666) and the real
API's `orders_shifts` lists it. Support reads reports but may not reopen; a cashier reads neither.
A counted shift is listed to any reader."""

from fastapi.testclient import TestClient

from tamal_mock_api import demo
from tamal_mock_api.app import app

client = TestClient(app)


def _as(role: str) -> dict[str, str]:
    return {"authorization": f"Bearer mock-{role}"}


def _ids(role: str, **params: str) -> set[str]:
    answer = client.get("/v1/shifts", headers=_as(role), params={"limit": "200", **params})
    assert answer.status_code == 200, answer.text
    return {x["id"] for x in answer.json()["items"]}


def test_support_lists_no_open_shift() -> None:
    assert str(demo.SHIFT) not in _ids("support")
    assert _ids("support", status="open") == set()


def test_who_may_reopen_lists_the_open_shift() -> None:
    for role in ("owner", "admin", "manager"):
        assert str(demo.SHIFT) in _ids(role), role
        assert str(demo.SHIFT) in _ids(role, status="open"), role


def test_a_cashier_reads_no_shift_list() -> None:
    answer = client.get("/v1/shifts", headers=_as("cashier"))
    assert answer.status_code == 403, answer.text
