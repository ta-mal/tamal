"""#312 on TM-314 (#396): a move of the Tamal start date commits alone, then its days are
re-counted in short chunks.

- `PUT /v1/sales/cutovers/{id}` answers the date as it now stands (the contract's
  `LocationCutover`) and re-counts the moved days right after the answer, on a connection of its
  own (`sales_approvals.finish_cutover`), not inside the request's transaction.
- While a re-count is pending the reconcile lists the location's orders as `cut-over pending`,
  which is no reason the contract has: the held list shows each such order by the reason it
  stored (a hold stays a hold, so it can still be cleared) and leaves out the orders that only
  wait for their re-count.
"""

import datetime as dt
from uuid import UUID

import pytest
from review_rig import CUTOVERS, DAY, OWNER, Review, review
from sales_rig import SALES_TODAY, gap, on, paid_order, ticket

from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

START = dt.date(2026, 10, 12)  # the seed's start date at `here`


def _pending(review: Review, location: UUID) -> int:
    return int(
        review.one(
            "select count(*) from public.pos_sales_cutover_pending where location_id = %s",
            location,
        )
    )


def _cutover(review: Review, location: UUID) -> s.LocationCutover:
    answer = review.get(OWNER, f"{CUTOVERS}/{location}")
    assert answer.status_code == 200, answer.text
    return s.LocationCutover.model_validate(answer.json())


def _leave_pending(review: Review, first: dt.date, last: dt.date) -> None:
    """A re-count left pending (a failed chunk, a busy lock, a crash)."""
    review.admin.execute(
        """insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
           values (%s, %s, %s, %s)
           on conflict (tenant_id, location_id)
           do update set from_date = excluded.from_date, to_date = excluded.to_date""",
        (review.rig.tenant, review.rig.here, first, last),
    )


def _order_on(review: Review, location: UUID, day: dt.date) -> None:
    """A stored POS order of the location on a business day (no ticket, no gap)."""
    review.admin.execute(
        """insert into public.pos_order (tenant_id, location_id, business_date, folio, channel,
               opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
           values (%s, %s, %s, %s, 'counter', now(), gen_random_uuid(), gen_random_uuid(),
                   gen_random_uuid(), now(), 1)""",
        (review.rig.tenant, location, day, f"R-{day.isoformat()}"),
    )


def test_a_read_names_only_the_re_counted_days_that_have_pos_orders(review: Review) -> None:
    """v0.12.1 (#407): days with no POS order are not named; none at all: no re-count."""
    here = review.rig.here
    _leave_pending(review, DAY, SALES_TODAY)
    assert _cutover(review, here).recounting_from is None, "no order on any pending day"
    first, last = DAY + dt.timedelta(days=3), DAY + dt.timedelta(days=5)
    for day in (first, last, SALES_TODAY + dt.timedelta(days=1)):
        _order_on(review, here, day)
    read = _cutover(review, here)
    assert (read.recounting_from, read.recounting_to) == (first, last)
    assert read.recounting_es == s.recounting_es(first, last)
    _leave_pending(review, DAY, SALES_TODAY + dt.timedelta(days=1))
    assert _cutover(review, here).recounting_to == last, (
        "an order after business today is not named"
    )


def test_a_read_names_the_days_still_being_re_counted_up_to_today(review: Review) -> None:
    """v0.11 (#394): `GET` says which days are left, never past the location's business today
    (a re-count from a date to none runs to business tomorrow, which has no sales yet); only
    future days left: none."""
    here, there = review.rig.here, review.rig.there
    _order_on(review, here, DAY)
    _order_on(review, here, SALES_TODAY)
    _order_on(review, here, SALES_TODAY + dt.timedelta(days=1))
    _leave_pending(review, DAY, SALES_TODAY + dt.timedelta(days=1))
    read = _cutover(review, here)
    assert (read.recounting_from, read.recounting_to) == (DAY, SALES_TODAY)
    assert read.recounting_es == s.recounting_es(DAY, SALES_TODAY)
    assert _cutover(review, there).recounting_from is None, "another location is not affected"
    listed = review.get(OWNER, CUTOVERS).json()["items"]
    assert {r["location_id"]: r["recounting_from"] for r in listed}[str(here)] == DAY.isoformat()
    tomorrow = SALES_TODAY + dt.timedelta(days=1)
    _leave_pending(review, tomorrow, tomorrow)
    assert _cutover(review, here).recounting_es is None


def test_a_moved_date_answers_at_once_and_its_days_are_re_counted_after(review: Review) -> None:
    rig = review.rig
    here = rig.here
    tablet = rig.device()
    rig.prove = True
    order = paid_order(rig, tablet, rig.person("cashier"), on(DAY), 2800)
    rig.push(tablet, orders=[order])
    assert ticket(rig, order.id) is not None

    moved = review.put_date(OWNER, here, DAY + dt.timedelta(days=1))  # DAY goes back to SR
    assert moved.status_code == 200, moved.text
    read = s.LocationCutover.model_validate(moved.json())
    assert (read.status, read.cutover_date) == (s.CutoverStatus.set, DAY + dt.timedelta(days=1))
    # v0.11 (#394): the answer names the days its re-count (after the answer) goes over.
    # v0.12.1 (#407): only days with POS orders, from the seed's first order to DAY's.
    first = review.one(
        """select min(business_date) from public.pos_order
           where location_id = %s and business_date between %s and %s""",
        here,
        START,
        DAY,
    )
    assert (read.recounting_from, read.recounting_to) == (first, DAY)
    assert read.recounting_es == s.recounting_es(first, DAY)
    assert _pending(review, here) == 0, "the moved days were left for the hourly job"
    assert _cutover(review, here).recounting_from is None, "a read after the re-count names none"
    assert gap(rig, order.id) == "before cut-over"
    assert ticket(rig, order.id) is None, "SR counts DAY again: its POS ticket is gone"
    [(actor, _, after)] = review.audits("pos_sales.cutover_set", here)
    assert (actor, after["tickets_removed"]) == (OWNER, 1)

    back = review.put_date(OWNER, here, START)
    assert back.status_code == 200, back.text
    assert _pending(review, here) == 0
    assert gap(rig, order.id) is None
    assert ticket(rig, order.id) is not None, "POS counts DAY again"


def test_the_held_list_and_clear_work_while_a_re_count_is_pending(review: Review) -> None:
    rig = review.rig
    here = rig.here
    held, seq = review.held()
    tablet = rig.device()
    rig.prove = True
    plain = paid_order(rig, tablet, rig.person("cashier"), on(DAY, 13), 3100)
    rig.push(tablet, orders=[plain])
    review.admin.execute(  # a re-count left pending (a failed chunk, a busy lock, a crash)
        """insert into public.pos_sales_cutover_pending (tenant_id, location_id, from_date, to_date)
           values (%s, %s, %s, %s)""",
        (rig.tenant, here, DAY, DAY),
    )
    assert gap(rig, held.id) == gap(rig, plain.id) == "cut-over pending"

    rows = review.rows(OWNER)
    assert plain.id not in rows, "an order that only waits for its re-count asks nothing"
    row = rows[held.id]
    assert (row["reason"], row["held_because"], row["change_seq"]) == (
        "held", "identity_unverified", seq,
    )  # fmt: skip
    assert (row["action"], row["can_act"]) == ("clear", True)
    assert held.id in review.rows(OWNER, location_id=str(here))

    cleared = review.clear(OWNER, held.id, seq, key="k-312-recount")
    assert cleared.status_code == 200, cleared.text
    assert held.id not in review.rows(OWNER)
    assert _pending(review, here) == 1, "clearing a hold leaves the re-count to its own flow"
