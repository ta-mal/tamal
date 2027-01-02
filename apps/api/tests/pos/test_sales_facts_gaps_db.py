"""TM-291 round 2: no sale is lost to the sales facts for good.

When the facts of a stored order are refused, held or incomplete, the order gets a durable gap
(`public.pos_sales_gap`), never only a log line. `app.pos_sales_gaps` (the reconcile) lists those
and every closed order whose facts are missing or stale, and `sales_reproject.reproject` rebuilds
the facts of one order, a location-day or a range from the stored orders, writing nothing when
they already match. The facts are projected only for business dates inside the location's window:
the day its first device was created minus 1 day to its business today plus 1 day (a re-pair
never moves it).
"""

import datetime as dt
from typing import Any
from uuid import UUID

import pytest
from push_rig import Rig
from sales_rig import SALES_TODAY, admin, found, gap, on, paid_order, ticket

from mermia_api.pos import sales_facts, sales_reproject
from tamal_contracts import pos as p

pytestmark = [pytest.mark.db, pytest.mark.usefixtures("sales_day")]

DAY = dt.date(2027, 3, 1)


def _fields(facts: sales_facts.TicketFacts) -> dict[str, Any]:
    return {name: getattr(facts, name) for name in sales_facts.TicketFacts.__slots__}


