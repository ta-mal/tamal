"""The Tamal rows of the seed: the same restaurant the mock serves (TM-124).

`extend` adds to the SR-era rows of `build.build()`: it fills the columns Tamal added to old
tables and appends the new tables, before and after the POS documents. The orders, the cash
shift and its movements are not rows here: `pos_documents` gives them as the contract documents
the mock serves, and the seed writes them with the push's own SQL (`app.pos_push_write_*`), so the
database stores them exactly as a device's push would.

The POS people have no PIN in the seed: the server seals a PIN key with its own secret (TM-157),
so a PIN cannot be written here. Pair a device and set PINs through the API.
"""

from __future__ import annotations

import base64
import datetime as dt
import hashlib
import json
from decimal import Decimal
from typing import Any

from mermia_fixtures import demo as d
from mermia_fixtures import restaurant as r
from mermia_fixtures import tamal as t
from mermia_fixtures.build import Row
from tamal_contracts import inventory as inv

Tables = dict[str, list[Row]]


def _iso(value: dt.datetime | dt.date | None) -> str | None:
    return value.isoformat() if value is not None else None


def _num(value: Decimal | None) -> str | None:
    return f"{value:.6f}" if value is not None else None


def device_token(key: str) -> str:
    """The bearer token of a seeded device: local seed only, never a real one. It has the shape
    the server issues (`tamal_device_` + 43 base64url characters, `mermia_api.v1.pos_device`),
    or the server would refuse it unread; derived from the key, so anyone with the repo knows
    it: never seed a hosted database."""
    digest = hashlib.sha256(f"tamal-demo-device/{key}".encode()).digest()
    return "tamal_device_" + base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def extend(tables: Tables) -> tuple[Tables, list[str], Tables]:
    """(rows before the POS documents, the documents as SQL calls, rows after them).

    `tables` is changed in place: old tables get the columns Tamal added."""
    _fill_old_tables(tables)
    before = _before()
    return before, _document_calls(), _after()


# --- columns Tamal added to old tables ----------------------------------------------------------


def _fill_old_tables(tables: Tables) -> None:
    # The demo settings saved whole (IVA, tips, void, discount, cash and waste reasons), as
    # onboarding will: a device of the demo tenant can void and discount.
    for row in tables["tenant"]:
        row["settings"] = d.SETTINGS.model_dump(mode="json", exclude={"version"})

    centro = t.location_id()
    for row in tables["location"]:
        mine = row["id"] == centro
        row["business_day_cutoff"] = t.BUSINESS_DAY_CUTOFF.isoformat()
        row["closed_weekdays"] = list(t.CLOSED_WEEKDAYS) if mine else []
        row["receipt"] = d.LOCATION.receipt.model_dump(mode="json") if mine else {}

    order = {name: n for n, name in enumerate(t.CATEGORIES, 1)}
    for row in tables["menu_category"]:
        row["sort_order"] = order.get(row["name"], len(order) + 1)

    position = {m.code: d.ITEM[d.item_id(m.code)].sort_order for m in t.POS_MENU}
    for row in tables["menu_item"]:
        row["short_name"] = t.SHORT_NAMES.get(row["external_id"])
        row["sort_order"] = position.get(row["external_id"], 0)
        info = t.DISH_INFO.get(row["external_id"])  # #1544
        row["description"] = info[0] if info else None
        row["allergens"] = list(info[1]) if info else []

    for row in tables["supplier"]:
        key = next(s.key for s in r.SUPPLIERS if t.supplier_id(s.key) == row["id"])
        row["delivery_days"] = list(t.DELIVERY_DAYS[key])

    by_id = {t.ingredient_id(k): k for k in [*t.INGREDIENTS, r.SALSA_VERDE]}
    for row in tables["ingredient"]:
        key = by_id[row["id"]]
        row["is_prepared"] = key == r.SALSA_VERDE
        row["default_supplier_id"] = (
            None if key == r.SALSA_VERDE else t.supplier_id(t.INGREDIENTS[key].supplier)
        )

    for row in tables["staff"]:
        person = next((p for p in t.STAFF if p.seed_name and t.staff_id(p.key) == row["id"]), None)
        row["pos_role"] = person.role if person else None

    # The price from this morning's purchase closes the price the suadero had.
    rise = t.ingredient_id(t.PRICE_RISE)
    current = next(
        row
        for row in tables["ingredient_price"]
        if row["ingredient_id"] == rise and row["effective_to"] is None
    )
    current["effective_to"] = (t.DAY - dt.timedelta(days=1)).isoformat()
    tables["ingredient_price"].append(
        {
            "id": t.pos_id(f"price:{t.PRICE_RISE}:purchase:1"),
            "tenant_id": t.tenant_id(),
            "ingredient_id": rise,
            "unit_price_net": _num(d.unit_cost(t.PRICE_RISE)),
            "effective_from": t.DAY.isoformat(),
            "effective_to": None,
            "source": "manual",
            "source_ref": f"purchase:{d.PURCHASES[0].id}",  # as the app writes it
            "confidence": "confirmed",
        }
    )

    for row in tables["purchase_doc"]:
        row["status"] = "confirmed"
    for row in tables["purchase_line"]:
        row["match"] = "matched" if row.get("ingredient_id") else "unmatched"


