-- #1728 (proposed, recommended default "agotado-por-hoy", waiter loop r32; contract v0.168.0): a dish
-- marked agotado "Por hoy" is for sale again by itself at the start of the location's next business day.
--
-- 1. Two columns of menu_item_location: `sold_out_until`, the instant a mark "Por hoy" ends (the start of
--    the business day after the one of its `availability_changed_at`: the location's `business_day_cutoff`
--    in its time zone, the boundary the corte and app.business_today use); null while the dish is for sale
--    and for a mark "Hasta que lo quite" or one of the back office. `sold_out_by`, who marked it (null from
--    the back office). Nothing rewrites a row at the boundary and no job runs at night: a reader compares
--    `sold_out_until` with the server's clock (tamal_pos_core.availability.shown_available; the API's sync
--    documents read it with app.now, the test clock hook, else now()).
-- 2. app.sold_out_ends_at: the rule of tamal_pos_core.availability.sold_out_ends_at (shared vectors
--    packages/pos-core/tests/vectors/sold_out_day.json, run against this function by a db test).
-- 3. app.stamp_item_availability: a change of the value by anyone but app.pos_set_item_availability (the
--    back office) also clears both columns, so a back office mark lasts until someone puts the dish back.
-- 4. app.pos_set_item_availability gains `p_until` ('day_end', the default and what an older API sends,
--    or 'removed'), and #1671's `p_via` ('manager_pin' or 'pin_session') and `p_pin_session_id`, and
--    answers `sold_out_until` and `sold_out_by` too. At an equal clock sold out still wins, then
--    "Hasta que lo quite" over "Por hoy", then the greater person, so any order of arrival ends the same
--    (tamal_pos_core.availability.mark_stands). The audit row now says which way the mark came, `until`
--    and `ends_at`, and a change of `until` alone, or a new mark "Por hoy" with another end, writes one.
--    The old five-argument function is dropped (the new one answers more columns); its five-argument
--    calls resolve to the new one's defaults. An API still running the old code during the deploy
--    answers a mark with a 500 (it reads three columns of five); the tablet keeps it and sends it again.
-- 5. app.menu_set_place (as 20261212180000_menu_overnight_cut_day_row.sql) reads a dish whose mark
--    "Por hoy" ended as for sale, and its own "agotado" over a mark "Por hoy" (running or ended) clears
--    the end and the person and stamps the clock, so the back office's mark lasts until put back.
-- 6. app.pos_push_context also answers, of the dishes held agotado, those whose mark ends by itself with
--    that instant (rows of kind 'sold_out_until'), so a dish sent once the mark ended raises no
--    sold_out_sent. An API that does not know the kind yet skips it (TM-922).

alter table public.menu_item_location
  add column sold_out_until timestamptz,
  add column sold_out_by uuid,
  add constraint menu_item_location_sold_out_by_fkey
    foreign key (tenant_id, sold_out_by) references public.staff (tenant_id, id) on delete restrict;

-- The next business day's cutoff as an instant. A wall time the clocks skip (spring forward) or
-- show twice (fall back) takes the UTC offset in effect before the change, as Python's fold=0 and
-- the tablet's soldOutDay.ts do (Postgres's own `at time zone` takes the later one on fall back).
create function app.sold_out_ends_at(p_at timestamptz, p_timezone text, p_cutoff time)
returns timestamptz
language plpgsql immutable set search_path = ''
as $$
declare
  here timestamp := p_at at time zone p_timezone;
  wall timestamptz := ((case when here::time < p_cutoff then here::date else here::date + 1 end)
                       + p_cutoff) at time zone 'UTC';
  before_ interval;
  guess timestamptz;
  after_ interval;
  other timestamptz;
begin
  before_ := ((wall - interval '1 day') at time zone p_timezone)
             - ((wall - interval '1 day') at time zone 'UTC');
  guess := wall - before_;
  after_ := (guess at time zone p_timezone) - (guess at time zone 'UTC');
  if after_ = before_ then
    return guess;
  end if;
  other := wall - after_;
  if (other at time zone p_timezone) - (other at time zone 'UTC') = after_ then
    return other;
  end if;
  return guess; -- a skipped wall time
end
$$;

revoke all on function app.sold_out_ends_at(timestamptz, text, time) from public;
grant execute on function app.sold_out_ends_at(timestamptz, text, time) to service_role;

