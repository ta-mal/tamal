"""TM-161: the ids of a snapshot or a pull (`sync_read`) as the contract's documents.

Each reader takes ids a scope of `sync_read` answered for the device's location and returns the
documents in the same order. They run inside the scope's read-only `repeatable read`
transaction, as `service_role`, so the documents and the cursor are one moment. Every query is
filtered by the tenant (and the location where a row has one) of the device: never by anything a
request says.

What a device at the location sees of each thing:

- `MenuItem.price` and `tax_rate`: the location's price in effect today (the latest
  `effective_from` that applies); the tax rate is the price's, else the tenant's default.
  `station_id` and `is_available` are the location's (`menu_item_location`); since #1728 a mark
  "Por hoy" whose `sold_out_until` has passed on the server's clock (`app.now`, else `now()`)
  reads available, and `sold_out` says who marked it, when, and when it ends; the station only
  when it is an active station of this location; `modifier_group_ids` only the active groups, in
  the order they are asked (TM-289: what a fresh snapshot leaves out, a pull leaves out too).
  `has_recipe`: a confirmed recipe in effect today. `description` and `allergens` (#1544): the
  item's own, what a waiter tells a guest.
- `ModifierGroup.options[].ingredient_effects`: always empty. Recipe quantities are costing data
  a POS role may not read.
- `PosStaff.pin`: a verifier made for the asking device (`verifier_hash(its verifier key, the
  person's opened pin key)`). A person with no PIN, or whose sealed key does not open, has none.
  `staff_location.pin_lookup` is never read.
- Orders, shifts and cash movements: the documents `app.pos_*_document` build, as the push stores
  them.
"""

import logging
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any
from uuid import UUID

import psycopg
from pydantic import BaseModel, ValidationError

from mermia_api.pos.table_marks import table_hold, table_service
from mermia_api.server_secret import ServerSecrets
from tamal_contracts import catalog as c
from tamal_contracts import identity as i
from tamal_contracts import pin
from tamal_contracts.permissions import Role, pin_session_permissions
from tamal_contracts.pos import CashMovement, Order, Shift
from tamal_contracts.sync import PosSettings

log = logging.getLogger(__name__)

Conn = psycopg.Connection[Any]

# The ids asked for, numbered, so every reader answers in their order.
_IDS = "unnest(%(ids)s::uuid[]) with ordinality as x(id, n)"

_SETTINGS_DEFAULTS: dict[str, Any] = {
    "default_tax_rate": "0.16",
    "tip_presets_pct": [],
    "void_reasons": [],
    "discount_reasons": [],
    "cash_movement_reasons": [],
    "waste_reasons": [],
}
"""What a tenant whose settings were never saved answers (a fresh onboarding's), with a warning
in the log. IVA 16 % is provisional: ERMO is deciding the default. A line's `tax_rate` never
changes once sold, so a border-zone (8 %) tenant must have its settings saved before it sells, and
with empty pick lists a cashier cannot void or discount.
TODO: #305 onboarding saves the tenant's POS settings before any device pairs."""

_MENU_ITEM = f"""
select i.id, i.name, i.short_name, i.category_id, i.kind::text, pr.price_gross,
       coalesce(pr.tax_rate, (t.settings ->> 'default_tax_rate')::numeric, 0.16),
       st.id, i.sku, i.sort_order, i.is_active,
       coalesce(ml.is_available, true) or coalesce(ml.sold_out_until <= h.now_, false),
       exists (select 1 from public.recipe r
               where r.tenant_id = i.tenant_id and r.menu_item_id = i.id
                 and r.status = 'confirmed'
                 and (r.effective_from is null or r.effective_from <= h.today)
                 and (r.effective_to is null or r.effective_to >= h.today)),
       i.version,
       array(select g.id from public.menu_item_modifier_group mg
             join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
             where mg.tenant_id = i.tenant_id and mg.menu_item_id = i.id and g.is_active
             order by mg.sort_order, g.id),
       i.open_price, i.sold_by_weight, i.min_weight_kg, i.min_price,
       i.description, i.allergens,
       ml.availability_changed_at, ml.sold_out_until, ml.sold_out_by
from {_IDS}
join public.menu_item i on i.tenant_id = %(tenant)s and i.id = x.id
join public.tenant t on t.id = i.tenant_id
cross join (
  select app.business_today(%(location)s) as today,
         coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now()) as now_
) h
left join lateral (
  select p.price_gross, p.tax_rate from public.menu_item_price p
  where p.tenant_id = i.tenant_id and p.location_id = %(location)s and p.menu_item_id = i.id
    and p.effective_from <= h.today and (p.effective_to is null or p.effective_to >= h.today)
  order by p.effective_from desc, p.id desc limit 1
) pr on true
left join public.menu_item_location ml
  on ml.tenant_id = i.tenant_id and ml.location_id = %(location)s and ml.menu_item_id = i.id
left join public.prep_station st
  on st.tenant_id = i.tenant_id and st.id = ml.station_id and st.location_id = %(location)s
     and st.is_active
order by x.n"""