# --- new tables, before the POS documents -------------------------------------------------------


def _before() -> Tables:
    tenant, loc = t.tenant_id(), t.location_id()
    out: Tables = {}
    out["staff"] = [
        {
            "id": t.staff_id(p.key),
            "tenant_id": tenant,
            "location_id": loc,
            "display_name": p.name,
            "role": None,
            "pos_role": p.role,
        }
        for p in t.STAFF
        if p.seed_name is None
    ]
    out["staff_location"] = [
        {
            "id": t.pos_id(f"staff_location:{p.key}"),
            "tenant_id": tenant,
            "staff_id": t.staff_id(p.key),
            "location_id": loc,
        }
        for p in t.STAFF
    ]
    out["prep_station"] = [
        {"id": str(s.id), "tenant_id": tenant, "location_id": loc, "name": s.name, "kind": s.kind}
        for s in d.STATIONS
    ]
    out["menu_item_location"] = [
        {
            "id": t.pos_id(f"menu_item_location:{t.LOCATION}:{m.id}"),
            "tenant_id": tenant,
            "location_id": loc,
            "menu_item_id": str(m.id),
            "station_id": str(m.station_id) if m.station_id else None,
        }
        for m in d.MENU_ITEMS
    ]
    out["dining_area"] = [
        {
            "id": str(a.id),
            "tenant_id": tenant,
            "location_id": loc,
            "name": a.name,
            "sort_order": a.sort_order,
        }
        for a in d.AREAS
    ]
    out["dining_table"] = [
        {
            "id": str(x.id),
            "tenant_id": tenant,
            "location_id": loc,
            "area_id": str(x.area_id),
            "label": x.label,
            "seats": x.seats,
            "sort_order": x.sort_order,
        }
        for x in d.TABLES
    ]
    out["modifier_group"] = [
        {
            "id": str(g.id),
            "tenant_id": tenant,
            "name": g.name,
            "min_select": g.min_select,
            "max_select": g.max_select,
        }
        for g in d.MODIFIER_GROUPS
    ]
    out["modifier_option"] = [
        {
            "id": str(o.id),
            "tenant_id": tenant,
            "group_id": str(g.id),
            "name": o.name,
            "price_delta": o.price_delta,
            "sort_order": o.sort_order,
        }
        for g in d.MODIFIER_GROUPS
        for o in g.options
    ]
    out["modifier_option_effect"] = [
        {
            "id": t.pos_id(f"effect:{o.id}:{e.ingredient_id}"),
            "tenant_id": tenant,
            "option_id": str(o.id),
            "ingredient_id": str(e.ingredient_id),
            "qty_delta": _num(e.qty_delta),
        }
        for g in d.MODIFIER_GROUPS
        for o in g.options
        for e in o.ingredient_effects
    ]
    out["menu_item_modifier_group"] = [
        {
            "id": t.pos_id(f"item_group:{m.id}:{g}"),
            "tenant_id": tenant,
            "menu_item_id": str(m.id),
            "group_id": str(g),
            "sort_order": n,
        }
        for m in d.MENU_ITEMS
        for n, g in enumerate(m.modifier_group_ids, 1)
    ]
    out["pos_device"] = [
        {
            "id": str(x.id),
            "tenant_id": tenant,
            "location_id": loc,
            "name": x.name,
            "platform": x.platform.value,
            "app_version": x.app_version,
            "folio_prefix": x.folio_prefix,
            "token_hash": hashlib.sha256(device_token(key.key).encode()).hexdigest(),
            "paired_by": str(x.paired_by),
            "paired_at": _iso(x.paired_at),
            "last_seen_at": _iso(x.last_seen_at),
        }
        for x, key in zip(d.DEVICES, t.DEVICES, strict=True)
    ]
    out["storage_area"] = [
        {
            "id": str(a.id),
            "tenant_id": tenant,
            "location_id": loc,
            "name": a.name,
            "kind": a.kind.value,
            "sort_order": a.sort_order,
        }
        for a in d.STORAGE_AREAS
    ]
    out["ingredient_location"] = [
        {
            "id": t.pos_id(f"ingredient_location:{t.LOCATION}:{key}"),
            "tenant_id": tenant,
            "ingredient_id": t.ingredient_id(key),
            "location_id": loc,
            "storage_area_id": str(d.STORAGE[t.storage_of(key)]),
            "min_qty": _num(stock.min_qty),
            "max_qty": _num(stock.max_qty),
        }
        for key, stock in t.STOCK.items()
    ]
    out["expense_category"] = [
        {
            "id": str(k.id),
            "tenant_id": tenant,
            "name": k.name,
            "kind": k.kind.value,
            "color": k.color.value,
        }
        for k in d.EXPENSE_CATEGORIES
    ]
    out["purchase_doc"] = [
        {
            "id": str(p.id),
            "tenant_id": tenant,
            "supplier_id": str(p.supplier_id),
            "kind": "cfdi" if p.capture.value == "cfdi" else "manual",
            "cfdi_uuid": str(p.cfdi_uuid).upper() if p.cfdi_uuid else None,
            "issued_at": _iso(p.received_at),
            "subtotal": p.subtotal,
            "total": p.total,
            "location_id": loc,
            "status": p.status.value,
            "document_date": _iso(p.document_date),
            "received_at": _iso(p.received_at),
            "tax": p.tax,
            "created_by": str(p.created_by) if p.created_by else None,
            "confirmed_by": str(p.confirmed_by) if p.confirmed_by else None,
            "confirmed_at": _iso(p.confirmed_at),
        }
        for p in d.PURCHASES
    ]
    out["purchase_line"] = [
        {
            "id": str(line.id),
            "tenant_id": tenant,
            "purchase_doc_id": str(p.id),
            "description": line.description,
            "qty": _num(line.qty),
            "unit": line.unit,
            "unit_price_net": _num(line.unit_price),
            "ingredient_id": str(line.ingredient_id) if line.ingredient_id else None,
            "qty_base": _num(line.qty_base),
            "line_total": line.line_total,
            "match": line.match.value,
        }
        for p in d.PURCHASES
        for line in p.lines
    ]
    return out


