-- #310: a POS line charged at another price than the menu's is held for review (contract v0.16).
--
-- ERMO decided on 2026-12-10 ("Flag any change", docs/decisions/pos-sync.md): any POS line charged
-- at a price different from the menu price holds its sale for a manager's review, through the held
-- sales flow that exists (#312, #349: the review list, clear, `sales.review`, and a manager never
-- clears a hold of an order they took part in). A menu item priced daily (market fish, the daily
-- special) carries an "open price" mark, and its lines never do.
--
-- The push (tamal_pos_core.prices) raises the order flag `price_changed` when a line it has not
-- received before is not at the menu price in effect at the location on the order's business date
-- (or there is none), has a fractional quantity, or has an option off the catalog (another
-- `price_delta` or group, a group the item does not offer, a money-off option taken more than once,
-- more money-off options of a group than its max_select).
-- The flag stays on the order until a person clears the hold: a later menu change never clears it.
--
-- 1. `menu_item.open_price`: the mark. Default false; whoever may change the menu sets it.
-- 2. `price_changed` is a flag the database accepts (app.sync_flags), it holds the order's sales facts
--    (app.pos_sales_hold, after identity_unverified), and its gap reason is `held: price_changed`.
-- 3. What the push reads to compare: the menu price per item and business date, with the same rule
--    the snapshot uses (mermia_api.pos.documents: the location's row in effect that day, the latest
--    `effective_from` first, then the highest id) with the modifier groups it offers, and each
--    option's catalog `price_delta`, group and the group's `max_select`.

-- 1. The mark ------------------------------------------------------------------------------------------
alter table public.menu_item add column open_price boolean not null default false;
comment on column public.menu_item.open_price is
  'Precio abierto (#310): priced when sold. A POS line of it at any price raises no price_changed.';

-- 2. The flag, the hold and the gap reason ------------------------------------------------------------
-- As 20261202100000_pos_tables.sql part 6, plus price_changed (tamal_contracts.pos.SyncFlag, v0.16).
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed']
$$;

-- As 20261208200000_pos_sales_facts.sql, plus price_changed after identity_unverified, the order of
-- tamal_contracts.sales_review.HoldCause.
create or replace function app.pos_sales_hold(p_tenant_id uuid, p_order_id uuid) returns text[]
language sql stable set search_path = ''
as $$
  select array(select h.f from unnest(array['permission_missing', 'sync_conflict', 'identity_unverified',
                                            'price_changed'])
                 with ordinality h(f, n) where h.f = any (o.flags) order by h.n)
         || case when o.merged_into_order_id is not null and app.pos_order_live(o.tenant_id, o.id)
              then array['merged_into'] else '{}'::text[] end
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id
$$;

-- As 20261208210000_pos_merged_away_voids.sql, plus `held: price_changed`.
alter table public.pos_sales_gap drop constraint pos_sales_gap_reason;
alter table public.pos_sales_gap add constraint pos_sales_gap_reason
  check (reason in ('refused', 'out_of_window', 'out_of_bounds', 'unknown_item', 'payments_differ',
                    'merged_away', 'before cut-over', 'held: permission_missing', 'held: sync_conflict',
                    'held: identity_unverified', 'held: price_changed', 'held: merged_into'));

-- 3. What the push compares with ------------------------------------------------------------------------
-- The menu price of each item the push names on each business date asked, at the pushing device's
-- location: one row per item the push context knows (app.pos_push_context: active, not a modifier, of
-- the location or of every location) and day, `price_gross` null when no row is in effect that day.
-- The device is checked first, whatever the push names (an unknown or un-paired one: P0002).
-- `group_ids`: the active modifier groups the item offers, as the snapshot lists them.
create function app.pos_push_menu_prices(p_device_id uuid, p_menu_items uuid[], p_days date[])
returns table (item_id uuid, on_day date, is_open boolean, price_gross bigint, group_ids uuid[])
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select i.id, x.day, i.open_price, pr.amount::bigint,
           array(select g.id from public.menu_item_modifier_group mg
                 join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
                 where mg.tenant_id = t and mg.menu_item_id = i.id and g.is_active)
    from public.menu_item i
    cross join unnest(p_days) x(day)
    left join lateral (
      select p.price_gross as amount from public.menu_item_price p
      where p.tenant_id = t and p.location_id = loc and p.menu_item_id = i.id
        and p.effective_from <= x.day and (p.effective_to is null or p.effective_to >= x.day)
      order by p.effective_from desc, p.id desc limit 1
    ) pr on true
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc);
end
$$;

-- Each option the push names, of the device's tenant, with its catalog price_delta, its group and
-- the group's max_select (archived ones too: an option keeps its price).
create function app.pos_push_option_prices(p_device_id uuid, p_options uuid[])
returns table (option_id uuid, price_delta bigint, group_id uuid, max_select int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
begin
  select d.tenant_id into t from app.pos_push_device(p_device_id) d;
  return query
    select o.id, o.price_delta::bigint, o.group_id, g.max_select from public.modifier_option o
    join public.modifier_group g on g.tenant_id = o.tenant_id and g.id = o.group_id
    where o.tenant_id = t and o.id = any (p_options);
end
$$;

-- Who may run what: the backend only, as the other push functions (20261205090000_pos_push_apply.sql).
revoke all on function
  app.pos_push_menu_prices(uuid, uuid[], date[]), app.pos_push_option_prices(uuid, uuid[])
  from public, anon, authenticated;
grant execute on function
  app.pos_push_menu_prices(uuid, uuid[], date[]), app.pos_push_option_prices(uuid, uuid[])
  to service_role;
