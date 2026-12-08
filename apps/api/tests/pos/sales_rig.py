"""TM-291: what the sales-facts database tests share: a paid order built the way a device builds
it, the ticket a push left for it, and its gap (`public.pos_sales_gap`), read back as postgres."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from pos_documents import priced
from push_rig import Rig, at

from tamal_contracts import pos as p

MX = dt.timezone(dt.timedelta(hours=-6))
SALES_TODAY = dt.date(2027, 6, 30)
"""The business today the sales tests pin (`app.today`): every day they sell on is before it, so
inside the window the facts are projected in (pairing date minus 1 to today plus 1)."""


def on(day: dt.date, hour: int = 14) -> dt.datetime:
    """An instant of `day` in the locations' time zone, well past the 05:00 cutoff."""
    return dt.datetime.combine(day, dt.time(hour), MX)


def edited(order: p.Order, **update: Any) -> p.Order:
    return priced(order.model_copy(update=update))


def paid_order(
    rig: Rig, device: UUID, by: UUID, when: dt.datetime, *prices: int, qty: str = "1"
) -> p.Order:
    """A closed order opened at `when`, one line per price, paid in full by card with a tip."""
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
        amount=order.totals.total, tip=1000, reference="4242",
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


def admin(rig: Rig, sql: str, *args: object) -> None:
    """One statement as the database owner (what no backend path can do), committed."""
    rig.conn.execute("set local role postgres")
    rig.conn.execute(sql, args)
    rig.conn.commit()


__all__ = ["MX", "SALES_TODAY", "admin", "at", "edited", "found", "gap", "on", "paid_order"]