def menu_items(
    conn: Conn,
    tenant_id: UUID,
    location_id: UUID,
    ids: Sequence[UUID],
    *,
    unpriced: int | None = None,
) -> list[c.MenuItem]:
    """The items as a device at `location_id` sees them, in the order of `ids`. Also what the back
    office's `PATCH /v1/menu/items/{id}` answers (#462), read there as the account, under
    row-level security. `unpriced`: the `price` of an item with no price in effect there today
    (a snapshot lists only priced items, so it never needs one)."""
    if not ids:
        return []
    args = {"ids": list(ids), "tenant": tenant_id, "location": location_id}
    rows: list[tuple[Any, ...]] = conn.execute(_MENU_ITEM, args).fetchall()

    def price(found: Any) -> Any:
        return unpriced if found is None else found

    return [
        c.MenuItem(
            id=r[0], name=r[1], short_name=r[2], category_id=r[3], kind=c.MenuItemKind(r[4]),
            price=price(r[5]), tax_rate=r[6], station_id=r[7],
            sku=r[8], sort_order=r[9], is_active=r[10], is_available=r[11], has_recipe=r[12],
            version=r[13], modifier_group_ids=list(r[14]), open_price=r[15],
            sold_by_weight=r[16], min_weight_kg=r[17], min_price=r[18],
            description=r[19], allergens=list(r[20]),
            sold_out=None if r[11] else c.SoldOut(since=r[21], ends_at=r[22], by=r[23]),
        )
        for r in rows
    ]  # fmt: skip


