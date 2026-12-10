-- #473 (proposed, the recommended default: the issue's option A): a change of the tenant's default
-- tax rate no longer holds the correct sales of the days before it.
--
-- The push checks a new POS line's `tax_rate` against the menu's rate (the price row's, else the
-- tenant's `default_tax_rate`). The default had no history, so an order of an earlier business date
-- pushed after a change (a tablet that was offline) was checked against the new default and held
-- `price_changed`, though it was sold at the rate of its day.
--
-- 1. public.tenant_tax_rate_change: each change of the default (the rate before and after, when),
--    written by a trigger on public.tenant, the backend's only (no client reads or writes it).
-- 2. app.pos_push_menu_prices gives, for each business date asked, the default in effect that day at
--    the device's location: the rate before the first change made after that business date (the
--    change's instant in the location's business date, with its time zone and cutoff), else today's.
--    The price row's own rate still comes first.
--
-- A change starts with the business date it is made in, the whole day: an order of that same day sold
-- before the tablet pulled the new rate is still held (the issue's case 2, option B, not done), and a
-- person clears it. tamal_pos_core.prices accepts, for a line received on another business date than
-- its order's (#463), the rate of the day received, or its order's day's when that is not lower (a
-- lower one could be a backdated order booking less IVA, and is held as a price is).

-- 1. The history ------------------------------------------------------------------------------------------
create table public.tenant_tax_rate_change (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  changed_at timestamptz not null default clock_timestamp(),
  rate_before numeric(5,4) not null,
  rate_after numeric(5,4) not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id)
);
create index tenant_tax_rate_change_tenant_idx on public.tenant_tax_rate_change (tenant_id, changed_at);
select app.finish_table('public.tenant_tax_rate_change', 'backend');
select app.tag('public.tenant_tax_rate_change', 'unit=fraction', array['rate_before', 'rate_after']);

-- Written on every change of the rate a device would sell at (as the snapshot reads it, 0.16 when
-- unset), the same rule as the trigger sync_tax_default_changed: "0.160" over "0.16" is no change.
create function app.record_tax_default_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.tenant_tax_rate_change (tenant_id, rate_before, rate_after)
  values (new.id, coalesce((old.settings ->> 'default_tax_rate')::numeric, 0.16),
          coalesce((new.settings ->> 'default_tax_rate')::numeric, 0.16));
  return null;
end
$$;
revoke all on function app.record_tax_default_change() from public, anon, authenticated, service_role;
create trigger record_tax_default_change after update on public.tenant
  for each row when (coalesce((old.settings ->> 'default_tax_rate')::numeric, 0.16)
                     is distinct from coalesce((new.settings ->> 'default_tax_rate')::numeric, 0.16))
  execute function app.record_tax_default_change();

-- 2. What the push compares with ----------------------------------------------------------------------------
-- As 20261210235900_menu_item_marks.sql part 2, with the default of each day asked.
create or replace function app.pos_push_menu_prices(p_device_id uuid, p_menu_items uuid[], p_days date[])
returns table (item_id uuid, on_day date, is_open boolean, price_gross bigint, group_ids uuid[],
               is_by_weight boolean, tax_rate numeric)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  tz text;
  cutoff interval;
  tenant_rate numeric;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  select l.timezone, l.business_day_cutoff::interval into tz, cutoff
  from public.location l where l.tenant_id = t and l.id = loc;
  select coalesce((tn.settings ->> 'default_tax_rate')::numeric, 0.16) into tenant_rate
  from public.tenant tn where tn.id = t;
  return query
    with defaults as (
      select x.day,
             coalesce((select h.rate_before from public.tenant_tax_rate_change h
                       where h.tenant_id = t and ((h.changed_at at time zone tz) - cutoff)::date > x.day
                       order by h.changed_at, h.id limit 1),
                      tenant_rate) as rate
      from unnest(p_days) x(day)
    )
    select i.id, x.day, i.open_price, pr.amount::bigint,
           array(select g.id from public.menu_item_modifier_group mg
                 join public.modifier_group g on g.tenant_id = mg.tenant_id and g.id = mg.group_id
                 where mg.tenant_id = t and mg.menu_item_id = i.id and g.is_active),
           i.sold_by_weight, coalesce(pr.rate, x.rate)
    from public.menu_item i
    cross join defaults x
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
