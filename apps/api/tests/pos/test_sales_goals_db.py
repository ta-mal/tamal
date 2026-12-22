"""TM-1357: `/v1/finance/sales-goals` against the database."""

from typing import Any
from uuid import UUID, uuid4

import pytest
from expenses_rig import World, pins_fixture, world_fixture  # noqa: F401  (the fixtures `w`, `pins`)
from pin_session_rig import Pins
from route_rig import auth

pytestmark = pytest.mark.db

URL = "/v1/finance/sales-goals"
WEEK = [{"weekday": n, "amount": n * 100_000} for n in range(1, 8)]


def put(w: World, goals: list[dict[str, Any]], loc: UUID | None = None, who: Any = None) -> Any:
    return w.api.put(f"{URL}/{loc or w.loc}", json={"goals": goals}, headers=w.as_(who or w.mine))


def read(w: World, who: Any = None, **params: Any) -> Any:
    return w.api.get(URL, params=params, headers=w.as_(who or w.mine))


def by_location(r: Any) -> dict[str, list[dict[str, Any]]]:
    assert r.status_code == 200, r.text
    return {x["location_id"]: x["goals"] for x in r.json()["items"]}


def rows(w: World) -> int:
    got: int = w.one("select count(*) from public.sales_goal where tenant_id = %s", w.mine.tenant)
    return got


def test_a_branch_with_no_goals_is_listed_empty(w: World) -> None:
    assert by_location(read(w)) == {str(w.loc): [], str(w.loc2): []}


def test_put_replaces_the_whole_week_and_an_empty_list_clears_it(w: World) -> None:
    r = put(w, list(reversed(WEEK)))
    assert r.status_code == 200, r.text
    assert r.json() == {"location_id": str(w.loc), "goals": WEEK}  # by weekday, whatever the order
    assert by_location(read(w, location_id=str(w.loc))) == {str(w.loc): WEEK}
    # Sunday is left out (cleared), Monday changes, Saturday stays
    then = [{"weekday": 1, "amount": 1}, {"weekday": 6, "amount": 600_000}]
    assert put(w, then).json()["goals"] == then
    assert by_location(read(w)) == {str(w.loc): then, str(w.loc2): []}
    assert rows(w) == 2
    assert put(w, []).json() == {"location_id": str(w.loc), "goals": []}
    assert rows(w) == 0


def test_each_change_is_audited_once_and_the_same_week_again_is_not(w: World) -> None:
    for goals in (WEEK, WEEK, []):
        assert put(w, goals).status_code == 200
    assert w.audits(w.loc) == ["sales_goals.replaced"] * 2


@pytest.mark.parametrize(
    "goals",
    [
        [{"weekday": 1, "amount": 0}],
        [{"weekday": 1, "amount": -1}],
        [{"weekday": 1, "amount": 2**53}],
        [{"weekday": 1, "amount": 1.5}],
        [{"weekday": 0, "amount": 1}],
        [{"weekday": 8, "amount": 1}],
        [{"weekday": 2, "amount": 1}, {"weekday": 2, "amount": 2}],
    ],
)
def test_a_bad_week_is_422_and_changes_nothing(w: World, goals: list[dict[str, Any]]) -> None:
    put(w, WEEK)
    r = put(w, goals)
    assert (r.status_code, r.json()["error"]["code"]) == (422, "validation_error"), r.text
    assert by_location(read(w, location_id=str(w.loc))) == {str(w.loc): WEEK}


def test_another_tenant_and_an_unknown_branch_are_404(w: World) -> None:
    put(w, WEEK)
    for r in (
        put(w, [], who=w.other),
        read(w, who=w.other, location_id=str(w.loc)),
        put(w, WEEK, loc=uuid4()),
        read(w, location_id=str(uuid4())),
    ):
        assert (r.status_code, r.json()["error"]["code"]) == (404, "not_found"), r.text
    assert str(w.loc) not in by_location(read(w, who=w.other))
    assert rows(w) == 7


def test_a_member_limited_to_one_branch_reaches_only_its_goals(w: World) -> None:
    sub = w.member("admin", locations=[w.loc])
    put(w, WEEK, loc=w.loc2)
    assert by_location(read(w, who=sub)) == {str(w.loc): []}
    assert read(w, who=sub, location_id=str(w.loc2)).status_code == 404
    assert put(w, [], loc=w.loc2, who=sub).status_code == 404
    assert put(w, WEEK, who=sub).status_code == 200
    assert rows(w) == 14


@pytest.mark.parametrize("role", ["manager", "cashier", "waiter"])
def test_a_role_without_the_finance_permission_reads_and_writes_nothing(
    w: World, role: str
) -> None:
    sub = w.member(role)
    for r in (read(w, who=sub), put(w, WEEK, who=sub)):
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text
    assert rows(w) == 0


def test_a_pin_session_gets_403_on_both_routes(pins: Pins) -> None:
    pin = auth(pins.staff_token(pins.session()))
    one = f"{URL}/{pins.rig.here}"
    for r in (pins.api.get(URL, headers=pin), pins.api.put(one, headers=pin, json={"goals": []})):
        assert (r.status_code, r.json()["error"]["code"]) == (403, "forbidden"), r.text


def test_the_pages_of_the_list_join_up(w: World) -> None:
    first = read(w, limit=1).json()
    second = read(w, limit=1, cursor=first["next_cursor"]).json()
    got = [x["location_id"] for x in first["items"] + second["items"]]
    assert sorted(got) == sorted([str(w.loc), str(w.loc2)]) and second["next_cursor"] is None
