"""TM-291: what the sales-facts database tests share: a paid order built the way a device builds
it, the ticket a push left for it, and its gap (`public.pos_sales_gap`), read back as postgres."""

import datetime as dt
import json
from typing import Any
from uuid import UUID, uuid4

import psycopg
from pos_documents import priced
from push_rig import Rig, at

from tamal_contracts import pos as p

MX = dt.timezone(dt.timedelta(hours=-6))
SALES_TODAY = dt.date(2027, 6, 30)
"""The business today the sales tests pin (`app.today`): every day they sell on is before it, so
inside the window the facts are projected in (first device's creation minus 1 to today plus 1)."""


def on(day: dt.date, hour: int = 14) -> dt.datetime:
    """An instant of `day` in the locations' time zone, well past the 05:00 cutoff."""
    return dt.datetime.combine(day, dt.time(hour), MX)


def edited(order: p.Order, **update: Any) -> p.Order:
    return priced(order.model_copy(update=update))


def paid_order(
    rig: Rig, device: UUID, by: UUID, when: dt.datetime, *prices: int, qty: str = "1"
) -> p.Order:
    """A closed order opened at `when`, one line per price, paid in full by card with a tip of at
    most 10 pesos and 10 % of the total (over 30 % needs a manager's PIN, #858, and a void after
    payment shrinks the check the tip is compared with)."""
    check = uuid4()
    lines = [
        rig.line(device, check, by, price=price, qty=qty).model_copy(
            update={"created_at": when + dt.timedelta(minutes=n)}
        )
        for n, price in enumerate(prices)
    ]
    order = rig.order(
        device, by, lines, check=check, opened_at=when, business_date=when.date(), updated_at=when
    )
    pay = p.Payment(
        id=uuid4(), check_id=check, shift_id=uuid4(), method=p.PaymentMethod.card,
        amount=order.totals.total, tip=min(1000, order.totals.total // 10), reference="4242",
        created_at=when + dt.timedelta(minutes=30), created_by=by, device_id=device,
    )  # fmt: skip
    return edited(
        order,
        payments=[pay],
        status=p.OrderStatus.closed,
        closed_at=when + dt.timedelta(minutes=31),
        updated_at=when + dt.timedelta(minutes=31),
    )


def ticket(rig: Rig, order_id: UUID) -> dict[str, Any] | None:
    row = rig.conn.execute(
        """select to_jsonb(t) || jsonb_build_object(
                    'source_kind', s.kind, 'batch_status', b.status, 'slice_key', b.slice_key,
                    'lines', (select coalesce(jsonb_agg(to_jsonb(l) order by l.external_id),
                                              '[]')
                              from public.sale_line l where l.ticket_id = t.id),
                    'payments', (select coalesce(jsonb_agg(to_jsonb(y) order by y.external_id),
                                                 '[]')
                                 from public.payment y where y.ticket_id = t.id))
           from public.sale_ticket t
           join public.source s on s.id = t.source_id
           join public.import_batch b on b.id = t.batch_id
           where t.tenant_id = %s and t.external_id = %s""",
        (rig.tenant, str(order_id)),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else dict(row[0])


def found(rig: Rig, order_id: UUID) -> dict[str, Any]:
    got = ticket(rig, order_id)
    assert got is not None, "the order has no ticket"
    return got


def gap(rig: Rig, order_id: UUID) -> str | None:
    """The reason the order's facts are held or need a look, as the reconcile lists it."""
    rig.conn.execute("set local role service_role")
    row = rig.conn.execute(
        "select reason from app.pos_sales_gaps(%s) where order_id = %s", (rig.tenant, order_id)
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else str(row[0])


def held_seq(rig: Rig, order_id: UUID) -> int:
    """The order's `change_seq` as the reconcile lists it: what a manager reviewed, and what
    `sales_approvals.clear_hold` must be given."""
    rig.conn.execute("set local role service_role")
    row = rig.conn.execute(
        "select change_seq from app.pos_sales_gaps(%s) where order_id = %s", (rig.tenant, order_id)
    ).fetchone()
    rig.conn.rollback()
    assert row is not None, "the reconcile does not list the order"
    return int(row[0])


def admin(rig: Rig, sql: str, *args: object) -> None:
    """One statement as the database owner (what no backend path can do), committed."""
    rig.conn.execute("set local role postgres")
    rig.conn.execute(sql, args)
    rig.conn.commit()


# The seed's people of the rig's tenant (supabase/seed.sql): its owner (every location), the
# manager of Centro (the rig's `here`) and the manager of Polanco (`there`).
OWNER = UUID("eb52f6ad-4d75-5b06-9881-9f68f4fb05a0")
LUPITA = UUID("240e45f0-ef48-5654-a835-8fbc70de15bc")
IVAN = UUID("23f18862-2ab3-5684-be6f-db47265e5ff9")


def audited(rig: Rig, action: str, entity_id: UUID) -> list[tuple[Any, ...]]:
    """The audit rows of `action` on `entity_id`: (actor, actor kind, before, after), oldest
    first."""
    rows = rig.conn.execute(
        """select actor_user_id, actor_kind::text, before, after from public.audit_log
           where tenant_id = %s and action = %s and entity_id = %s order by ts, id""",
        (rig.tenant, action, entity_id),
    ).fetchall()
    rig.conn.rollback()
    return [tuple(r) for r in rows]


def day_sales(rig: Rig, day: dt.date) -> tuple[Any, ...] | None:
    """What `app.v_daily_sales` says of the rig's location on `day`: (grain, net sales,
    tickets)."""
    rig.conn.execute("set local role postgres")  # the readers' views, without a person's RLS
    row = rig.conn.execute(
        """select v.grain, v.net_sales, v.tickets from app.v_daily_sales v
           where v.location_id = %s and v.business_date = %s""",
        (rig.here, day),
    ).fetchone()
    rig.conn.rollback()
    return None if row is None else tuple(row)


def summary(
    conn: psycopg.Connection[Any], rig: Rig, first: dt.date, last: dt.date
) -> dict[str, Any]:
    """`api.get_sales_summary` over [first, last] at the rig's location, as its owner on the
    agent's path (authenticated, no service role), on what `conn` sees committed."""
    claims = {
        "role": "authenticated",
        "tenant_id": str(rig.tenant),
        "app_user_id": str(OWNER),
        "app_role": "owner",
        "session": "account",
        "location_ids": None,
    }
    conn.execute("select set_config('request.jwt.claims', %s, true)", (json.dumps(claims),))
    conn.execute("select set_config('app.today', %s, true)", (SALES_TODAY.isoformat(),))
    conn.execute("set local role authenticated")
    period = json.dumps({"from": first.isoformat(), "to": last.isoformat()})
    row = conn.execute("select api.get_sales_summary(%s::jsonb, %s)", (period, rig.here)).fetchone()
    conn.rollback()
    assert row is not None
    return dict(row[0])


__all__ = [
    "IVAN", "LUPITA", "MX", "OWNER", "SALES_TODAY", "admin", "at", "audited", "day_sales",
    "edited", "found", "gap", "held_seq", "on", "paid_order", "summary",
]  # fmt: skip
