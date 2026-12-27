"""#472 point 2: the server's shift report counts a cleared merge as the day's sales do.

At Centro, table 4 (A) pays 73.00 by card into the open shift, then is merged into table 7 (B),
where its dishes are rung again; B pays 104.00. While A is held, the day and the report both
count two tickets. Once a manager clears A, its lines count in B (#318) and its ticket counts
no ticket (`sale_ticket.voids_only`, #457 item 3): the day says one ticket of 104.00, and so
does the report, while A's 73.00 stays in the card money and in `paid_not_in_sales`. Proposed,
the recommended default (`docs/decisions/pos-sync.md`, 2026-12-10).
"""

from collections.abc import Iterator
from typing import Any

import pytest
from merge_rig import merged
from pairing_rig import CENTRO, OWNER, Pairing
from push_rig import T0, Rig, at
from route_rig import auth, give_token
from sales_rig import LUPITA, day_sales, gap, held_seq
from shift_rig import SENT, a_shift, restaurant, sold

from mermia_api.pos import sales_approvals
from tamal_contracts import pos as p

pytestmark = pytest.mark.db

CUTOVER = "2026-10-12"


@pytest.fixture
def world(conn: Any, db_url: str) -> Iterator[tuple[Rig, Pairing]]:
    """The seed's restaurant whose Centro sales reach the facts (as `test_shift_edges_db.py`)."""
    with restaurant(conn, db_url) as both:
        rig = both[0]
        rig.conn.execute(f"set app.today = '{T0.date().isoformat()}'")
        rig.conn.execute("set local role postgres")
        rig.conn.execute(
            "insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)"
            " values (%s, %s, %s)",
            (rig.tenant, rig.here, CUTOVER),
        )
        rig.conn.commit()
        rig.prove = True
        yield both


def test_a_cleared_merge_is_no_ticket_in_the_report_but_its_payment_is_money(
    world: tuple[Rig, Pairing],
) -> None:
    rig, qr = world
    tablet = rig.device(CENTRO)
    token = give_token(rig, tablet)
    cashier = rig.person("cashier")
    shift = a_shift(tablet, CENTRO, cashier, closed=False)
    a = sold(rig, tablet, cashier, shift.id, 7300, p.PaymentMethod.card, t=10)
    b = sold(rig, tablet, cashier, shift.id, 10400, p.PaymentMethod.card, t=40)
    answer = rig.push(tablet, orders=[a, b], shifts=[shift], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    answer = rig.push(tablet, orders=[merged(a, b.id, cashier, tablet, at(70))], sent=SENT)
    assert all(r.code is None for r in answer.results), answer
    assert gap(rig, a.id) == "held: merged_into"

    def report() -> p.ShiftReport:
        # #1666 (the blind count): the shift is open, so its corte is the owner's, not the tablet's
        assert (
            qr.api.get(f"/v1/pos/shifts/{shift.id}/report", headers=auth(token)).status_code == 403
        )
        got = qr.api.get(f"/v1/shifts/{shift.id}", headers=qr.bearer(OWNER))
        assert got.status_code == 200, got.text
        return p.ShiftReport.model_validate(got.json())

    held = report()  # held: the facts keep A's ticket, and the report counts it too
    assert (held.orders_closed, held.net_sales) == (2, 7300 + 10400)
    assert day_sales(rig, T0.date()) == ("ticket", 7300 + 10400, 2)

    done = sales_approvals.clear_hold(
        rig.conn, rig.tenant, a.id, change_seq=held_seq(rig, a.id), user_id=LUPITA
    )
    assert done.code == "cleared"
    assert day_sales(rig, T0.date()) == ("ticket", 10400, 1)
    cleared = report()
    assert (cleared.orders_closed, cleared.net_sales) == (1, 10400)
    assert cleared.by_method == [
        p.MethodTotal(method=p.PaymentMethod.card, count=2, amount=7300 + 10400, tips=0)
    ]
    assert (cleared.paid_not_in_sales, cleared.sales_paid_elsewhere) == (7300, 0)
