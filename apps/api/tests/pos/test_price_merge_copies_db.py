"""#481 (proposed, the recommended default): against the database, the lines a table merge
copies into the other order are checked against the lines they came from, not the menu.

Pedro's tablet rings the taco plate at 120 pesos on table 1 (order A) at 13:00; the server
stores it. Then the owner raises the plate to 130 from today. At 15:00 Pedro merges table 1 into
table 2: A's line is voided and table 2's order B gets a copy of it, a new line at 120. Before
#481 B was held `price_changed`, though nobody rang anything off the menu. A second line at 120
that B rings itself is still held.
"""

from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from review_rig import DAY, Review, review
from sales_rig import edited, on
from test_price_changed_db import PLATE, PRICE, menu

from tamal_contracts import pos as p

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

RISEN = 13000


def _raise_price(rig: Rig, db_url: str) -> UUID:
    """The plate at 130 pesos from `DAY` on; the row's id, for the caller to remove."""
    with psycopg.connect(db_url) as admin:
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (rig.tenant, rig.here, rig.item, RISEN, DAY),
        ).fetchone()
    assert row is not None
    return UUID(str(row[0]))


def _event(kind: p.OrderEventKind, tablet: UUID, by: UUID) -> p.OrderEvent:
    return p.OrderEvent(id=uuid4(), kind=kind, at=on(DAY, 15), by=by, device_id=tablet)


def test_a_merge_after_a_price_rise_is_not_held(review: Review, menu: Rig, db_url: str) -> None:
    rig = menu
    tablet, pedro = rig.device(), rig.person("waiter")
    check_a, check_b = uuid4(), uuid4()
    taco = rig.line(tablet, check_a, pedro, price=PLATE).model_copy(
        update={"created_at": on(DAY, 13)}
    )
    a = rig.order(tablet, pedro, [taco], check=check_a, opened_at=on(DAY, 13),
                  business_date=DAY, updated_at=on(DAY, 13))  # fmt: skip
    assert PRICE not in rig.push(tablet, orders=[a], sent=on(DAY, 13)).results[0].flags

    raised = _raise_price(rig, db_url)
    try:
        copy = taco.model_copy(
            update={"id": uuid4(), "check_id": check_b, "created_at": on(DAY, 15)}
        )
        b = rig.order(tablet, pedro, [copy], check=check_b, opened_at=on(DAY, 14),
                      business_date=DAY, updated_at=on(DAY, 15),
                      events=[_event(p.OrderEventKind.merged_in, tablet, pedro)])  # fmt: skip
        void = p.LineVoid(at=on(DAY, 15), by=pedro, reason_code="merged", was_prepared=False)
        merged_a = edited(
            a, merged_into_order_id=b.id, updated_at=on(DAY, 15),
            lines=[taco.model_copy(update={"void": void})],
            events=[_event(p.OrderEventKind.merged_out, tablet, pedro)],
        )  # fmt: skip
        answer = rig.push(tablet, orders=[b, merged_a], sent=on(DAY, 15))
        assert all(r.code is None for r in answer.results), answer
        assert PRICE not in answer.results[0].flags

        # B rings a second plate itself at the old price: held, as any line off the menu
        own = rig.line(tablet, check_b, pedro, price=PLATE).model_copy(
            update={"created_at": on(DAY, 16)}
        )
        more = edited(b, lines=[copy, own], updated_at=on(DAY, 16))
        assert PRICE in rig.push(tablet, orders=[more], sent=on(DAY, 16)).results[0].flags
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (raised,))
