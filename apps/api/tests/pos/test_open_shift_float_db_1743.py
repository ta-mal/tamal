"""#1743 (follow-up of #1736 "caja-con-fondo" and #1666 "conteo-ciego"), against the database.

While a shift is open, its float (`opening_float`, and the values each tablet sent) is the part of
what its drawer should hold that nothing else gives: with it, the cash in and out rows and the cash
sales add up to the expected cash. So it reaches only someone who may reopen (`pos.reopen`), as
`GET /v1/shifts/{id}` and Caja already do. `GET /v1/shifts` and the held list
(`GET /v1/sales/review`) leave an open shift out for anyone else: support reads reports but may
not reopen; a cashier or a waiter reads neither route. A counted shift is listed as before."""

from collections.abc import Iterator
from typing import Any
from uuid import UUID, uuid4

import pytest
from pairing_rig import MANAGER, OWNER, Pairing
from push_rig import Rig, at
from review_rig import REVIEW, Review, review
from shift_rig import FLOAT, Day, a_shift, push_day, restaurant
from test_sales_review_shift_db import held_shift
from test_shift_conflict_db import opened, pushed

from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome

pytestmark = pytest.mark.db
__all__ = ["review"]


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    with restaurant(conn, db_url) as both:
        yield both


@pytest.fixture
def day(world: tuple[Rig, Pairing]) -> Day:
    return push_day(*world)


def _listed(day: Day, user: UUID, **params: Any) -> dict[UUID, dict[str, Any]]:
    answer = day.user_get(user, "/v1/shifts", limit=200, **params)
    assert answer.status_code == 200, answer.text
    assert answer.json()["next_cursor"] is None, "the test reads one page"
    return {UUID(x["id"]): x for x in answer.json()["items"]}


def test_support_lists_no_open_shift_and_its_counted_ones_as_before(day: Day) -> None:
    support = day.qr.cashier("support")
    seen = _listed(day, support)
    assert day.shift.id in seen, "a counted shift is listed as before"
    assert seen[day.shift.id]["opening_float"] == FLOAT
    assert day.polanco_shift.id not in seen, "an open shift's float is not support's"
    assert all(x["status"] == "closed" for x in seen.values())
    assert _listed(day, support, status="open") == {}


def test_a_cashier_and_a_waiter_read_no_shift_list(day: Day) -> None:
    for role in ("cashier", "waiter", "kitchen"):
        answer = day.user_get(day.qr.cashier(role), "/v1/shifts")
        assert answer.status_code == 403, (role, answer.text)
        assert "opening_float" not in answer.text


def test_someone_who_may_reopen_lists_the_open_shift_with_its_float(day: Day) -> None:
    centro = a_shift(day.centro, day.shift.location_id, day.cashier, closed=False)
    answer = day.rig.push(day.centro, shifts=[centro], sent=centro.opened_at)
    assert [r.outcome for r in answer.results] == [PushOutcome.applied], answer
    # the seed's manager runs Centro; the owner and an admin every location
    for who in (OWNER, MANAGER, day.qr.cashier("admin")):
        seen = _listed(day, who)
        assert centro.id in seen and day.shift.id in seen, who
        assert seen[centro.id]["status"] == "open" and seen[centro.id]["opening_float"] == FLOAT
        assert centro.id in _listed(day, who, status="open")
    assert _listed(day, OWNER)[day.polanco_shift.id]["opening_float"] == FLOAT


def _open_held_shift(review: Review) -> UUID:
    """A shift still open whose second tablet sent another float: held `sync_conflict`, open."""
    rig = review.rig
    own, other = rig.device(), rig.device()
    cashier = rig.person("cashier")
    for tablet in (own, other):  # each with the cashier's PIN session: no other flag
        rig.push(tablet, sessions=[rig.session(tablet, cashier, at(-40))])
    shift_id = uuid4()
    assert pushed(rig, own, opened(shift_id, own, cashier, 100000, rig)) == ("applied", [])
    outcome, flags = pushed(rig, other, opened(shift_id, other, cashier, 150000, rig))
    assert p.SyncFlag.sync_conflict in flags, (outcome, flags)
    return shift_id


def _review_shifts(review: Review, user: UUID) -> dict[UUID, dict[str, Any]]:
    answer = review.get(user, REVIEW, limit=200)
    assert answer.status_code == 200, answer.text
    assert answer.json()["next_cursor"] is None, "the test reads one page"
    return {UUID(r["shift_id"]): r for r in answer.json()["items"] if "shift_id" in r}


def test_the_held_list_shows_an_open_shift_only_to_who_may_reopen(review: Review) -> None:
    shift_id = _open_held_shift(review)
    counted, _ = held_shift(review)
    for who in (review.user("owner"), review.user("manager")):
        rows = _review_shifts(review, who)
        row = rows[shift_id]
        assert row["status"] == p.ShiftStatus.open and row["opening_float"] == 100000
        assert {x["opening"]["opening_float"] for x in row["received"]} == {100000, 150000}
        assert counted.id in rows
    support = _review_shifts(review, review.user("support"))
    assert shift_id not in support, "an open shift's floats are not support's"
    assert support[counted.id]["status"] == p.ShiftStatus.closed, (
        "a counted one is listed as before"
    )
    for role in ("cashier", "waiter"):
        answer = review.get(review.user(role), REVIEW)
        assert answer.status_code == 403, (role, answer.text)
