"""#457 item 2 (TM-457, contract v0.20): a chain of merges, A into B into C.

A's lines count at the end of the chain, C, once a person clears A (they were rung again on B,
whose lines went into C). The review row names where a clearance moves the lines now
(`lines_go_to_order_id`), since the row's `merged_into_order_id` names only B; a clearance that
sends it back is refused (409 `version_conflict`) when the lines would go elsewhere now. One that
does not send it (an app before v0.20) is refused when the lines would go past B: since v0.21.1
(#472) with 426 `upgrade_required`, since only an updated app can show where they go.
"""

import datetime as dt

import pytest
from merge_rig import merged, reopened
from review_rig import DAY, OWNER, Review, error, review
from sales_rig import day_sales, edited, gap, on, paid_order

from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["review"]


def test_a_chain_names_its_end_and_a_clearance_checks_it(review: Review) -> None:
    rig = review.rig
    day = DAY - dt.timedelta(days=3)
    one = rig.device()
    cashier = rig.person("cashier")
    c = paid_order(rig, one, cashier, on(day, 16), 2800, 4500)
    b = paid_order(rig, one, cashier, on(day, 15), 1000)
    a = paid_order(rig, one, cashier, on(day), 2800, 4500)
    rig.push(one, orders=[c, b, a])
    rig.push(
        one,
        orders=[
            merged(b, c.id, cashier, one, on(day, 17)),
            merged(a, b.id, cashier, one, on(day, 18)),
        ],
    )
    row = review.rows(OWNER)[a.id]
    assert (row["held_because"], row["merged_into_order_id"], row["lines_go_to_order_id"]) == (
        "merged_into",
        str(b.id),
        str(c.id),
    )
    seen = row["lines_go_to_order_id"]
    old_app = review._decide(OWNER, a.id, row["change_seq"], "clear", None)  # it showed only B
    # #472: not a 409 it would get on every reload, but "update the app"
    assert error(old_app)[:2] == (426, "upgrade_required")
    assert gap(rig, a.id) == "held: merged_into"  # nothing approved

    stored_c = rig.stored(c.id)  # C is reopened after the person looked: the lines would stay
    assert stored_c is not None
    manager = rig.person("manager")
    rig.push(one, orders=[reopened(stored_c, manager, one, on(day, 19), status=p.OrderStatus.open)])
    stale = review._decide(OWNER, a.id, row["change_seq"], "clear", None, lines_go_to_order_id=seen)
    assert error(stale)[:2] == (409, "version_conflict")
    assert gap(rig, a.id) == "held: merged_into"  # nothing approved

    closed = on(day, 22)
    again = rig.stored(c.id)
    assert again is not None
    rig.push(
        one,
        orders=[edited(again, status=p.OrderStatus.closed, closed_at=closed, updated_at=closed)],
    )
    row = review.rows(OWNER)[a.id]
    assert row["lines_go_to_order_id"] == str(c.id)
    before = day_sales(rig, day)
    assert before is not None
    done = review._decide(
        OWNER, a.id, row["change_seq"], "clear", None, lines_go_to_order_id=str(c.id)
    )
    assert done.status_code == 200, done.text
    assert gap(rig, a.id) == "merged_away"
    after = day_sales(rig, day)
    assert after is not None
    # A's 73.00 leaves the day once (it counts in C) and A is no ticket any more (#457 item 3)
    assert (before[1] - after[1], before[2] - after[2]) == (7300, 1)
