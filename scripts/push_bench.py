"""TM-523: time a maximum-size push on the local database with a simulated network.

Run from the repo root, with a local Supabase started and reset:
  TAMAL_DB_URL=postgresql://postgres:postgres@127.0.0.1:<port>/postgres \
    uv run python scripts/push_bench.py [round trip ms (20)] [orders (200)] [tries (3)] [open|paid]
With `paid` (TM-535) the orders are closed and paid, all on one location-day, so each push also
projects their sales facts (the day's sum that bounds them included) on a day that keeps
growing from one push to the next; the PIN sessions behind them are pushed first, untimed.
Each push of `orders` orders of 5 lines (the shape `push_load.py` sends staging) goes through
`wire_rig.Wire`, which adds the round trip to every message exchange with the database and
counts them. It prints the round trips, the time, and the time spent waiting on the network
(round trips x the round trip). It writes to the seed's first two-location tenant, as the
database tests do, and removes what it wrote (`push_rig.Rig.cleanup`). Never against staging:
`push_load.py` (the Load test workflow) measures there.
"""

import datetime as dt
import sys
import time
import uuid
from typing import Any

sys.path[:0] = ["apps/api/tests/pos", "apps/api/tests", "packages/pos-core/tests"]

import psycopg  # noqa: E402
from psycopg.conninfo import conninfo_to_dict  # noqa: E402
from push_rig import T0, Rig, open_price  # noqa: E402
from sales_rig import SALES_TODAY, on, paid_order  # noqa: E402
from wire_rig import Wire  # noqa: E402

from mermia_contracts import envvars  # noqa: E402
from tamal_contracts import pos as p  # noqa: E402

LOCAL_HOSTS = {"127.0.0.1", "localhost", "::1"}
PAID_DAY = dt.date(2027, 3, 1)
CUTOVER = "2026-10-12"  # the POS conftest's


def place(conn: psycopg.Connection[Any]) -> tuple[Any, Any, Any, Any]:
    """The conftest's `place` and `rig` item: a seeded tenant with two locations."""
    rows = conn.execute(
        """select l.tenant_id, l.id from public.location l
           where l.tenant_id = (select tenant_id from public.location
                                group by tenant_id having count(*) >= 2
                                order by tenant_id limit 1)
           order by l.id limit 2"""
    ).fetchall()
    tenant, here, there = rows[0][0], rows[0][1], rows[1][1]
    item = conn.execute(
        """select id from public.menu_item
           where tenant_id = %s and is_active and kind <> 'modifier'
             and (location_id is null or location_id = %s)
           order by id limit 1""",
        (tenant, here),
    ).fetchone()
    assert item is not None
    conn.rollback()
    return tenant, here, there, item[0]


def orders_of(rig: Rig, device: Any, waiter: Any, count: int) -> list[p.Order]:
    made = []
    for _ in range(count):
        check = uuid.uuid4()
        lines = [rig.line(device, check, waiter) for _ in range(5)]
        made.append(rig.order(device, waiter, lines, check=check))
    return made


def paid_orders_of(rig: Rig, device: Any, cashier: Any, count: int) -> list[p.Order]:
    return [paid_order(rig, device, cashier, on(PAID_DAY), *[2800] * 5) for _ in range(count)]


def sell_in_2027(conn: psycopg.Connection[Any], rig: Rig) -> None:
    """The sales tests' `sales_day`: a business today after the day sold on, a cut-over date
    (no POS fact counts without one) and PIN sessions behind every act."""
    conn.execute(f"set app.today = '{SALES_TODAY.isoformat()}'")
    conn.execute("set local role postgres")
    conn.execute(
        """insert into public.pos_sales_cutover (tenant_id, location_id, cutover_date)
           values (%s, %s, %s)""",
        (rig.tenant, rig.here, CUTOVER),
    )
    conn.commit()
    rig.prove = True


def tickets(conn: psycopg.Connection[Any], orders: list[p.Order]) -> str:
    """How many of `orders` have a paid sales ticket now (their facts were projected)."""
    if not orders or orders[0].status is not p.OrderStatus.closed:
        return ""
    row = conn.execute(
        "select count(*) from public.sale_ticket where status = 'paid' and external_id = any(%s)",
        ([str(o.id) for o in orders],),
    ).fetchone()
    conn.rollback()
    return f", {row[0] if row else 0} paid tickets"


def main() -> None:
    rtt_ms = float(sys.argv[1]) if len(sys.argv) > 1 else 20.0
    count = int(sys.argv[2]) if len(sys.argv) > 2 else 200
    tries = int(sys.argv[3]) if len(sys.argv) > 3 else 3
    paid = (sys.argv[4] if len(sys.argv) > 4 else "open") == "paid"
    today = SALES_TODAY.isoformat() if paid else "2026-12-03"
    db = envvars.read("DB_URL")
    if not db:
        raise SystemExit("set TAMAL_DB_URL to your own local stack")
    target = conninfo_to_dict(db)
    if str(target.get("host") or "") not in LOCAL_HOSTS:
        # it rewrites a menu item and `Rig.cleanup` deletes the tenant's POS sales facts, and
        # the proxy turns TLS off: never anything but a local stack
        raise SystemExit("push_bench.py runs only against a local database (127.0.0.1)")
    if str(target.get("port") or "") == "54322":
        raise SystemExit("54322 is another project's database: use your own stack's port")
    conn = psycopg.connect(db)
    conn.execute("set role service_role")
    conn.execute("set app.today = '2026-12-03'")
    conn.commit()
    tenant, here, there, item = place(conn)
    rig = Rig(conn=conn, db_url=db, tenant=tenant, here=here, there=there, item=item)
    open_price(db, item, True)
    try:
        if paid:
            sell_in_2027(conn, rig)
        waiter = rig.person("cashier" if paid else "waiter")
        shape = "paid on one day" if paid else "open"
        print(f"{count} orders x 5 lines ({shape}), round trip {rtt_ms:g} ms")
        for n in range(tries):
            device = rig.device()
            if paid:
                orders = paid_orders_of(rig, device, waiter, count)
                behind = rig._sessions_behind(device, orders)
                rig.push(device, sessions=behind, sent=max(o.updated_at for o in orders))
                rig.prove = False
            else:
                orders = orders_of(rig, device, waiter, count)
            with Wire(db, rtt_s=rtt_ms / 1000) as wire, psycopg.connect(wire.url) as through:
                through.execute("set role service_role")
                through.execute(f"set app.today = '{today}'")
                through.commit()
                before = wire.round_trips
                started, cpu = time.monotonic(), time.process_time()
                try:
                    answer = rig.push(device, orders=orders, conn=through, sent=T0)
                    outcomes = sorted({r.outcome.value for r in answer.results})
                except psycopg.errors.TransactionTimeout:  # the route's 503
                    outcomes = ["past the push cap: 503, nothing stored"]
                took, cpu = time.monotonic() - started, time.process_time() - cpu
                trips = wire.round_trips - before
            rig.prove = paid
            print(
                f"push {n + 1}: {took:.2f} s, {trips} round trips"
                f" ({trips * rtt_ms / 1000:.2f} s of them on the network),"
                f" {cpu:.2f} s of this process's CPU, {outcomes}{tickets(conn, orders)}"
            )
    finally:
        rig.cleanup()
        open_price(db, item, False)
        conn.close()


if __name__ == "__main__":
    main()