-- As 20261220100000_pos_item_availability.sql, plus the two columns cleared on a change of the value.
create or replace function app.stamp_item_availability() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.is_available is false and new.availability_changed_at is null then
      new.availability_changed_at := now();
    end if;
  elsif new.is_available is distinct from old.is_available then
    -- Always after the clock that stands (a device's may be up to 5 minutes ahead), so a back
    -- office change is never older than the mark it undoes and that mark's proof cannot be replayed.
    new.availability_changed_at :=
      greatest(now(), coalesce(old.availability_changed_at + interval '1 microsecond', now()));
    -- #1728: whoever changed the value without saying more (the back office) keeps the mark until
    -- someone puts the dish back; app.pos_set_item_availability writes its own right after.
    new.sold_out_until := null;
    new.sold_out_by := null;
  end if;
  return new;
end
$$;

drop function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid);

create function app.pos_set_item_availability(
  p_device_id uuid, p_item_id uuid, p_available boolean, p_changed_at timestamptz,
  p_authorized_by uuid, p_until text default 'day_end', p_via text default null,
  p_pin_session_id uuid default null,
  out is_available boolean, out changed_at timestamptz, out applied boolean,
  out sold_out_until timestamptz, out sold_out_by uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  tz text;
  cutoff time;
  held public.menu_item_location;
  at_ timestamptz;
  was boolean;
  held_kind int;
  in_kind int;
  held_by text;
  in_by text;
  ends timestamptz;
  by_ uuid;
begin
  if p_until is null or p_until not in ('day_end', 'removed') then
    raise exception 'until % is not day_end or removed', p_until using errcode = '22023';
  end if;
  if p_via is not null and p_via not in ('manager_pin', 'pin_session') then
    raise exception 'via % is not manager_pin or pin_session', p_via using errcode = '22023';
  end if;
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_authorized_by and s.is_active and s.pos_role is not null
      and 'pos.sold_out' = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not mark a dish at this location', p_authorized_by using errcode = '42501';
  end if;
  perform 1 from public.menu_item i
  where i.tenant_id = t and i.id = p_item_id and i.is_active and i.kind <> 'modifier'
    and (i.location_id is null or i.location_id = loc)
  for no key update;
  if not found then
    raise exception 'menu item % is not sold at this location', p_item_id using errcode = 'P0002';
  end if;

  -- A clock ahead of the server's is refused, never moved: a proof for a far date would
  -- otherwise be held at "now + 5 minutes" on every resend and beat each later mark.
  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'changed_at % is ahead of the server clock', p_changed_at using errcode = '22023';
  end if;
  at_ := p_changed_at;
  select * into held from public.menu_item_location l
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc
  for update;
  was := coalesce(held.is_available, true);
  -- The order of tamal_pos_core.availability.mark_stands: the clock, then back (0) < "Por hoy" (1)
  -- < "Hasta que lo quite" (2), then who marked it (a back mark names nobody). A held mark with no
  -- end lasts until put back (the back office's, and every mark before #1728).
  held_kind := case when was then 0 when held.sold_out_until is null then 2 else 1 end;
  in_kind := case when p_available then 0 when p_until = 'removed' then 2 else 1 end;
  held_by := case when was then '' else coalesce(held.sold_out_by::text, '') end;
  in_by := case when p_available then '' else coalesce(p_authorized_by::text, '') end;
  if held.availability_changed_at is not null
     and (at_ < held.availability_changed_at
          or (at_ = held.availability_changed_at
              and (in_kind < held_kind
                   or (in_kind = held_kind and in_by collate "C" < held_by collate "C")))) then
    is_available := was;
    changed_at := held.availability_changed_at;
    applied := false;
    sold_out_until := case when was then null else held.sold_out_until end;
    sold_out_by := case when was then null else held.sold_out_by end;
    return;
  end if;
  if held.availability_changed_at = at_ and in_kind = held_kind and in_by = held_by then
    is_available := was; -- sent twice: nothing to write, so no new version in every device's pull
    changed_at := at_;
    applied := true;
    sold_out_until := case when was then null else held.sold_out_until end;
    sold_out_by := case when was then null else held.sold_out_by end;
    return;
  end if;

  if not p_available and p_until = 'day_end' then
    select app.sold_out_ends_at(at_, l.timezone, l.business_day_cutoff) into ends
    from public.location l where l.tenant_id = t and l.id = loc;
  end if;
  by_ := case when p_available then null else p_authorized_by end;
  -- The trigger stamps a change of the value at the server's clock (and clears the two columns);
  -- the second write puts the device's own clock and the mark's end and person over it (the value
  -- is unchanged then, so nothing stamps it again).
  insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available)
  values (t, loc, p_item_id, p_available)
  on conflict (tenant_id, menu_item_id, location_id)
    do update set is_available = excluded.is_available;
  update public.menu_item_location l
  set availability_changed_at = at_, sold_out_until = ends, sold_out_by = by_
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc;

  -- A new mark "Por hoy" of another day (the held one ended) is a mark of its own: audited too.
  if was is distinct from p_available or held_kind is distinct from in_kind
     or ends is distinct from (case when was then null else held.sold_out_until end) then
    insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
    values (t, 'system', 'pos', 'menu_item.availability_set', 'menu_item', p_item_id,
            jsonb_build_object('location_id', loc, 'is_available', was,
                               'changed_at', held.availability_changed_at,
                               'ends_at', case when was then null else held.sold_out_until end),
            jsonb_build_object('location_id', loc, 'is_available', p_available, 'changed_at', at_,
                               'authorized_by', p_authorized_by, 'device_id', p_device_id,
                               'until', case when p_available then null else p_until end,
                               'ends_at', ends, 'via', p_via, 'pin_session_id', p_pin_session_id));
  end if;
  is_available := p_available;
  changed_at := at_;
  applied := true;
  sold_out_until := ends;
  sold_out_by := by_;
end
$$;

revoke all on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid, text, text, uuid)
  from public;
