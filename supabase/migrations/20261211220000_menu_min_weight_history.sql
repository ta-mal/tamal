-- #501 item 1 (proposed, the recommended default: the way #473 dated the default tax rate): the minimum
-- weight of an item sold by weight has a history.
--
-- A line rung on a tablet that was offline before the owner set or raised `min_weight_kg` was checked
-- against today's minimum when it reached the server, and held `price_changed` though it was correct.
--
-- 1. public.menu_item_min_weight_change: each change of an item's minimum (the value before, when),
--    written by a trigger on public.menu_item, the backend's only (no client reads or writes it).
-- 2. app.pos_push_menu_prices gives, for each business date asked, the minimum in effect that day: the
--    value before the first change made after that business date (the change's instant in the
--    location's business date, with its time zone and cutoff), else the current one.
--    Same columns as 20261211190000_menu_min_weight.sql, so the function is replaced in place.
--
-- A change starts with the business date it is made in, the whole day (as #473): a line of that same day
-- rung before the tablet pulled the new minimum is still held, and a person clears it.

-- 1. The history ------------------------------------------------------------------------------------------
create table public.menu_item_min_weight_change (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  menu_item_id uuid not null,
  changed_at timestamptz not null default clock_timestamp(),
  weight_before numeric(18, 6),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, menu_item_id) references public.menu_item (tenant_id, id) on delete restrict
);
create index menu_item_min_weight_change_item_idx
  on public.menu_item_min_weight_change (tenant_id, menu_item_id, changed_at);
select app.finish_table('public.menu_item_min_weight_change', 'backend');
-- In kilos (the unit of a by-weight line's quantity).
select app.tag('public.menu_item_min_weight_change', 'unit=quantity', array['weight_before']);

create function app.record_min_weight_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.menu_item_min_weight_change (tenant_id, menu_item_id, weight_before)
  values (new.tenant_id, new.id, old.min_weight_kg);
  return null;
end
$$;
revoke all on function app.record_min_weight_change() from public, anon, authenticated, service_role;
create trigger record_min_weight_change after update on public.menu_item
  for each row when (old.min_weight_kg is distinct from new.min_weight_kg)
  execute function app.record_min_weight_change();

-- 2. What the push compares with ----------------------------------------------------------------------------
create or replace function app.pos_push_menu_prices(p_device_id uuid, p_menu_items uuid[], p_days date[])
returns table (item_id uuid, on_day date, is_open boolean, price_gross bigint, group_ids uuid[],
               is_by_weight boolean, tax_rate numeric, min_weight_kg numeric)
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
           i.sold_by_weight, coalesce(pr.rate, x.rate),
           case when mh.found then mh.weight_before else i.min_weight_kg end
    from public.menu_item i
    cross join defaults x
    left join lateral (
      select p.price_gross as amount, p.tax_rate as rate from public.menu_item_price p
      where p.tenant_id = t and p.location_id = loc and p.menu_item_id = i.id
        and p.effective_from <= x.day and (p.effective_to is null or p.effective_to >= x.day)
      order by p.effective_from desc, p.id desc limit 1
    ) pr on true
    left join lateral (
      select true as found, h.weight_before from public.menu_item_min_weight_change h
      where h.tenant_id = t and h.menu_item_id = i.id
        and ((h.changed_at at time zone tz) - cutoff)::date > x.day
      order by h.changed_at, h.id limit 1
    ) mh on true
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc);
end
$$;
