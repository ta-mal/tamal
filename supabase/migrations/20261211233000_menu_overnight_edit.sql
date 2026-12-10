-- #507, leftovers of the review of #505 (migration 20261211200000_menu_business_day_followups.sql).
--
-- Between midnight and the POS cutoff a price row may already start on the calendar day; since #496 it is the
-- current one, and an owner's edit takes its place from the business day on. Two things were off:
-- 1. The audit's "before" was that calendar-day row's price, not the business day's price the edit really
--    replaces (business day 12-09 went from 39000 to 42000, the audit said 40000 to 42000), and the calendar
--    day's row it replaces was not recorded. Now "before" is the price and rate in effect on the business day
--    (the push prices that night's sales on it), and the calendar day's row is recorded as `upcoming`
--    (price, tax rate, start) before and null after.
-- 2. An owner who entered exactly the calendar day's price got "same": nothing changed, the business day kept
--    its older price, and a tablet that had pulled the newer row stayed held `price_changed`. Now an overnight
--    edit is a change when a price or rate it names differs from the business day's row or the calendar
--    day's (proposed, the recommended default: the row moves to the business day, the reading #507
--    suggested); one equal to both changes nothing.
-- Also (review): another row that starts on the same calendar day is dropped with the one the edit moves, and
-- the business day's row is locked while it is read.
-- Outside the overnight case nothing changes.

create or replace function app.menu_set_place(
  p_tenant uuid, p_item uuid, p_place uuid, p_changes jsonb, out was jsonb, out now_is jsonb
)
language plpgsql security definer set search_path = ''
as $$
declare
  today date := app.menu_business_day(p_tenant, p_place);
  calendar date := app.menu_calendar_day(p_tenant, p_place);
  cur record;
  day_price bigint;
  day_rate numeric;
  has_price boolean;
  overnight boolean := false;
  priced boolean := false;
  station uuid;
  available boolean;
  new_price bigint;
  new_rate numeric;
  key text;
begin
  -- the current row: the latest one that has started, the calendar day's own included
  select p.id, p.price_gross, p.tax_rate, p.effective_from, p.effective_to into cur
  from public.menu_item_price p
  where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
    and p.effective_from <= calendar and (p.effective_to is null or p.effective_to >= today)
  order by p.effective_from desc, p.id desc limit 1
  for update;
  has_price := found;
  if has_price and cur.effective_from > today then
    -- overnight: the row starts on the calendar day; the business day is priced on the row in effect on it
    overnight := true;
    -- (none: both stay null)
    select p.price_gross, p.tax_rate into day_price, day_rate
    from public.menu_item_price p
    where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
      and p.effective_from <= today and (p.effective_to is null or p.effective_to >= today)
    order by p.effective_from desc, p.id desc limit 1
    for update;
  end if;
  select ml.station_id, ml.is_available into station, available
  from public.menu_item_location ml
  where ml.tenant_id = p_tenant and ml.location_id = p_place and ml.menu_item_id = p_item;
  available := coalesce(available, true);

  new_price := coalesce((p_changes ->> 'price')::bigint, case when has_price then cur.price_gross end);
  new_rate := case when p_changes ? 'tax_rate' then (p_changes ->> 'tax_rate')::numeric
                   when has_price then cur.tax_rate end;
  -- overnight, the edit changes the prices only when a value it names differs from the business day's row or
  -- the calendar day's (a client that echoes an unchanged price or rate changes nothing)
  priced := overnight and (
    (p_changes ? 'price' and (new_price is distinct from day_price or new_price is distinct from cur.price_gross))
    or (p_changes ? 'tax_rate' and (new_rate is distinct from day_rate or new_rate is distinct from cur.tax_rate)));
  was := jsonb_build_object(
    'price', case when overnight then day_price when has_price then cur.price_gross end,
    'tax_rate', case when overnight then day_rate when has_price then cur.tax_rate end,
    'station_id', station, 'is_available', available);
  now_is := was;
  foreach key in array array['price', 'tax_rate', 'station_id', 'is_available'] loop
    if p_changes ? key then
      now_is := jsonb_set(now_is, array[key], case when key = 'tax_rate' and p_changes ->> key is not null
                                                   then to_jsonb((p_changes ->> key)::numeric)
                                                   else p_changes -> key end);
    end if;
  end loop;
  if priced then
    -- the business day ends up with the edit over the calendar day's row (a rate-only edit brings that row's
    -- price with it, as since #496)
    now_is := now_is || jsonb_build_object('price', new_price, 'tax_rate', new_rate);
  end if;
  -- keep only what changes
  was := (select coalesce(jsonb_object_agg(k, was -> k), '{}') from jsonb_object_keys(was) k
          where (was -> k) is distinct from (now_is -> k));
  now_is := (select coalesce(jsonb_object_agg(k, now_is -> k), '{}') from jsonb_object_keys(now_is) k
             where was ? k);
  if priced then
    -- the calendar day's row is replaced from the business day on: record it
    was := was || jsonb_build_object('upcoming', jsonb_build_object(
      'price', cur.price_gross, 'tax_rate', cur.tax_rate, 'from', cur.effective_from));
    now_is := now_is || jsonb_build_object('upcoming', null);
  end if;
  if now_is = '{}' then
    return;
  end if;

  if now_is ? 'price' or now_is ? 'tax_rate' or now_is ? 'upcoming' then
    if new_price is null then
      raise exception 'menu item % has no price at location % to keep', p_item, p_place
        using errcode = '22023', detail = 'price';
    end if;
    if overnight then
      -- starts on the calendar day, past the business day the push prices on: the edit takes its place
      -- from the business day on (another row that starts on the same calendar day goes too, or it would come
      -- back at the cutoff unrecorded)
      delete from public.menu_item_price p
      where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
        and p.id <> cur.id and p.effective_from >= today and p.effective_from <= cur.effective_from;
      update public.menu_item_price p set effective_to = today - 1
      where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
        and p.id <> cur.id and p.effective_from < today and p.effective_to >= today;
      update public.menu_item_price p
      set price_gross = new_price, tax_rate = new_rate, effective_from = today
      where p.tenant_id = p_tenant and p.id = cur.id;
    elsif has_price and cur.effective_from = today then
      update public.menu_item_price p set price_gross = new_price, tax_rate = new_rate
      where p.tenant_id = p_tenant and p.id = cur.id;
    else
      if has_price then
        update public.menu_item_price p set effective_to = today - 1
        where p.tenant_id = p_tenant and p.id = cur.id;
      end if;
      insert into public.menu_item_price
        (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from, effective_to)
      values (p_tenant, p_place, p_item, new_price, new_rate, today,
              case when has_price then cur.effective_to end);
    end if;
  end if;
  if now_is ? 'station_id' or now_is ? 'is_available' then
    if now_is ? 'station_id' then
      station := (now_is ->> 'station_id')::uuid;
    end if;
    if now_is ? 'is_available' then
      available := (now_is ->> 'is_available')::boolean;
    end if;
    insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id, is_available)
    values (p_tenant, p_place, p_item, station, available)
    on conflict (tenant_id, menu_item_id, location_id)
      do update set station_id = excluded.station_id, is_available = excluded.is_available;
  end if;
end
$$;