# --- the POS documents -------------------------------------------------------------------------


def pos_documents() -> list[tuple[str, Any, dict[str, Any]]]:
    """(write function, device id, document) in the order a device would push them."""
    caja, mesero = d.DEVICE, d.DEVICE_2
    docs: list[tuple[str, Any, dict[str, Any]]] = [
        ("app.pos_push_write_shift", caja, d.OPEN_SHIFT.model_dump(mode="json"))
    ]
    docs += [
        ("app.pos_push_write_cash_movement", caja, m.model_dump(mode="json"))
        for m in d.CASH_MOVEMENTS
    ]
    docs += [("app.pos_push_write_order", mesero, o.model_dump(mode="json")) for o in d.ORDERS]
    return docs


def _document_calls() -> list[str]:
    # TM-193: a reset runs the migrations before this seed, so the tenant gets its default
    # expense categories here (the migration's backfill only reaches tenants that already exist).
    calls = [f"select app.seed_expense_categories('{t.tenant_id()}');"]
    for function, device, doc in pos_documents():
        text = json.dumps(doc, ensure_ascii=False, sort_keys=True).replace("'", "''")
        calls.append(f"select {function}('{device}', '{text}'::jsonb);")
    return calls


# --- new tables, after the POS documents --------------------------------------------------------