@dataclass(frozen=True, slots=True)
class Reader:
    """Reads documents for one device: its tenant, its location and its verifier key."""

    conn: Conn
    tenant_id: UUID
    location_id: UUID
    verifier_key: bytes = field(repr=False)  # a device secret: never in a log or a dump
    secrets: ServerSecrets = field(repr=False)

    def _rows(self, sql: str, ids: Sequence[UUID]) -> list[tuple[Any, ...]]:
        if not ids:
            return []
        args = {"ids": list(ids), "tenant": self.tenant_id, "location": self.location_id}
        return self.conn.execute(sql, args).fetchall()

    # The place ----------------------------------------------------------------------------------

    def tenant(self) -> i.TenantRef:
        row = self.conn.execute(
            "select id, name from public.tenant where id = %s", (self.tenant_id,)
        ).fetchone()
        assert row is not None  # a paired device's tenant exists (a foreign key)
        return i.TenantRef(id=row[0], name=row[1])

    def location(self) -> i.Location:
        row = self.conn.execute(
            """select id, name, timezone, address, business_day_cutoff,
                      coalesce(closed_weekdays, '{}'), coalesce(receipt, '{}'), version,
                      quick_notes, seats_enabled, waiters_collect
               from public.location where tenant_id = %s and id = %s""",
            (self.tenant_id, self.location_id),
        ).fetchone()
        if row is None:
            raise psycopg.errors.NoDataFound("location not found in tenant")
        return i.Location(
            id=row[0], name=row[1], timezone=row[2], address=row[3],
            business_day_cutoff=row[4], closed_weekdays=list(row[5]),
            receipt=i.ReceiptHeader.model_validate(row[6]), version=row[7],
            quick_notes=list(row[8]), seats_enabled=row[9], waiters_collect=row[10],
        )  # fmt: skip

    def settings(self, min_app_version: str) -> PosSettings:
        row = self.conn.execute(
            "select coalesce(settings, '{}') from public.tenant where id = %s", (self.tenant_id,)
        ).fetchone()
        saved: dict[str, Any] = row[0] if row is not None else {}
        missing = [k for k in _SETTINGS_DEFAULTS if k not in saved]
        if missing:
            log.warning(
                "pos: tenant %s has no saved POS settings for %s; sending the defaults (IVA 16 %%, "
                "empty pick lists)",
                self.tenant_id,
                ", ".join(missing),
            )
        fields = {k: saved.get(k, default) for k, default in _SETTINGS_DEFAULTS.items()}
        # #1399: the location's terminals (never their percentage), ended ones too, oldest first.
        terminals: list[tuple[Any, ...]] = self.conn.execute(
            """select t.id, t.name, t.starts_on, t.ends_on from public.card_terminal t
               where t.tenant_id = %s and t.location_id = %s order by t.starts_on, t.id""",
            (self.tenant_id, self.location_id),
        ).fetchall()
        card_terminals = [
            {"id": r[0], "name": r[1], "starts_on": r[2], "ends_on": r[3]} for r in terminals
        ]
        return PosSettings.model_validate(
            {**fields, "card_terminals": card_terminals, "min_app_version": min_app_version}
        )

    # The catalog --------------------------------------------------------------------------------

    def menu_categories(self, ids: Sequence[UUID]) -> list[c.MenuCategory]:
        rows = self._rows(
            f"""select m.id, m.name, m.parent_id, m.sort_order, m.is_active, m.version
                from {_IDS} join public.menu_category m on m.tenant_id = %(tenant)s and m.id = x.id
                order by x.n""",
            ids,
        )
        return [
            c.MenuCategory(id=r[0], name=r[1], parent_id=r[2], sort_order=r[3], is_active=r[4],
                           version=r[5])
            for r in rows
        ]  # fmt: skip

    def menu_items(self, ids: Sequence[UUID]) -> list[c.MenuItem]:
        return menu_items(self.conn, self.tenant_id, self.location_id, ids)

    def modifier_groups(self, ids: Sequence[UUID]) -> list[c.ModifierGroup]:
        # TODO: #1732: a station per location for an option (a chain's other locations
        # read null today, so the option goes with the dish there).
        rows = self._rows(
            f"""select g.id, g.name, g.min_select, g.max_select, g.is_active, g.version,
                       coalesce((select jsonb_agg(jsonb_build_object(
                                   'id', o.id, 'name', o.name, 'price_delta', o.price_delta,
                                   'sort_order', o.sort_order, 'is_active', o.is_active,
                                   -- #1725: the option's own station, only at its location
                                   'station_id', (select s.id from public.prep_station s
                                                  where s.tenant_id = o.tenant_id
                                                    and s.id = o.station_id
                                                    and s.location_id = %(location)s
                                                    and s.is_active))
                                 order by o.sort_order, o.id)
                                 from public.modifier_option o
                                 where o.tenant_id = g.tenant_id and o.group_id = g.id), '[]')
                from {_IDS} join public.modifier_group g on g.tenant_id = %(tenant)s and g.id = x.id
                order by x.n""",
            ids,
        )
        return [
            c.ModifierGroup(
                id=r[0], name=r[1], min_select=r[2], max_select=r[3], is_active=r[4],
                version=r[5], options=[c.ModifierOption.model_validate(o) for o in r[6]],
            )
            for r in rows
        ]  # fmt: skip

    def areas(self, ids: Sequence[UUID]) -> list[c.Area]:
        rows = self._rows(
            f"""select a.id, a.location_id, a.name, a.sort_order, a.is_active, a.version
                from {_IDS} join public.dining_area a
                  on a.tenant_id = %(tenant)s and a.location_id = %(location)s and a.id = x.id
                order by x.n""",
            ids,
        )
        return [
            c.Area(id=r[0], location_id=r[1], name=r[2], sort_order=r[3], is_active=r[4],
                   version=r[5])
            for r in rows
        ]  # fmt: skip

    def tables(self, ids: Sequence[UUID]) -> list[c.Table]:
        rows = self._rows(
            f"""select t.id, t.area_id, t.label, t.seats, t.sort_order, t.is_active, t.version,
                       m.held, m.held_for, m.hold_name, m.hold_changed_at, m.hold_by,
                       m.out_of_service, m.service_changed_at, m.service_by
                from {_IDS} join public.dining_table t
                  on t.tenant_id = %(tenant)s and t.location_id = %(location)s and t.id = x.id
                left join public.pos_table_mark m on m.tenant_id = t.tenant_id and m.table_id = t.id
                order by x.n""",
            ids,
        )
        return [
            c.Table(id=r[0], area_id=r[1], label=r[2], seats=r[3], sort_order=r[4],
                    is_active=r[5], version=r[6], hold=table_hold(r[7:12]),
                    service=table_service(r[12:15]))
            for r in rows
        ]  # fmt: skip

    def stations(self, ids: Sequence[UUID]) -> list[c.Station]:
        rows = self._rows(
            f"""select s.id, s.location_id, s.name, s.kind::text, s.is_active, s.version
                from {_IDS} join public.prep_station s
                  on s.tenant_id = %(tenant)s and s.location_id = %(location)s and s.id = x.id
                order by x.n""",
            ids,
        )
        return [
            c.Station(id=r[0], location_id=r[1], name=r[2], kind=c.StationKind(r[3]),
                      is_active=r[4], version=r[5])
            for r in rows
        ]  # fmt: skip

    def staff(self, ids: Sequence[UUID]) -> list[i.PosStaff]:
        rows = self._rows(
            f"""select s.id, s.display_name, s.pos_role::text, s.is_active, s.pin_salt,
                       s.pin_key_sealed, s.pin_iterations, s.pin_digits
                from {_IDS} join public.staff s on s.tenant_id = %(tenant)s and s.id = x.id
                where s.pos_role is not null
                order by x.n""",
            ids,
        )
        people = []
        for r in rows:
            role = Role(r[2])
            people.append(
                i.PosStaff(
                    id=r[0],
                    display_name=r[1],
                    role=role,
                    # #648 (proposed): a person on the tablet is in by PIN, so the tablet gets
                    # what a PIN session holds (contract v0.32), never the account's list
                    permissions=pin_session_permissions(role),
                    is_active=r[3],
                    pin=self._verifier(r[0], r[4], r[5], r[6], r[7]),
                )
            )
        return people

    def _verifier(
        self,
        staff_id: UUID,
        salt: bytes | None,
        sealed: bytes | None,
        iterations: int | None,
        digits: int | None,
    ) -> i.PinVerifier | None:
        if salt is None or sealed is None or iterations is None or digits is None:
            return None  # no PIN set (the database keeps all four or none)
        key = self.secrets.open_pin_key(self.tenant_id, staff_id, bytes(sealed))
        if key is None:
            log.warning("pos: the sealed pin key of staff %s does not open", staff_id)
            return None
        return i.PinVerifier(
            digits=digits,
            iterations=iterations,
            salt_b64=pin.b64(bytes(salt)),
            hash_b64=pin.b64(pin.verifier_hash(self.verifier_key, key)),
        )

    # The documents ------------------------------------------------------------------------------

    def _documents[T: BaseModel](
        self, function: str, model: type[T], ids: Sequence[UUID]
    ) -> list[T]:
        rows = self._rows(
            f"select x.id, app.{function}(%(tenant)s, x.id)::text from {_IDS} order by x.n", ids
        )
        documents: list[T] = []
        for doc_id, text in rows:
            if text is None:
                continue
            try:
                documents.append(model.model_validate_json(text))
            except ValidationError:
                # Stored before a limit of contract section 4 existed (push_store.Stored.broken).
                # Left out, so one old document does not stop every device of the location.
                # TODO: surface these to a manager (the back office's flagged list).
                log.error("pos: stored %s %s is outside the contract", model.__name__, doc_id)
        return documents

    def orders(self, ids: Sequence[UUID]) -> list[Order]:
        return self._documents("pos_order_document", Order, ids)

    def shifts(self, ids: Sequence[UUID]) -> list[Shift]:
        return self._documents("pos_shift_document", Shift, ids)

    def cash_movements(self, ids: Sequence[UUID]) -> list[CashMovement]:
        return self._documents("pos_cash_movement_document", CashMovement, ids)
