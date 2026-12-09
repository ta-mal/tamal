"""#312: the sales review routes against the database (contract 03 section 5.9).

`GET /v1/sales/review` lists the reconcile of the caller's own locations, with each row's money,
version, action and whether the caller may take it. `POST .../clear` and `.../acknowledge` take
the version the person saw: a stale one answers `409 version_conflict` and approves nothing; a
retry with the same `Idempotency-Key` replays the first answer; each write and each refusal leaves
an audit row. Another location's order or id answers `404`, as another tenant's would. These tests
run under the shipped rules (`ownerdate`, `warn`); test_sales_review_rules_db.py switches them.
"""

import datetime as dt
from typing import Any
from uuid import uuid4

import pytest
from review_rig import CUTOVERS, DAY, IVAN, LUPITA, OWNER, REVIEW, Review, error, review
from sales_rig import found, gap, ticket

from tamal_contracts import sales_review as s
from tamal_contracts.common import Page

pytestmark = [pytest.mark.db]
__all__ = ["review"]

CHANGED = (409, "version_conflict", "Esta venta cambió desde que la viste. Revísala otra vez.")
NOT_HELD = (409, "not_held", "Esta venta ya no está en revisión. Actualiza la lista.")
NOT_INFO = (
    409,
    "not_informational",
    "Esta venta no se marca como vista: hay que revisarla. Actualiza la lista.",
)
NOT_FOUND = (404, "not_found", "No lo encontramos.")


def test_the_list_shows_a_held_sale_with_its_money_and_what_to_do(review: Review) -> None:
    order, seq = review.held()
    answer = review.get(OWNER, REVIEW)
    assert answer.status_code == 200, answer.text
    page = Page[s.SalesReviewItem].model_validate(answer.json())
    [row] = [r for r in page.items if r.order_id == order.id]
    assert (row.reason, row.held_because) == (s.ReviewReason.held, s.HoldCause.identity_unverified)
    assert (row.location_id, row.business_date, row.folio) == (review.rig.here, DAY, order.folio)
    assert (row.total, row.paid, row.counted_total) == (order.totals.total, order.totals.paid, None)
    assert (row.change_seq, row.action, row.can_act) == (seq, s.ReviewAction.clear, True)
    assert row.why_es == s.WHY_ES[s.HoldCause.identity_unverified]
    assert "Prueba" not in answer.text  # no staff name ever leaves


def test_the_list_comes_in_pages_by_business_date(review: Review) -> None:
    made = {review.held(DAY + dt.timedelta(days=n))[0].id for n in range(3)}
    seen: list[Any] = []
    cursor = None
    while True:
        extra: dict[str, str] = {"cursor": cursor} if cursor else {}
        answer = review.get(OWNER, REVIEW, limit=1, **extra)
        assert answer.status_code == 200, answer.text
        seen += answer.json()["items"]
        cursor = answer.json()["next_cursor"]
        if cursor is None:
            break
    ours = [r["order_id"] for r in seen if r["order_id"] in {str(m) for m in made}]
    assert len(ours) == 3
    keys = [(r["business_date"], r["order_id"]) for r in seen]
    assert keys == sorted(keys) and len(set(keys)) == len(keys)


def test_the_counted_ticket_is_the_one_the_reconcile_reads(review: Review) -> None:
    """#348: a row's counted ticket is found by its key (`app.pos_sales_fact_id`, as
    `app.pos_sales_gaps` reads it), not by scanning the location's tickets for `external_id`."""
    order, _ = review.permission_held()
    review.admin.execute(
        """update public.sale_ticket set external_id = 'renamed'
           where tenant_id = %s and id = app.pos_sales_fact_id(%s, 'order', %s)""",
        (review.rig.tenant, review.rig.tenant, order.id),
    )
    row = review.rows(OWNER, location_id=str(review.rig.here))[order.id]
    assert row["counted_total"] == row["total"]  # the clean ticket it keeps


def test_every_operation_covers_only_the_callers_locations(review: Review) -> None:
    order, seq = review.held()
    here, there = review.rig.here, review.rig.there
    assert order.id in review.rows(LUPITA)  # manager of here
    assert order.id not in review.rows(IVAN)  # manager of there only: left out
    assert error(review.get(IVAN, REVIEW, location_id=str(here))) == NOT_FOUND
    assert error(review.get(OWNER, REVIEW, location_id=str(uuid4()))) == NOT_FOUND
    assert error(review.clear(IVAN, order.id, seq)) == NOT_FOUND
    assert error(review.acknowledge(IVAN, order.id, seq)) == NOT_FOUND
    assert error(review.clear(OWNER, uuid4(), seq)) == NOT_FOUND
    assert error(review.get(IVAN, f"{CUTOVERS}/{here}")) == NOT_FOUND
    assert error(review.put_date(IVAN, here, DAY)) == NOT_FOUND
    listed = review.get(IVAN, CUTOVERS)
    assert [r["location_id"] for r in listed.json()["items"]] == [str(there)]
    assert gap(review.rig, order.id) == "held: identity_unverified"  # nothing moved
    assert review.audit("pos_sales.hold_refused", order.id) == []


