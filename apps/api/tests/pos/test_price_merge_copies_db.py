"""#481 (proposed, the recommended default): against the database, the lines a table merge
copies into the other order are checked against the lines they came from, not the menu.

Pedro's tablet rings the taco plate at 120 pesos on table 1 (order A) at 13:00; the server
stores it. Then the owner raises the plate to 130 from today. At 15:00 Pedro merges table 1 into
table 2: A's line is voided and table 2's order B gets a copy of it, a new line at 120. Before
#481 B was held `price_changed`, though nobody rang anything off the menu. A second line at 120
that B rings itself is still held, and so is B when the server cannot store the merged A.
"""

from collections.abc import Iterator
from dataclasses import dataclass
from uuid import UUID, uuid4

import psycopg
import pytest
from push_rig import Rig
from pydantic import BaseModel
from review_rig import DAY, Review, review
from sales_rig import edited, on
from test_price_changed_db import PLATE, PRICE, menu

from mermia_api.pos import push_apply
from tamal_contracts import pos as p
from tamal_contracts.sync import PushOutcome, PushRejection

pytestmark = [pytest.mark.db]
__all__ = ["menu", "review"]

RISEN = 13000


@dataclass(frozen=True, slots=True)
class Merge:
    """A stored at the old price, the plate raised, and the push that merges A into B."""

    rig: Rig
    tablet: UUID
    pedro: UUID
    copy: p.OrderLine
    b: p.Order
    merged_a: p.Order


def _event(kind: p.OrderEventKind, tablet: UUID, by: UUID) -> p.OrderEvent:
    return p.OrderEvent(id=uuid4(), kind=kind, at=on(DAY, 15), by=by, device_id=tablet)


@pytest.fixture
def merge(review: Review, menu: Rig, db_url: str) -> Iterator[Merge]:
    rig = menu
    tablet, pedro = rig.device(), rig.person("waiter")
    check_a, check_b = uuid4(), uuid4()
    taco = rig.line(tablet, check_a, pedro, price=PLATE).model_copy(
        update={"created_at": on(DAY, 13)}
    )
    a = rig.order(tablet, pedro, [taco], check=check_a, opened_at=on(DAY, 13),
                  business_date=DAY, updated_at=on(DAY, 13))  # fmt: skip
    assert PRICE not in rig.push(tablet, orders=[a], sent=on(DAY, 13)).results[0].flags

    with psycopg.connect(db_url) as admin:  # the plate at 130 pesos from `DAY` on
        admin.execute("set session_replication_role = replica")
        row = admin.execute(
            """insert into public.menu_item_price (tenant_id, location_id, menu_item_id,
                                                   price_gross, effective_from)
               values (%s, %s, %s, %s, %s) returning id""",
            (rig.tenant, rig.here, rig.item, RISEN, DAY),
        ).fetchone()
    assert row is not None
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
        yield Merge(rig, tablet, pedro, copy, b, merged_a)
    finally:
        with psycopg.connect(db_url) as admin:
            admin.execute("set session_replication_role = replica")
            admin.execute("delete from public.menu_item_price where id = %s", (row[0],))


def test_a_merge_after_a_price_rise_is_not_held(merge: Merge) -> None:
    rig, tablet, b = merge.rig, merge.tablet, merge.b
    answer = rig.push(tablet, orders=[b, merge.merged_a], sent=on(DAY, 15))
    assert all(r.code is None for r in answer.results), answer
    assert PRICE not in answer.results[0].flags

    # B rings a second plate itself at the old price: held, as any line off the menu
    own = rig.line(tablet, b.checks[0].id, merge.pedro, price=PLATE).model_copy(
        update={"created_at": on(DAY, 16)}
    )
    more = edited(b, lines=[merge.copy, own], updated_at=on(DAY, 16))
    assert PRICE in rig.push(tablet, orders=[more], sent=on(DAY, 16)).results[0].flags


def test_a_merge_the_server_cannot_store_backs_no_copy(
    merge: Merge, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The database cannot store the merged A (here: it grew too big), so A stays live and
    unmerged: B is held, in the answer and as stored, though the push names B first."""
    rig, tablet, b, a = merge.rig, merge.tablet, merge.b, merge.merged_a

    def too_big(doc: BaseModel) -> bool:
        return getattr(doc, "id", None) == a.id

    monkeypatch.setattr(push_apply, "_too_big", too_big)
    answer = rig.push(tablet, orders=[b, a], sent=on(DAY, 15))
    held_b, refused_a = answer.results
    assert refused_a.code is PushRejection.out_of_range, answer
    assert held_b.outcome is PushOutcome.applied and PRICE in held_b.flags, answer
    again = rig.push(tablet, orders=[b], sent=on(DAY, 15)).results[0]
    assert again.outcome is PushOutcome.unchanged and PRICE in again.flags, again


def test_a_merge_the_database_refuses_backs_no_copy(merge: Merge) -> None:
    """#517 item 2: the database itself refuses the merged A (a line it brings has the id of a
    line another order holds: `pos_push_id_taken`), so A stays live and unmerged and B is held."""
    rig, tablet, b, a = merge.rig, merge.tablet, merge.b, merge.merged_a
    check_c = uuid4()
    other = rig.line(tablet, check_c, merge.pedro, price=RISEN).model_copy(
        update={"created_at": on(DAY, 14)}
    )
    c = rig.order(tablet, merge.pedro, [other], check=check_c, opened_at=on(DAY, 14),
                  business_date=DAY, updated_at=on(DAY, 14))  # fmt: skip
    assert rig.push(tablet, orders=[c], sent=on(DAY, 14)).results[0].code is None
    taken = other.model_copy(update={"check_id": a.checks[0].id, "created_at": on(DAY, 15)})
    refused = edited(a, lines=[*a.lines, taken])
    answer = rig.push(tablet, orders=[b, refused], sent=on(DAY, 15))
    held_b, refused_a = answer.results
    assert refused_a.code is PushRejection.invalid, answer
    assert refused_a.message == push_apply._CLASH, answer  # the database's own refusal
    assert held_b.outcome is PushOutcome.applied and PRICE in held_b.flags, answer