grant execute on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid, text, text, uuid)
  to service_role;

-- As 20261226170000_pos_sold_out_sent.sql, plus the 'sold_out_until' rows at the end.
create or replace function app.pos_push_context(
  p_device_id uuid, p_menu_items uuid[], p_from timestamptz, p_to timestamptz
) returns table (kind text, id uuid, value text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'menu_item', i.id, null::text
    from public.menu_item i
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc)
    union all
    select 'staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'former_staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and not s.is_active and s.pos_role is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin', s.id, encode(s.pin_key_sealed, 'base64')
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null and s.pin_key_sealed is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin_session', ps.id, app.pos_pin_session_document(t, ps.id)::text
    from public.pos_pin_session ps
    where ps.tenant_id = t and ps.device_id = p_device_id
      and ps.started_at >= p_from and ps.started_at <= p_to
    union all
    select 'table', dt.id, null::text
    from public.dining_table dt
    where dt.tenant_id = t and dt.location_id = loc
    union all
    -- #1626: the instant as ISO 8601 with its offset, whatever the session's time zone.
    select 'sold_out', ml.menu_item_id, to_jsonb(ml.availability_changed_at) #>> '{}'
    from public.menu_item_location ml
    where ml.tenant_id = t and ml.location_id = loc and ml.menu_item_id = any (p_menu_items)
      and not ml.is_available
    union all
    -- #1728: when a mark "Por hoy" of those ends by itself.
    select 'sold_out_until', ml.menu_item_id, to_jsonb(ml.sold_out_until) #>> '{}'
    from public.menu_item_location ml
    where ml.tenant_id = t and ml.location_id = loc and ml.menu_item_id = any (p_menu_items)
      and not ml.is_available and ml.sold_out_until is not null;
end
$$;

