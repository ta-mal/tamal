-- #496, leftovers of the review of #495 (migration 20261211180000).
--
-- 1. Between midnight and the POS cutoff a price row that already starts on the calendar day (an
--    agent-approved price from apply_menu_item_price, or a row the old code wrote if the deploy lands
--    overnight) was skipped by app.menu_set_place, which only read rows that start on or before the business
--    day (yesterday). An owner's 01:30 edit then made a row that the 05:00 row replaced, tablets pulled the
--    newer row at once and their sales were held `price_changed`. Now that row is the current one: the edit
--    changes it in place and starts it with the business day, ends the row before it the day before, and
--    drops a row that only covered the business day itself (it is replaced by the edit).
-- 2. The location lookup of the business day names the tenant, and a location that is not found is an
--    error (P0002), not another location's time zone. So the function takes the tenant first.
--
-- `app.today` (the test hook of app.business_today) still wins when set; `app.now` is the instant to use when
-- `p_at` is null. Neither is ever set in production.

drop function app.menu_business_day(uuid, timestamptz);

create function app.menu_business_day(p_tenant uuid, p_place uuid, p_at timestamptz default null)
returns date
language plpgsql stable set search_path = ''
as $$
declare
  local_at timestamp;
  cutoff time;
  hook constant text := nullif(current_setting('app.today', true), '');
  instant constant timestamptz :=
    coalesce(p_at, nullif(current_setting('app.now', true), '')::timestamptz, now());
begin
  if hook is not null then
    return hook::date;
  end if;
  select (instant at time zone l.timezone), l.business_day_cutoff into local_at, cutoff
  from public.location l where l.tenant_id = p_tenant and l.id = p_place;
  if not found then
    raise exception 'location % not found', p_place using errcode = 'P0002';
  end if;
  return case when local_at::time < cutoff then local_at::date - 1 else local_at::date end;
end
$$;

-- The location's local calendar date for an instant: the business day, or the day after it between
-- midnight and the cutoff.
create function app.menu_calendar_day(p_tenant uuid, p_place uuid, p_at timestamptz default null)
returns date
language plpgsql stable set search_path = ''
as $$
declare
  local_at timestamp;
  hook constant text := nullif(current_setting('app.today', true), '');
  instant constant timestamptz :=
    coalesce(p_at, nullif(current_setting('app.now', true), '')::timestamptz, now());
begin
  if hook is not null then
    return hook::date;
  end if;
  select (instant at time zone l.timezone) into local_at
  from public.location l where l.tenant_id = p_tenant and l.id = p_place;
  if not found then
    raise exception 'location % not found', p_place using errcode = 'P0002';
  end if;
  return local_at::date;
end
$$;

revoke all on function app.menu_business_day(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;
revoke all on function app.menu_calendar_day(uuid, uuid, timestamptz) from public, anon, authenticated, service_role;

-- TODO: #507 the audit's "before" overnight is the calendar-day row's price; an equal price changes nothing.
create or replace function app.menu_set_place(
  p_tenant uuid, p_item uuid, p_place uuid, p_changes jsonb, out was jsonb, out now_is jsonb
)
language plpgsql security definer set search_path = ''
as $$
declare
  today date := app.menu_business_day(p_tenant, p_place);
  calendar date := app.menu_calendar_day(p_tenant, p_place);
  cur record;
  has_price boolean;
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
  select ml.station_id, ml.is_available into station, available
  from public.menu_item_location ml
  where ml.tenant_id = p_tenant and ml.location_id = p_place and ml.menu_item_id = p_item;
  available := coalesce(available, true);

  was := jsonb_build_object(
    'price', case when has_price then cur.price_gross end,
    'tax_rate', case when has_price then cur.tax_rate end,
    'station_id', station, 'is_available', available);
  now_is := was;
  foreach key in array array['price', 'tax_rate', 'station_id', 'is_available'] loop
    if p_changes ? key then
      now_is := jsonb_set(now_is, array[key], case when key = 'tax_rate' and p_changes ->> key is not null
                                                   then to_jsonb((p_changes ->> key)::numeric)
                                                   else p_changes -> key end);
    end if;
  end loop;
  -- keep only what changes
  was := (select coalesce(jsonb_object_agg(k, was -> k), '{}') from jsonb_object_keys(was) k
          where (was -> k) is distinct from (now_is -> k));
  now_is := (select coalesce(jsonb_object_agg(k, now_is -> k), '{}') from jsonb_object_keys(now_is) k
             where was ? k);
  if now_is = '{}' then
    return;
  end if;

  if now_is ? 'price' or now_is ? 'tax_rate' then
    new_price := coalesce((p_changes ->> 'price')::bigint, case when has_price then cur.price_gross end);
    if new_price is null then
      raise exception 'menu item % has no price at location % to keep', p_item, p_place
        using errcode = '22023', detail = 'price';
    end if;
    new_rate := case when p_changes ? 'tax_rate' then (p_changes ->> 'tax_rate')::numeric
                     when has_price then cur.tax_rate end;
    if has_price and cur.effective_from > today then
      -- starts on the calendar day, past the business day the push prices on: the edit takes its place
      -- from the business day on
      delete from public.menu_item_price p
      where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
        and p.id <> cur.id and p.effective_from >= today and p.effective_from < cur.effective_from;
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
