"""TM-333 and its follow-ups (#337, #338, #339): what the merged-away sales tests share. A void, a
reversal and a merge built the way a device writes them, and the day's cancellations and the
reconcile rows of an order, read back."""

import datetime as dt
from typing import Any
from uuid import UUID, uuid4

from push_rig import Rig
from sales_rig import edited

from mermia_api.pos import sales_reproject
from tamal_contracts import pos as p

HOLDING = {p.SyncFlag.permission_missing, p.SyncFlag.sync_conflict, p.SyncFlag.identity_unverified}
"""The flags that hold an order's facts (`clock_skew` is the rig's fixed `sent_at`, not a hold)."""


def holds(answer: Any) -> list[set[p.SyncFlag]]:
    return [HOLDING & set(r.flags) for r in answer.results]


def void(line: p.OrderLine, by: UUID, when: dt.datetime, reason: str) -> p.OrderLine:
    v = p.LineVoid(at=when, by=by, reason_code=reason, was_prepared=False)
    return line.model_copy(update={"void": v})


def reversed_(pay: p.Payment, by: UUID, when: dt.datetime) -> p.Payment:
    rev = p.PaymentReversal(at=when, by=by, reason_code="cobro_doble")
    return pay.model_copy(update={"reversal": rev})


def merged(
    order: p.Order,
    into: UUID,
    by: UUID,
    device: UUID,
    when: dt.datetime,
    *,
    event: bool = True,
    **update: Any,
) -> p.Order:
    """`order` merged into `into` at `when` by the device's clock: `merged_into_order_id`, and
    the `merged_out` event unless `event` is False (an app that forgets it)."""
    out = p.OrderEvent(
        id=uuid4(), kind=p.OrderEventKind.merged_out, at=when, by=by, device_id=device
    )
    events = [*order.events, out] if event else order.events
    return edited(order, merged_into_order_id=into, events=events, **update)


def ended(order: p.Order, status: str, when: dt.datetime) -> p.Order:
    """`order` closed or cancelled at `when` by the device's clock."""
    if status == "closed":
        return edited(order, status=p.OrderStatus.closed, closed_at=when)
    return edited(order, status=p.OrderStatus.cancelled, cancelled_at=when)


def cancellations(rig: Rig, day: dt.date) -> tuple[Any, ...]:
    """The day's cancellations as the readers give them: (count, amount, the item detail), or
    (0, 0, []) when the day has no sales row."""
    rig.conn.execute("set local role postgres")
    row = rig.conn.execute(
        """select v.cancellations_count, v.cancellations_amount,
                  (select coalesce(jsonb_agg(jsonb_build_array(d.n, d.amount)
                                             order by d.amount), '[]')
                   from app.cancellation_detail(array[%s]::uuid[], %s, %s) d
                   where d.part = 'item')
           from app.v_daily_sales v where v.location_id = %s and v.business_date = %s""",
        (rig.here, day, day, rig.here, day),
    ).fetchone()
    rig.conn.rollback()
    return (0, 0, []) if row is None else tuple(row)


def listed(rig: Rig, order_id: UUID) -> list[tuple[str, str]]:
    """The order's rows in the reconcile: (reason, detail)."""
    rows = sales_reproject.gaps(rig.conn, rig.tenant)
    return [(g.reason, g.detail) for g in rows if g.order_id == order_id]


def voids(got: dict[str, Any]) -> list[tuple[str, int, str]]:
    return sorted(
        (x["external_id"], x["net"], x["void_reason"]) for x in got["lines"] if x["is_void"]
    )


__all__ = [
    "HOLDING", "cancellations", "ended", "holds", "listed", "merged", "reversed_", "void",
    "voids",
]  # fmt: skip
