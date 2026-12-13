-- #462: the leftovers of #310's price-change hold (contract v0.18).
--
-- #310 (20261210200000_pos_price_changed_hold.sql) added the "open price" mark, but only the mock had
-- a route to set it, and an item sold by the kilo (a fractional quantity) was held every time unless
-- marked open price, which turns its price check off.
--
-- 1. `menu_item.sold_by_weight` (proposed, the recommended default; ERMO had not answered): the item's
--    price is per kilo, a POS line of it may have any quantity, and its price per kilo is still
--    checked (tamal_pos_core.prices).
-- 2. app.pos_push_menu_prices also says whether each item is sold by weight and its tax rate that day
--    (the snapshot's: the price row's, else the tenant's default), and app.pos_push_option_prices
--    whether each option is archived: a new line at another tax rate, or with an archived option,
--    raises `price_changed` (proposed by ERMO's agent, #462 items 4 and 5). A new default tax rate
--    puts every menu item in the devices' next pull, so they sell at the rate the push checks.
-- 3. app.set_menu_item_marks: the real API's `PATCH /v1/menu/items/{id}` sets the two marks. A
--    back-office write on an account session: an owner, admin or manager (`catalog.write`), never a
--    PIN session and never the WhatsApp agent's tools (any agent tool for it goes through
--    `propose_change`). The API writes the audit row (`menu_item.marked`).

-- 1. The mark ------------------------------------------------------------------------------------------
alter table public.menu_item add column sold_by_weight boolean not null default false;
comment on column public.menu_item.sold_by_weight is
  'Se vende por peso (#462): price per kilo, a POS line of any quantity; its price is still checked.';

-- 2. What the push compares with -------------------------------------------------------------------------
-- As 20261210200000_pos_price_changed_hold.sql part 3, plus `is_by_weight` and `tax_rate` (with the
-- rule of mermia_api.pos.documents: the price row's rate, else the tenant's default, else 0.16). The
-- return types change, so the functions are dropped and made again with the same grants.
drop function app.pos_push_menu_prices(uuid, uuid[], date[]);
create function app.pos_push_menu_prices(p_device_id uuid, p_menu_items uuid[], p_days date[])
returns table (item_id uuid, on_day date, is_open boolean, price_gross bigint, group_ids uuid[],
               is_by_weight boolean, tax_rate numeric)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  tenant_rate numeric;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  select coalesce((tn.settings ->> 'default_tax_rate')::numeric, 0.16) into tenant_rate
  from public.tenant tn where tn.id = t;
  return query
    select i.id, x.day, i.open_price, pr.amount::bigint,
           array(select g.id from public.menu_item_modifier_group mg
                 join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
                 where mg.tenant_id = t and mg.menu_item_id = i.id and g.is_active),
           i.sold_by_weight, coalesce(pr.rate, tenant_rate)
    from public.menu_item i
    cross join unnest(p_days) x(day)
    left join lateral (
      select p.price_gross as amount, p.tax_rate as rate from public.menu_item_price p
      where p.tenant_id = t and p.location_id = loc and p.menu_item_id = i.id
        and p.effective_from <= x.day and (p.effective_to is null or p.effective_to >= x.day)
      order by p.effective_from desc, p.id desc limit 1
    ) pr on true
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc);
end
$$;

-- A tablet's `MenuItem.tax_rate` falls back to the tenant's default when the price row has none, but a
-- change of tenant.settings records only the settings (20261202100000_pos_tables.sql part 5), so its
-- next pull would keep the old rate and every new line would then be held. A change of
-- `default_tax_rate` also records every menu item of the tenant, so each device's next pull carries
-- them with the new rate. (An order of an earlier day pushed after the change is still checked against
-- the new default: a person clears it; see docs/decisions/pos-sync.md.)
-- TODO: #470 a dated history of the default rate, and measure the rows one change writes.
create function app.sync_tax_default_changed() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.record_sync_change(new.id, null, 'menu_item', i.id)
  from public.menu_item i
  where i.tenant_id = new.id and i.kind <> 'modifier'
  order by i.id;
  return null;
end
$$;
-- Only when the rate a device would sell at changes (as the snapshot reads it, 0.16 when unset):
-- writing "0.16" where nothing was set, or "0.160" over "0.16", changes no item.
create trigger sync_tax_default_changed after update on public.tenant
  for each row when (coalesce((old.settings ->> 'default_tax_rate')::numeric, 0.16)
                     is distinct from coalesce((new.settings ->> 'default_tax_rate')::numeric, 0.16))
  execute function app.sync_tax_default_changed();