def test_reading_needs_reports_read_and_acting_an_approver(review: Review) -> None:
    order, seq = review.held()
    cashier, support = review.user("cashier"), review.user("support")
    forbidden = (403, "forbidden", "No tienes permiso para hacer esto.")
    assert error(review.get(cashier, REVIEW)) == forbidden
    assert error(review.clear(cashier, order.id, seq)) == forbidden

    row = review.rows(support)[order.id]  # support reads, never acts
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.ROLE_NOT_ALLOWED_ES)
    # support lacks `sales.review` (#344): refused before the role rule, so no audit row
    assert error(review.clear(support, order.id, seq)) == forbidden
    assert review.audit("pos_sales.hold_refused", order.id) == []
    assert gap(review.rig, order.id) == "held: identity_unverified"


def test_a_stale_version_approves_nothing_and_a_fresh_one_clears(review: Review) -> None:
    order, seq = review.held()
    assert error(review.clear(OWNER, order.id, seq - 1)) == CHANGED
    assert error(review.clear(OWNER, order.id, seq + 1)) == CHANGED
    assert gap(review.rig, order.id) == "held: identity_unverified"
    assert ticket(review.rig, order.id) is None

    answer = review.clear(OWNER, order.id, seq)
    assert answer.status_code == 200, answer.text
    result = s.SalesReviewResult.model_validate(answer.json())
    assert (result.order_id, result.outcome, result.still_listed) == (
        order.id, s.ReviewOutcome.cleared, None,
    )  # fmt: skip
    assert found(review.rig, order.id)["total"] == order.totals.total  # counted now
    assert order.id not in review.rows(OWNER)
    [(actor, after)] = review.audit("pos_sales.hold_cleared", order.id)
    assert (actor, after["change_seq"]) == (OWNER, seq)

    # clearing again: the same version is no longer held, an old one moved on
    assert error(review.clear(OWNER, order.id, seq)) == NOT_HELD
    assert error(review.clear(LUPITA, order.id, seq - 1)) == CHANGED
    assert len(review.audit("pos_sales.hold_cleared", order.id)) == 1


def test_a_retry_with_the_same_key_replays_the_first_answer(review: Review) -> None:
    order, seq = review.held()
    first = review.clear(OWNER, order.id, seq, key="k-312-clear")
    assert first.status_code == 200, first.text
    again = review.clear(OWNER, order.id, seq, key="k-312-clear")
    assert (again.status_code, again.json()) == (200, first.json())
    assert len(review.audit("pos_sales.hold_cleared", order.id)) == 1
    other = review.clear(OWNER, order.id, seq + 1, key="k-312-clear")
    assert error(other)[:2] == (409, "idempotency_conflict")
    assert error(review.clear(OWNER, order.id, seq)) == NOT_HELD  # no key: the real answer


def test_a_merged_away_row_is_acknowledged_once_seen(review: Review) -> None:
    out, seq = review.merged_away()
    row = review.rows(LUPITA)[out.id]
    assert (row["reason"], row["action"], row["can_act"]) == ("merged_away", "acknowledge", True)
    assert row["merged_into_order_id"] == str(out.merged_into_order_id)
    assert error(review.clear(LUPITA, out.id, seq)) == NOT_HELD
    assert error(review.acknowledge(LUPITA, out.id, seq - 1)) == CHANGED

    answer = review.acknowledge(LUPITA, out.id, seq, key="k-312-ack")
    assert answer.status_code == 200, answer.text
    assert answer.json() == {
        "order_id": str(out.id),
        "outcome": "acknowledged",
        "still_listed": None,
    }
    assert review.acknowledge(LUPITA, out.id, seq, key="k-312-ack").json() == answer.json()
    assert out.id not in review.rows(LUPITA)
    assert [a for a, _ in review.audit("pos_sales.gap_acknowledged", out.id)] == [LUPITA]

    held, held_at = review.held(DAY + dt.timedelta(days=1))
    assert error(review.acknowledge(LUPITA, held.id, held_at)) == NOT_INFO


