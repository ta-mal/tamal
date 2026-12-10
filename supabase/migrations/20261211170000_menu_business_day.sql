-- #486. A menu price changed between midnight and the POS cutoff (05:00 by default) started on the new
-- calendar day at once, but the POS push prices that night's sales on the business day before (a sale
-- before the cutoff belongs to the day before). A tablet that rang the new price at 02:00 was held
-- `price_changed` and a person cleared it.
--
-- app.menu_business_day(location, at) is the location's business date for an instant: its local calendar
-- date, or the day before when the local time is before the location's business_day_cutoff, as
-- tamal_pos_core.business_date does. app.menu_set_place (migration 20261211150000) starts a new price or tax rate
-- on it, so a change made at 01:30 starts with the business day it was made in, the one the push reads.
-- Proposed, the recommended default (the issue's own fix); the dated-price start for pulls is still the open
-- question of pos-auth-pairing.md.
--
-- `app.today` (the test hook of app.business_today) still wins when set: it is a business date as is.
-- `app.now` is a second test hook: the instant to use when `p_at` is null, instead of now(). Neither is
-- ever set in production.

-- TODO: #496 add the tenant to the location lookup; a row that starts on the calendar day before the cutoff.
create function app.menu_business_day(p_place uuid, p_at timestamptz default null) returns date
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
  from public.location l where l.id = p_place;
  if not found then
    return app.business_today(p_place);
  end if;
  return case when local_at::time < cutoff then local_at::date - 1 else local_at::date end;
end
$$;

revoke all on function app.menu_business_day(uuid, timestamptz) from public, anon, authenticated, service_role;

create or replace function app.menu_set_place(
  p_tenant uuid, p_item uuid, p_place uuid, p_changes jsonb, out was jsonb, out now_is jsonb
)
language plpgsql security definer set search_path = ''
as $$
declare
  today date := app.menu_business_day(p_place);
  cur record;
  has_price boolean;
  station uuid;
  available boolean;
  new_price bigint;
  new_rate numeric;
  key text;
begin
  select p.id, p.price_gross, p.tax_rate, p.effective_from, p.effective_to into cur
  from public.menu_item_price p
  where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
    and p.effective_from <= today and (p.effective_to is null or p.effective_to >= today)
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
    if has_price and cur.effective_from = today then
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