-- As 20261210200000_pos_price_changed_hold.sql part 3, plus `is_active`: archived options are still
-- read (an option keeps its price), and the push holds a new line that takes one.
drop function app.pos_push_option_prices(uuid, uuid[]);
create function app.pos_push_option_prices(p_device_id uuid, p_options uuid[])
returns table (option_id uuid, price_delta bigint, group_id uuid, max_select int, is_active boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
begin
  select d.tenant_id into t from app.pos_push_device(p_device_id) d;
  return query
    select o.id, o.price_delta::bigint, o.group_id, g.max_select, o.is_active from public.modifier_option o
    join public.modifier_group g on g.tenant_id = o.tenant_id and g.id = o.group_id
    where o.tenant_id = t and o.id = any (p_options);
end
$$;

revoke all on function
  app.pos_push_menu_prices(uuid, uuid[], date[]), app.pos_push_option_prices(uuid, uuid[])
  from public, anon, authenticated;
grant execute on function
  app.pos_push_menu_prices(uuid, uuid[], date[]), app.pos_push_option_prices(uuid, uuid[])
  to service_role;

-- 3. The write -----------------------------------------------------------------------------------------
-- The account of the request's claims (app.api_caller), on an account session, with catalog.write both
-- in its claims and in its membership (as app.revoke_device): a refusal is 42501 (403). The item is a
-- menu item (not an imported modifier) of the tenant, at a location in the membership's scope or of
-- every location; anything else is P0002 (404, the tenancy rule). An item of every location changes
-- what every location's sales are checked against, so its marks need a scope over every location of
-- the tenant (proposed by ERMO's agent): else 42501.
-- `p_version`, when given, must be the item's version: else nothing changes (`outcome` 'stale', the
-- API's 409 version_conflict). A null mark leaves it as it is. `outcome` 'same' when nothing changed
-- (no audit row), 'changed' otherwise; `version` is the item's version after the call. The update
-- reaches every location's devices in their next pull (the sync_catalog trigger).
create function app.set_menu_item_marks(
  p_item_id uuid, p_open_price boolean, p_sold_by_weight boolean, p_version int,
  out outcome text, out was_open_price boolean, out was_sold_by_weight boolean,
  out open_price boolean, out sold_by_weight boolean, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
  member_all boolean;
  member_locations uuid[];
  item public.menu_item;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('catalog.write') then
    raise exception 'catalog.write on an account session is needed to change a menu item' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'catalog.write' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not change the menu', c.user_id using errcode = '42501';
  end if;

  select * into item from public.menu_item i
  where i.tenant_id = c.tenant_id and i.id = p_item_id and i.kind <> 'modifier'
    and app.can_see_location(i.location_id)
    and (i.location_id is null or member_all or coalesce(i.location_id = any (member_locations), false))
  for no key update;
  if not found then
    raise exception 'menu item % not found', p_item_id using errcode = 'P0002';
  end if;
  if item.location_id is null and not member_all and exists (
       select 1 from public.location l
       where l.tenant_id = c.tenant_id and not coalesce(l.id = any (member_locations), false)) then
    raise exception 'menu item % is sold at locations outside the scope of user %', p_item_id, c.user_id
      using errcode = '42501';
  end if;

  was_open_price := item.open_price;
  was_sold_by_weight := item.sold_by_weight;
  open_price := item.open_price;
  sold_by_weight := item.sold_by_weight;
  version := item.version;
  if p_version is not null and p_version <> item.version then
    outcome := 'stale';
    return;
  end if;
  if coalesce(p_open_price, item.open_price) = item.open_price
     and coalesce(p_sold_by_weight, item.sold_by_weight) = item.sold_by_weight then
    outcome := 'same';
    return;
  end if;
  update public.menu_item i
  set open_price = coalesce(p_open_price, i.open_price),
      sold_by_weight = coalesce(p_sold_by_weight, i.sold_by_weight)
  where i.tenant_id = c.tenant_id and i.id = p_item_id
  returning i.open_price, i.sold_by_weight, i.version into open_price, sold_by_weight, version;
  outcome := 'changed';
end
$$;
revoke all on function app.set_menu_item_marks(uuid, boolean, boolean, int) from public, anon, service_role;
grant execute on function app.set_menu_item_marks(uuid, boolean, boolean, int) to authenticated;
