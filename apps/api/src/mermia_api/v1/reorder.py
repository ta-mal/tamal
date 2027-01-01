"""TM-204: `GET /v1/purchasing/reorder-suggestions` (`purchasing.read`), read as the account.

One group per supplier of what is under its minimum at the location. An ingredient's supplier is
its own (`default_supplier_id`) and, with none, the one of its last confirmed purchase (this
location's before another's); never an archived one, which no order can be made to (TM-2070). A
cancelled purchase and the document that reverses it are not `confirmed`, and cancelling already
takes their price back.
What is on order (`purchase_orders.py`) is taken off what to order.
"""

import datetime as dt
from decimal import ROUND_CEILING, ROUND_HALF_UP, Decimal
from typing import Any
from uuid import UUID

from fastapi import APIRouter

from tamal_contracts import purchasing as pu
from tamal_contracts.permissions import Permission as P

from .core import perm
from .inventory import _RESPONSES
from .session import UserSession
from .stock import LocationId, _needs, _see_location

router = APIRouter()

# The price is what one base unit costs today, without IVA, as Insumos shows it. What is on order is
# added up once (`materialized`), not for each ingredient.
_LOW = """
with coming as materialized (
  select ol.ingredient_id, sum(greatest(ol.gap, 0)) as qty from app.v_order_line ol
  where ol.tenant_id = %(tenant)s and ol.location_id = %(loc)s and ol.purchase_order_id not in (
    select o.id from public.purchase_order o
    where o.tenant_id = %(tenant)s and o.cancelled_at is not null)
  group by 1)
select i.id, i.name, i.base_unit::text, coalesce(s.on_hand, 0), l.min_qty, l.max_qty,
  u.from_unit, u.factor, p.unit_price_net, coalesce(own.id, last.supplier_id),
  coalesce(own.name, last.name), t.name,
  coalesce(coming.qty, 0)
from public.ingredient i
join public.tenant t on t.id = i.tenant_id
join public.ingredient_location l on l.tenant_id = i.tenant_id and l.ingredient_id = i.id
  and l.location_id = %(loc)s
left join public.stock_level s on s.tenant_id = i.tenant_id and s.ingredient_id = i.id
  and s.location_id = l.location_id
left join public.unit_conversion u on u.tenant_id = i.tenant_id and u.ingredient_id = i.id
  and u.to_unit = i.base_unit::text and u.is_default_purchase_unit
left join lateral app.price_of_record(i.id, app.business_today()) p on true
left join public.supplier own on own.tenant_id = i.tenant_id and own.id = i.default_supplier_id
  and own.is_active
left join lateral (
  select d.supplier_id, sp.name
  from public.purchase_line pl
  join public.purchase_doc d on d.tenant_id = pl.tenant_id and d.id = pl.purchase_doc_id
  join public.supplier sp on sp.tenant_id = d.tenant_id and sp.id = d.supplier_id
  where pl.tenant_id = i.tenant_id and pl.ingredient_id = i.id and d.status = 'confirmed'
    and d.reverses_purchase_id is null and sp.is_active
  order by (d.location_id = l.location_id) desc nulls last, d.document_date desc,
    d.created_at desc, d.id desc
  limit 1) last on true
left join coming on coming.ingredient_id = i.id
where i.tenant_id = %(tenant)s and i.is_active and not i.is_prepared
  and coalesce(s.on_hand, 0) < l.min_qty
order by lower(i.name), i.id
"""

# The plural of the pack names people type; any other reads as written.
_PLURAL = {
    "caja": "cajas", "costal": "costales", "bolsa": "bolsas", "bola": "bolas",
    "litro": "litros", "pieza": "piezas", "paquete": "paquetes",
    "lata": "latas", "botella": "botellas",
}  # fmt: skip


def _plain(value: Decimal) -> str:
    return f"{value.normalize():f}"


def _qty(value: Decimal) -> Decimal:
    """Without the database's trailing zeros."""
    return Decimal(_plain(value))


def _amount(qty: Decimal, unit: str) -> str:
    """4500 g reads "4.5 kg"."""
    if unit != "pza" and qty >= 1000:
        qty, unit = qty / 1000, "kg" if unit == "g" else "L"
    return f"{_plain(qty)} {unit}"


def _share(business: str, lines: list[str]) -> str:
    return "\n".join([f"Hola, te hago un pedido para {business}:", "", *lines, "", "Gracias."])


def _line(r: tuple[Any, ...]) -> tuple[pu.ReorderLine, str] | None:
    id, name, unit, have, low, high, pack, factor, price = r[:9]
    coming = r[12]
    # Negative stock is a gap in the books, not something to buy back.
    need = (high if high is not None and high > low else low) - max(have, Decimal(0)) - coming
    if need <= 0:
        return None
    packs = None if pack is None else (need / factor).to_integral_value(ROUND_CEILING)
    ordered = need if packs is None else packs * factor
    cost = None if price is None else (ordered * price * 100).to_integral_value(ROUND_HALF_UP)
    if packs is None:
        said = f"- {_amount(need, unit)} de {name}"
    else:
        word = pack if packs == 1 else _PLURAL.get(pack, pack)
        said = f"- {_plain(packs)} {word} de {name} ({_amount(ordered, unit)})"
    return pu.ReorderLine(
        ingredient_id=id,
        name=name,
        on_hand=_qty(have),
        on_order=_qty(coming),
        min_qty=_qty(low),
        max_qty=None if high is None else _qty(high),
        suggested_qty=_qty(need),
        suggested_purchase=None
        if packs is None
        else pu.PurchaseUnitQty(qty=_qty(packs), unit_name=pack),
        last_unit_price=None if price is None else _qty(price),
        estimated_cost=None if cost is None else int(cost),
    ), said


@router.get(
    "/purchasing/reorder-suggestions",
    tags=["Purchasing"],
    summary="What to order, grouped by supplier",
    description="Every ingredient under its minimum, with the quantity that takes it to its "
    "maximum once what is on order comes; one that needs no more is left out.",
    responses={404: _RESPONSES[404]},
    dependencies=[_needs(P.purchasing_read)],
    **perm(P.purchasing_read),
)
def get_reorder_suggestions(location_id: LocationId, s: UserSession) -> pu.ReorderSuggestions:
    s.require(P.purchasing_read)
    _see_location(s, location_id)
    rows = s.conn.execute(_LOW, {"tenant": s.caller.tenant_id, "loc": location_id}).fetchall()
    found: dict[UUID | None, list[tuple[pu.ReorderLine, str]]] = {}
    names: dict[UUID | None, str | None] = {}
    business = rows[0][11] if rows else ""
    for r in rows:
        line = _line(r)
        if line is not None:
            found.setdefault(r[9], []).append(line)
            names[r[9]] = r[10]
    groups = []
    # The supplier with most to order first; what has none, last.
    for supplier in sorted(
        found, key=lambda k: (k is None, -len(found[k]), (names[k] or "").lower())
    ):
        lines = [line for line, _ in found[supplier]]
        costs = [x.estimated_cost for x in lines if x.estimated_cost is not None]
        groups.append(
            pu.ReorderGroup(
                supplier_id=supplier,
                supplier_name=names[supplier],
                lines=lines,
                estimated_total=sum(costs) if costs else None,
                share_text_es=_share(business, [said for _, said in found[supplier]]),
            )
        )
    return pu.ReorderSuggestions(
        location_id=location_id, generated_at=dt.datetime.now(dt.UTC), groups=groups
    )