def test_a_refused_projection_leaves_a_gap_and_re_projecting_writes_the_facts(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    order = paid_order(rig, tablet, cashier, on(DAY), 2800, 4500)
    real = sales_facts.project

    def broken(document: p.Order) -> sales_facts.TicketFacts | None:
        facts = real(document)
        assert facts is not None
        return sales_facts.TicketFacts(**{**_fields(facts), "channel": "not_a_channel"})

    monkeypatch.setattr(sales_facts, "project", broken)  # called through the module
    answer = rig.push(tablet, orders=[order])

    # the sale is stored and answered as ever; the facts are not, and the gap says so
    assert [r.outcome.value for r in answer.results] == ["applied"]
    assert rig.stored(order.id) is not None
    assert ticket(rig, order.id) is None
    assert any(r.levelname == "ERROR" and "sales facts" in r.getMessage() for r in caplog.records)
    assert gap(rig, order.id) == "refused"
    listed = sales_reproject.gaps(rig.conn, rig.tenant, location_id=rig.here, days=(DAY, DAY))
    assert [(g.order_id, g.reason, g.business_date) for g in listed] == [(order.id, "refused", DAY)]

    # the same push again is `unchanged` and projects nothing: only a re-project heals it
    monkeypatch.undo()
    assert [r.outcome.value for r in rig.push(tablet, orders=[order]).results] == ["unchanged"]
    assert ticket(rig, order.id) is None

    done = sales_reproject.reproject(rig.conn, rig.tenant, order_id=order.id)
    assert (done.orders, done.held) == (1, {})
    got = found(rig, order.id)
    assert (got["status"], got["total"], got["business_date"]) == ("paid", 7300, str(DAY))
    assert sorted(x["net"] for x in got["lines"]) == [2800, 4500]
    assert [y["amount"] for y in got["payments"]] == [7300]
    assert gap(rig, order.id) is None

    # again, by its day: nothing differs, so nothing is written
    again = sales_reproject.reproject(rig.conn, rig.tenant, location_id=rig.here, days=(DAY, DAY))
    assert (again.orders, again.held) == (1, {})
    assert found(rig, order.id) == got  # same version, same updated_at


def test_the_reconcile_finds_missing_and_stale_facts_and_a_range_re_project_restores_them(
    rig: Rig,
) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    first, second = DAY + dt.timedelta(days=1), DAY + dt.timedelta(days=2)
    gone = paid_order(rig, tablet, cashier, on(first), 2800)
    stale = paid_order(rig, tablet, cashier, on(second), 4500)
    rig.push(tablet, orders=[gone])  # each on its own day (TM-2153)
    rig.push(tablet, orders=[stale])
    want = found(rig, gone.id), found(rig, stale.id)

    # an order stored before the projection existed, and facts that drifted from their order
    admin(rig, "delete from public.payment where external_id = %s", str(gone.payments[0].id))
    admin(rig, "delete from public.sale_line where ticket_id = %s::uuid", want[0]["id"])
    admin(rig, "delete from public.sale_ticket where id = %s::uuid", want[0]["id"])
    admin(
        rig, "update public.sale_ticket set status = 'cancelled' where id = %s::uuid", want[1]["id"]
    )

    listed = sales_reproject.gaps(rig.conn, rig.tenant, location_id=rig.here, days=(first, second))
    assert {(g.order_id, g.reason) for g in listed} == {(gone.id, "missing"), (stale.id, "stale")}

    done = sales_reproject.reproject(
        rig.conn, rig.tenant, location_id=rig.here, days=(first, second)
    )
    assert (done.orders, done.held) == (2, {})
    assert (
        sales_reproject.gaps(rig.conn, rig.tenant, location_id=rig.here, days=(first, second)) == []
    )
    back = found(rig, gone.id), found(rig, stale.id)
    assert back[0]["id"] == want[0]["id"] and back[0]["total"] == 2800
    assert [y["amount"] for y in back[0]["payments"]] == [2800]
    assert back[1]["status"] == "paid"


def _first_day(rig: Rig) -> dt.date:
    """The first business date the location's facts take: its first device's creation, minus 1
    day."""
    row = rig.conn.execute(
        """select (min(d.created_at) at time zone l.timezone)::date - 1
           from public.pos_device d join public.location l on l.id = d.location_id
           where d.tenant_id = %s and d.location_id = %s group by l.timezone""",
        (rig.tenant, rig.here),
    ).fetchone()
    rig.conn.rollback()
    assert row is not None
    return dt.date.fromisoformat(str(row[0]))


def test_no_facts_before_the_locations_first_pairing_minus_one_day(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    first = _first_day(rig)
    inside = paid_order(rig, tablet, cashier, on(first), 2800)
    before = paid_order(rig, tablet, cashier, on(first - dt.timedelta(days=1)), 2800)

    # one push a day: a PIN session covers only the 12 hours after it was typed (#1098)
    answers = [rig.push(tablet, orders=[before]), rig.push(tablet, orders=[inside])]

    assert [a.results[0].outcome.value for a in answers] == ["applied", "applied"]
    assert found(rig, inside.id)["business_date"] == str(first)
    assert rig.stored(before.id) is not None  # the order is kept
    assert ticket(rig, before.id) is None
    assert (gap(rig, inside.id), gap(rig, before.id)) == (None, "out_of_window")


def test_a_re_pair_does_not_move_the_window(rig: Rig) -> None:
    # main's TODO: #291 (20261208160000_device_admin.sql): a re-pair sets paired_at to now(), and
    # a window read from paired_at would then hold every earlier sale as out_of_window.
    tablet = rig.device()
    cashier = rig.person("cashier")
    first = _first_day(rig)
    before_re_pair = paid_order(rig, tablet, cashier, on(first), 2800)
    rig.push(tablet, orders=[before_re_pair])
    assert gap(rig, before_re_pair.id) is None

    # what app.pair_device writes on a re-pair, for every device of the location (the seed's too),
    # at a pinned instant later than every sale here; the seed's devices get their own back after
    seed = rig.conn.execute(
        "select id, paired_at from public.pos_device where location_id = %s and id <> all(%s)",
        (rig.here, rig.devices),
    ).fetchall()
    rig.conn.execute(
        "update public.pos_device set revoked_at = null, paired_at = %s where location_id = %s",
        (on(SALES_TODAY), rig.here),
    )
    rig.conn.commit()
    try:
        after_re_pair = paid_order(rig, tablet, cashier, on(first), 4500)
        rig.push(tablet, orders=[after_re_pair])

        assert _first_day(rig) == first
        assert found(rig, after_re_pair.id)["business_date"] == str(first)
        done = sales_reproject.reproject(
            rig.conn, rig.tenant, location_id=rig.here, days=(first, first)
        )
        assert (done.orders, done.held) == (2, {})
        assert found(rig, before_re_pair.id)["total"] == 2800
        assert (gap(rig, before_re_pair.id), gap(rig, after_re_pair.id)) == (None, None)
    finally:
        rig.conn.rollback()
        for device_id, paired_at in seed:
            rig.conn.execute(
                "update public.pos_device set paired_at = %s where id = %s", (paired_at, device_id)
            )
        rig.conn.commit()


def test_no_facts_after_the_locations_today_plus_one_day_until_that_day_comes(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    tomorrow, later = SALES_TODAY + dt.timedelta(days=1), SALES_TODAY + dt.timedelta(days=2)
    inside = paid_order(rig, tablet, cashier, on(tomorrow), 2800)
    ahead = paid_order(rig, tablet, cashier, on(later), 2800)

    rig.push(tablet, orders=[inside])  # each on its own day (TM-2153)
    rig.push(tablet, orders=[ahead])

    assert found(rig, inside.id)["business_date"] == str(tomorrow)
    assert rig.stored(ahead.id) is not None
    assert ticket(rig, ahead.id) is None
    assert (gap(rig, inside.id), gap(rig, ahead.id)) == (None, "out_of_window")

    # a day later the window holds it: the re-project of the held orders writes it
    _today(rig, tomorrow)
    done = sales_reproject.reproject(rig.conn, rig.tenant, order_id=ahead.id)
    assert (done.orders, done.held) == (1, {})
    assert found(rig, ahead.id)["business_date"] == str(later)
    assert gap(rig, ahead.id) is None


def _today(rig: Rig, day: dt.date) -> None:
    rig.conn.execute(f"set app.today = '{day.isoformat()}'")
    rig.conn.commit()


def test_re_project_reports_what_it_still_holds(rig: Rig) -> None:
    tablet = rig.device()
    cashier = rig.person("cashier")
    ahead = paid_order(rig, tablet, cashier, on(SALES_TODAY + dt.timedelta(days=5)), 2800)
    rig.push(tablet, orders=[ahead])

    done = sales_reproject.reproject(rig.conn, rig.tenant, order_id=ahead.id)

    assert (done.orders, done.held) == (1, {ahead.id: "out_of_window"})
    held: dict[UUID, str] = {
        g.order_id: g.reason for g in sales_reproject.gaps(rig.conn, rig.tenant)
    }
    assert held[ahead.id] == "out_of_window"