-- As 20261212180000_menu_overnight_cut_day_row.sql, plus (marked #1728): a dish whose mark "Por hoy"
-- ended reads as for sale, and the back office's "agotado" over a mark "Por hoy" (running or ended)
-- clears its end and person and stamps the clock, so it lasts until someone puts the dish back.
create or replace function app.menu_set_place(
  p_tenant uuid, p_item uuid, p_place uuid, p_changes jsonb, out was jsonb, out now_is jsonb
)
language plpgsql security definer set search_path = ''
as $$
declare
  today date := app.menu_business_day(p_tenant, p_place);
  calendar date := app.menu_calendar_day(p_tenant, p_place);
  cur record;
  day_id uuid;
  day_price bigint;
  day_rate numeric;
  has_price boolean;
  overnight boolean := false;
  priced boolean := false;
  dropped jsonb;
  cut_before jsonb;
  cut_after jsonb;
  station uuid;
  available boolean;
  stored boolean;
  ends_held timestamptz;
  kept boolean;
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
    select p.id, p.price_gross, p.tax_rate into day_id, day_price, day_rate
    from public.menu_item_price p
    where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
      and p.effective_from <= today and (p.effective_to is null or p.effective_to >= today)
    order by p.effective_from desc, p.id desc limit 1
    for update;
  end if;
  -- #1728: a mark "Por hoy" that ended reads as for sale (the sync documents' clock: app.now, else now())
  select ml.station_id,
         ml.is_available or coalesce(
           ml.sold_out_until <= coalesce(nullif(current_setting('app.now', true), '')::timestamptz, now()),
           false),
         ml.is_available,
         case when not ml.is_available then ml.sold_out_until end
    into station, available, stored, ends_held
  from public.menu_item_location ml
  where ml.tenant_id = p_tenant and ml.location_id = p_place and ml.menu_item_id = p_item
  for update; -- #1728: a device's mark waits, so the end read here is the one cleared below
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
    -- every other row the delete below removes goes with it, except the business day's own row (its price is
    -- the audit's "before"): record them, with where each one ended
    select coalesce(jsonb_agg(jsonb_build_object('price', p.price_gross, 'tax_rate', p.tax_rate,
                                                 'from', p.effective_from, 'to', p.effective_to)
                              order by p.effective_from, p.id), '[]') into dropped
    from public.menu_item_price p
    where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
      and p.id <> cur.id and p.id is distinct from day_id
      and p.effective_from >= today and p.effective_from <= cur.effective_from;
    if dropped <> '[]' then
      was := was || jsonb_build_object('dropped', dropped);
      now_is := now_is || jsonb_build_object('dropped', null);
    end if;
    -- a row that runs past the calendar day's row loses the days after it: an older row is cut to the day before
    -- the business day (see the update below); the business day's own row, when it starts on the business day,
    -- is deleted (the delete below) and so shows `null` after. Record both.
    if cur.effective_to is not null then
      select coalesce(jsonb_agg(jsonb_build_object('price', p.price_gross, 'tax_rate', p.tax_rate,
                                                   'from', p.effective_from, 'to', p.effective_to)
                                order by p.effective_from, p.id), '[]'),
             coalesce(jsonb_agg(case when p.effective_from < today
                                     then jsonb_build_object('from', p.effective_from, 'to', today - 1) end
                                order by p.effective_from, p.id), '[]')
        into cut_before, cut_after
      from public.menu_item_price p
      where p.tenant_id = p_tenant and p.location_id = p_place and p.menu_item_id = p_item
        and p.id <> cur.id
        and ((p.effective_from < today and p.effective_to > cur.effective_to)
             -- the business day's own row, deleted by the edit: no end date runs past too
             or (p.id is not distinct from day_id and p.effective_from >= today
                 and (p.effective_to is null or p.effective_to > cur.effective_to)));
      if cut_before <> '[]' then
        was := was || jsonb_build_object('cut', cut_before);
        now_is := now_is || jsonb_build_object('cut', cut_after);
      end if;
    end if;
  end if;
  -- #1728: "agotado" over a mark "Por hoy" makes it the back office's own, until put back; over a
  -- running one the value does not change, so the end that goes is what the audit shows
  kept := p_changes ? 'is_available' and (p_changes ->> 'is_available')::boolean is false
          and ends_held is not null;
  if kept and not now_is ? 'is_available' then
    was := was || jsonb_build_object('sold_out_until', ends_held);
    now_is := now_is || jsonb_build_object('sold_out_until', null);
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
  if now_is ? 'station_id' or now_is ? 'is_available' or kept then
    if now_is ? 'station_id' then
      station := (now_is ->> 'station_id')::uuid;
    end if;
    -- #1728: an edit that does not change the value writes the stored one back (an ended mark
    -- "Por hoy" stays as it is: read as for sale, its clock and end untouched)
    available := case when now_is ? 'is_available' then (now_is ->> 'is_available')::boolean
                      else coalesce(stored, true) end;
    insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id, is_available)
    values (p_tenant, p_place, p_item, station, available)
    on conflict (tenant_id, menu_item_id, location_id)
      do update set station_id = excluded.station_id, is_available = excluded.is_available;
    if kept then
      -- the value stayed false, so the trigger did not stamp it: after the clock that stands, as it would
      update public.menu_item_location l
      set sold_out_until = null, sold_out_by = null,
          availability_changed_at = greatest(
            now(), coalesce(l.availability_changed_at + interval '1 microsecond', now()))
      where l.tenant_id = p_tenant and l.location_id = p_place and l.menu_item_id = p_item;
    end if;
  end if;
end
$$;