def test_support_may_not_acknowledge_a_merged_away_row(review: Review) -> None:
    """#436: without `sales.review` the real API refuses `acknowledge` before the role rule: no
    acknowledgement is logged, and the row stays listed for someone who may."""
    out, seq = review.merged_away()
    support = review.user("support")
    forbidden = (403, "forbidden", "No tienes permiso para hacer esto.")
    assert error(review.acknowledge(support, out.id, seq, key="k-436-ack")) == forbidden
    assert review.audit("pos_sales.gap_acknowledged", out.id) == []
    assert out.id in review.rows(LUPITA)


def test_support_may_not_move_a_cutover_date(review: Review) -> None:
    """#436: the real `PUT /v1/sales/cutovers/{location_id}` is refused for support, whatever the
    date, and nothing is moved or logged."""
    here = review.rig.here
    support = review.user("support")
    forbidden = (403, "forbidden", "No tienes permiso para hacer esto.")
    assert error(review.put_date(support, here, dt.date(2026, 10, 20))) == forbidden
    assert error(review.put_date(support, here, None)) == forbidden
    assert review.audits("pos_sales.cutover_set", here) == []
    assert review.audit("pos_sales.cutover_refused", here) == []
    kept = review.get(OWNER, f"{CUTOVERS}/{here}").json()
    assert kept["cutover_date"] == "2026-10-12"


def test_a_location_with_a_date_reads_it_and_an_owner_moves_it(review: Review) -> None:
    here = review.rig.here
    answer = review.get(OWNER, f"{CUTOVERS}/{here}")
    assert answer.status_code == 200, answer.text
    now = s.LocationCutover.model_validate(answer.json())
    assert (now.status, now.cutover_date, now.can_set) == (
        s.CutoverStatus.set, dt.date(2026, 10, 12), True,
    )  # fmt: skip
    assert now.sr_sales_until == dt.date(2026, 10, 11) and now.first_paired_on is not None

    for day in (dt.date(2026, 10, 14), dt.date(2026, 10, 18)):  # v0.13.1: the days with POS orders
        review.admin.execute(
            """insert into public.pos_order (tenant_id, location_id, business_date, folio, channel,
                   opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
               values (%s, %s, %s, %s, 'counter', now(), gen_random_uuid(), gen_random_uuid(),
                       gen_random_uuid(), now(), 1)""",
            (review.rig.tenant, here, day, f"R-{day.isoformat()}"),
        )
    moved = review.put_date(OWNER, here, dt.date(2026, 10, 20))
    assert moved.status_code == 200, moved.text
    assert moved.json()["cutover_date"] == "2026-10-20"
    # v0.11 (#394): the move's answer names the days its re-count (after the answer) goes over;
    # the same date again changes nothing, and that re-count is done by then.
    assert (moved.json()["recounting_from"], moved.json()["recounting_to"]) == (
        "2026-10-14", "2026-10-18",
    )  # fmt: skip
    recount = ("recounting_from", "recounting_to", "recounting_es")
    again = review.put_date(OWNER, here, dt.date(2026, 10, 20)).json()
    assert all(again[k] is None for k in recount)
    assert {k: v for k, v in again.items() if k not in recount} == {
        k: v for k, v in moved.json().items() if k not in recount
    }  # unchanged
    [(actor, before, after)] = review.audits("pos_sales.cutover_set", here)
    assert (actor, before, after) == (
        OWNER,
        {"cutover_date": "2026-10-12"},
        {"cutover_date": "2026-10-20", "tickets_removed": 0, "total_removed": 0},
    )

    too_early = review.put_date(OWNER, here, dt.date(2026, 10, 11))
    assert error(too_early) == (
        409,
        "sr_sales_on_or_after",
        "Ya hay ventas de Soft Restaurant cargadas hasta el 11/10/2026. Elige un día después.",
    )
    refused = review.audit("pos_sales.cutover_refused", here)
    assert [a["reason"] for _, a in refused] == ["sr_sales_on_or_after"]  # kept on record


def test_a_held_sale_in_the_days_going_back_to_sr_blocks_the_move(review: Review) -> None:
    order, _ = review.held()
    later = review.put_date(OWNER, review.rig.here, DAY + dt.timedelta(days=1))
    assert error(later) == (
        409,
        "held_sales_in_range",
        "Hay ventas en revisión en los días que volverían a Soft Restaurant. Revísalas primero.",
    )
    assert gap(review.rig, order.id) == "held: identity_unverified"
