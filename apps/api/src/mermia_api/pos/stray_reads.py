"""#416: every stray payment of a shift, a page at a time (`GET /v1/shifts/{id}/stray-payments`,
contract v0.26).

A stray is a live payment of one of the shift's location's orders of the shift's business date
that names no shift of the location (#292): the rows `ShiftReport.stray_payments` lists, at most
50 of them. Here they are read straight from `pos_payment`, in the order the report keeps its 50
(`tamal_pos_core.strays`): the biggest `amount` + `tip` first, then the earliest device time
(`created_at_device`, the document's `created_at`), then the payment id. A page starts after the
cursor's place in that order (keyset), never at a row count. The report skips (and logs) a
stored document that no longer fits the contract; this read does not, so only then can its
first page differ from the report's list.

Runs as `service_role` in the route's transaction, with the tenant and the caller's locations as
arguments, like `order_reads`: a shift outside them is not there (`None`).
"""

from collections.abc import Sequence
from typing import Any
from uuid import UUID

import psycopg

from tamal_contracts.pos import PaymentMethod, StrayPayment
from tamal_pos_core.strays import StrayKey

Conn = psycopg.Connection[Any]

_SHIFT = """select 1 from public.pos_shift
            where tenant_id = %(tenant)s and id = %(id)s and location_id = any(%(locations)s)"""

_STRAYS = """
select y.order_id, o.folio, y.id, y.method::text, y.amount, y.tip, y.shift_id, y.created_at_device
from public.pos_shift s
join public.pos_order o on o.tenant_id = s.tenant_id and o.location_id = s.location_id
 and o.business_date = s.business_date
join public.pos_payment y on y.tenant_id = o.tenant_id and y.order_id = o.id
where s.tenant_id = %(tenant)s and s.id = %(id)s and s.location_id = any(%(locations)s)
  and y.reversal_at is null
  and not exists (select 1 from public.pos_shift z
                  where z.tenant_id = o.tenant_id and z.location_id = o.location_id
                    and z.id = y.shift_id)
  and (%(first)s
       or (-(y.amount + y.tip), y.created_at_device, y.id)
          > (-%(size)s::bigint, %(at)s::timestamptz, %(payment)s::uuid))
order by -(y.amount + y.tip), y.created_at_device, y.id
limit %(limit)s"""


def stray_rows(
    conn: Conn,
    tenant: UUID,
    shift_id: UUID,
    locations: Sequence[UUID],
    after: StrayKey | None,
    limit: int,
) -> list[tuple[StrayKey, StrayPayment]] | None:
    """Up to `limit` strays of the shift after `after` (from the first when None), each with its
    place, or None when the shift is not one of `locations`'."""
    where = {"tenant": tenant, "id": shift_id, "locations": list(locations)}
    if conn.execute(_SHIFT, where).fetchone() is None:
        return None
    rows = conn.execute(
        _STRAYS,
        {
            **where,
            "first": after is None,
            "size": None if after is None else after.size,
            "at": None if after is None else after.at,
            "payment": None if after is None else after.payment_id,
            "limit": limit,
        },
    ).fetchall()
    return [
        (
            StrayKey(size=r[4] + r[5], at=r[7], payment_id=r[2]),
            StrayPayment(
                order_id=r[0], folio=r[1], payment_id=r[2], method=PaymentMethod(r[3]),
                amount=r[4], tip=r[5], shift_id=r[6],
            ),
        )
        for r in rows
    ]  # fmt: skip
