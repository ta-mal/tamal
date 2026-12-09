"""#312 round 2: under `ownerdate`, a manager clears a hold only when it is known not to be theirs.

1. "Took part" is every person the order names, the same list the flags that hold it read
   (`tamal_pos_core.flags.order_staff`): discounts on the order or a line included.
2. Nothing links a manager's account to their POS staff row yet (#157), so the rule fails safe:
   a manager with no linked staff row at the order's location clears nothing, and a hold an
   unproven PIN caused (`identity_unverified`) is for an owner or admin only.
3. The hold and "took part" are read under the location's sync lock, as the clear itself is.
Under `managersall` none of this applies.
"""

import datetime as dt

import psycopg
import pytest
from review_rig import DAY, LUPITA, OWNER, Review, error, review
from sales_rig import gap

from mermia_api.pos import sales_rules
from mermia_api.pos.sales_rules import WhoMay
from tamal_contracts import sales_review as s

pytestmark = [pytest.mark.db]
__all__ = ["review"]

OWN = "cannot_clear_own_hold"


@pytest.mark.parametrize("on_line", [False, True], ids=["order_discount", "line_discount"])
def test_a_discount_is_taking_part_in_the_order(review: Review, on_line: bool) -> None:
    """The manager's only trace on the order is the discount they gave; a waiter's reopen
    without the permission holds it."""
    mine = review.linked_staff(LUPITA)
    order, seq = review.permission_held(discount_by=mine, on_line=on_line)
    assert gap(review.rig, order.id) == "held: permission_missing"
    row = review.rows(LUPITA)[order.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, s.CANNOT_CLEAR_OWN_ES)
    assert error(review.clear(LUPITA, order.id, seq)) == (403, OWN, s.CANNOT_CLEAR_OWN_ES)
    assert review.audit("pos_sales.hold_refused", order.id) == [(LUPITA, {"reason": "own_hold"})]
    assert review.clear(OWNER, order.id, seq).status_code == 200


def test_a_linked_manager_clears_another_persons_hold(review: Review) -> None:
    review.linked_staff(LUPITA)
    order, seq = review.permission_held()
    row = review.rows(LUPITA)[order.id]
    assert (row["can_act"], row["cannot_act_es"]) == (True, None)
    assert row["counted_total"] == row["total"]  # the clean ticket it keeps
    assert review.clear(LUPITA, order.id, seq).status_code == 200


@pytest.mark.parametrize("linked_there", [False, True], ids=["not_linked", "linked_elsewhere"])
def test_a_manager_with_no_linked_staff_row_here_clears_nothing(
    review: Review, linked_there: bool
) -> None:
    if linked_there:
        review.linked_staff(LUPITA, review.rig.there)
    order, seq = review.permission_held()
    unlinked = sales_rules.UNLINKED
    row = review.rows(LUPITA)[order.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, unlinked.message_es)
    assert error(review.clear(LUPITA, order.id, seq)) == (403, OWN, unlinked.message_es)
    assert review.audit("pos_sales.hold_refused", order.id) == [(LUPITA, {"reason": "unlinked"})]
    assert gap(review.rig, order.id) == "held: permission_missing"
    assert review.clear(OWNER, order.id, seq).status_code == 200


def test_only_an_owner_or_admin_clears_a_hold_an_unproven_pin_caused(review: Review) -> None:
    review.linked_staff(LUPITA)
    first, first_seq = review.held()
    second, second_seq = review.held(DAY + dt.timedelta(days=1))
    unverified = sales_rules.UNVERIFIED
    row = review.rows(LUPITA)[first.id]
    assert (row["can_act"], row["cannot_act_es"]) == (False, unverified.message_es)
    assert error(review.clear(LUPITA, first.id, first_seq)) == (403, OWN, unverified.message_es)
    assert review.audit("pos_sales.hold_refused", first.id) == [(LUPITA, {"reason": "unverified"})]
    assert review.rows(OWNER)[first.id]["can_act"] is True
    assert review.clear(OWNER, first.id, first_seq).status_code == 200
    admin = review.user("admin")
    assert review.clear(admin, second.id, second_seq).status_code == 200


def test_managersall_changes_nothing(review: Review, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sales_rules, "WHO_MAY", WhoMay.managersall)
    unproven, unproven_seq = review.held()
    reopened, reopened_seq = review.permission_held(DAY + dt.timedelta(days=1))
    rows = review.rows(LUPITA)  # no linked staff row
    assert rows[unproven.id]["can_act"] is rows[reopened.id]["can_act"] is True
    assert review.clear(LUPITA, unproven.id, unproven_seq).status_code == 200
    assert review.clear(LUPITA, reopened.id, reopened_seq).status_code == 200


def test_the_own_hold_check_waits_for_the_locations_sync_lock(review: Review) -> None:
    """A push that holds the location's lock may be changing the order: the rule reads the hold
    and who took part only once it has the lock, as the clear does (503 when busy)."""
    order, seq = review.held(by=review.linked_staff(LUPITA))
    with psycopg.connect(review.rig.db_url) as other:
        other.execute("select app.lock_sync(%s, %s)", (review.rig.tenant, review.rig.here))
        busy = review.clear(LUPITA, order.id, seq)
        other.rollback()
    assert busy.status_code == 503, busy.text
    assert busy.headers["Retry-After"] == "5"
    assert review.audit("pos_sales.hold_refused", order.id) == []