def _after() -> Tables:
    tenant, loc = t.tenant_id(), t.location_id()
    out: Tables = {}
    out["expense"] = [
        {
            "id": str(e.id),
            "tenant_id": tenant,
            "location_id": loc,
            "category_id": str(e.category_id),
            "amount": e.amount,
            "business_date": _iso(e.business_date),
            "payment_method": e.payment_method.value,
            "description": e.description,
            "cash_movement_id": str(e.cash_movement_id) if e.cash_movement_id else None,
            "created_by": str(e.created_by) if e.created_by else None,
        }
        for e in d.EXPENSES
        # a cash out's expense is made by the trigger when the movement is pushed (TM-193)
        if e.cash_movement_id is None
    ]
    out["recurring_expense"] = [
        {
            "id": str(x.id),
            "tenant_id": tenant,
            "location_id": loc,
            "category_id": str(x.category_id),
            "name": x.name,
            "amount": x.amount,
            "period": x.period.value,
            "proration": x.proration.value,
            "starts_on": _iso(x.starts_on),
        }
        for x in d.RECURRING
    ]
    out["payroll_entry"] = [
        {
            "id": str(x.id),
            "tenant_id": tenant,
            "location_id": loc,
            "period_start": _iso(x.period_start),
            "period_end": _iso(x.period_end),
            "amount": x.amount,
        }
        for x in d.PAYROLL
    ]
    out["stock_movement"] = [
        {
            "id": str(m.id),
            "tenant_id": tenant,
            "location_id": loc,
            "ingredient_id": str(m.ingredient_id),
            "kind": m.kind.value,
            "qty_delta": _num(m.qty_delta),
            "unit_cost": _num(m.unit_cost),
            "value": m.value,
            "occurred_at": _iso(m.occurred_at),
            "business_date": _iso(m.business_date),
            "source_type": "stock_count" if m.source.value == "count" else m.source.value,
            "source_id": str(m.source_id),
            "source_line_id": _source_line(f, m),
            "created_by": str(m.created_by) if m.created_by else None,
            "note": m.note,
        }
        for f, m in zip(t.movements(), d.MOVEMENTS, strict=True)
    ]
    void_line = next(
        line.id for o in d.ORDERS for line in o.lines if line.void and line.void.was_prepared
    )
    out["waste_entry"] = [
        {
            "id": str(w.id),
            "tenant_id": tenant,
            "location_id": loc,
            "ingredient_id": str(w.subject_id) if w.subject_kind.value == "ingredient" else None,
            "menu_item_id": str(w.subject_id) if w.subject_kind.value == "menu_item" else None,
            "qty": _num(w.qty),
            "unit": w.unit,
            "reason_code": w.reason_code,
            "note": w.note,
            "occurred_at": _iso(w.occurred_at),
            "business_date": _iso(w.business_date),
            "created_by": str(w.created_by) if w.created_by else None,
            "source": w.source.value,
            "order_line_id": str(void_line) if w.source.value == "void" else None,
        }
        for w in d.WASTE
    ]
    # TM-562: what waste and production cost is costing data, apart from the quantities
    out["waste_entry_cost"] = [
        {
            "id": t.pos_id(f"waste_cost:{w.id}"),
            "tenant_id": tenant,
            "location_id": loc,
            "waste_entry_id": str(w.id),
            "value": w.value,
        }
        for w in d.WASTE
        if w.value is not None
    ]
    b = d.PRODUCTION
    out["production_batch"] = [
        {
            "id": str(b.id),
            "tenant_id": tenant,
            "location_id": loc,
            "recipe_id": str(b.recipe_id),
            "ingredient_id": str(b.ingredient_id),
            "produced_qty": _num(b.produced_qty),
            "expected_qty": _num(b.expected_qty),
            "produced_at": _iso(b.produced_at),
            "created_by": str(b.created_by),
        }
    ]
    out["production_batch_cost"] = [
        {
            "id": t.pos_id(f"production_cost:{b.id}"),
            "tenant_id": tenant,
            "location_id": loc,
            "production_batch_id": str(b.id),
            "unit_cost": _num(b.unit_cost),
        }
        for b in [d.PRODUCTION]
        if b.unit_cost is not None
    ]
    count = d.count()
    out["stock_count"] = [
        {
            "id": str(count.id),
            "tenant_id": tenant,
            "location_id": loc,
            "storage_area_ids": [str(a) for a in count.storage_area_ids],
            "status": count.status.value,
            "started_at": _iso(count.started_at),
            "started_by": str(count.started_by),
            "closed_at": _iso(count.closed_at),
            "closed_by": str(count.closed_by) if count.closed_by else None,
        }
    ]
    out["stock_count_line"] = [
        {
            "id": t.pos_id(f"count_line:{count.id}:{line.ingredient_id}"),
            "tenant_id": tenant,
            "location_id": loc,
            "count_id": str(count.id),
            "ingredient_id": str(line.ingredient_id),
            "storage_area_id": str(line.storage_area_id) if line.storage_area_id else None,
            "counted_qty": _num(line.counted_qty),
            "entries": [e.model_dump(mode="json") for e in line.entries],
            "counted_by": str(line.counted_by) if line.counted_by else None,
            "counted_at": _iso(line.counted_at),
        }
        for line in count.lines
    ]
    out["stock_count_expected"] = [
        {
            "id": t.pos_id(f"count_expected:{count.id}:{line.ingredient_id}"),
            "tenant_id": tenant,
            "location_id": loc,
            "count_line_id": t.pos_id(f"count_line:{count.id}:{line.ingredient_id}"),
            "expected_qty": _num(line.expected_qty),
            "unit_cost": _num(line.unit_cost),
        }
        for line in d.variance().lines
    ]
    out["capture_usage"] = [
        {
            "id": t.pos_id(f"capture_usage:{d.CAPTURE_USAGE.period}"),
            "tenant_id": tenant,
            "period": d.CAPTURE_USAGE.period,
            "kind": "purchase_photo",
            "used": d.CAPTURE_USAGE.used,
        }
    ]
    return out


def _source_line(f: t.Movement, m: inv.StockMovement) -> str | None:
    """The line a movement came from, so replaying that line (a sale, a purchase, a count) adds
    nothing: the ledger's unique key is (source_type, source_line_id, kind, ingredient)."""
    if f.line:
        return t.pos_id(f.line)
    if f.source_type == "stock_count":
        return t.pos_id(f"count_line:{m.source_id}:{m.ingredient_id}")
    return None


def last_counted_sql() -> str:
    """stock_level rows are made by the movements' trigger; when each was last counted is not.
    What this morning's count covered was counted at its close, the rest at the count before."""
    where = f"where tenant_id = '{t.tenant_id()}' and location_id = '{t.location_id()}'"
    counted = ", ".join(f"'{t.ingredient_id(k)}'" for k in t.COUNTED)
    return (
        f"update public.stock_level set last_counted_at = case when ingredient_id in ({counted})\n"
        f"  then '{_iso(t.COUNT_CLOSED_AT)}'::timestamptz else '{_iso(t.LAST_COUNTED_AT)}' end\n"
        f"{where};"
    )
