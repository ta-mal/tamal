-- TM-195: the back office reads and writes payroll as an amount per period (`/v1/finance/payroll`), and the cost of a day is
-- computed from it (`app.daily_payroll`, for the income statement of TM-196). Tamal does not calculate payroll: it records what
-- was paid for a period.
--
-- Who may: the same as TM-193/194 (app.finance_actor: an ACCOUNT session whose role holds finance.read / finance.write, else 42501 =
-- 403; a location outside the caller's scope is P0002 = 404; one audit row per change).
--
-- An entry is an amount for the days period_start..period_end (both included), at most 31 days, with an optional area
-- (kitchen | floor | bar | admin; no area is the total). Payroll is what was paid, so a past period is allowed (no closed-month rule).
-- Overlap (under app.finance_lock): two entries of a location may not share a day if they have the same area or if EITHER has
-- no area. Breaking it is 23001 = 409 whose hint is the Spanish sentence naming the entry it clashes with by its dates. Periods
-- that touch (one ends the 7th, the next starts the 8th) do not overlap. A change re-checks it, leaving the row itself out.
-- app.daily_payroll(tenant, location, start, end): one row per day of the range with payroll, the sum of every entry spread over
-- the open days of its own period (app.spread_over_days of TM-194, the leftover centavos on the period's last open day).
--   Internal: not executable by any client role.
-- PATCH edits in place (dates, amount, area, note; version checked); DELETE is a hard delete; both write an audit row.

-- "del 1 al 7 de diciembre", "del 28 de noviembre al 3 de diciembre", "del 28 de diciembre de 2026 al 3 de enero de 2027"
create function app.payroll_dates_es(p_start date, p_end date) returns text
language sql immutable set search_path = ''
as $$
  with m (n, name) as (
    values (1, 'enero'), (2, 'febrero'), (3, 'marzo'), (4, 'abril'), (5, 'mayo'), (6, 'junio'), (7, 'julio'), (8, 'agosto'),
           (9, 'septiembre'), (10, 'octubre'), (11, 'noviembre'), (12, 'diciembre'))
  select case
    when p_start = p_end then 'del ' || extract(day from p_start) || ' de ' || (select name from m where n = extract(month from p_start))
    when date_trunc('month', p_start) = date_trunc('month', p_end)
      then 'del ' || extract(day from p_start) || ' al ' || extract(day from p_end) || ' de '
           || (select name from m where n = extract(month from p_end))
    when extract(year from p_start) = extract(year from p_end)
      then 'del ' || extract(day from p_start) || ' de ' || (select name from m where n = extract(month from p_start))
           || ' al ' || extract(day from p_end) || ' de ' || (select name from m where n = extract(month from p_end))
    else 'del ' || extract(day from p_start) || ' de ' || (select name from m where n = extract(month from p_start))
         || ' de ' || extract(year from p_start) || ' al ' || extract(day from p_end) || ' de '
         || (select name from m where n = extract(month from p_end)) || ' de ' || extract(year from p_end)
  end
$$;

create function app.daily_payroll(p_tenant uuid, p_location uuid, p_start date, p_end date)
returns table (day date, amount bigint)
language sql stable security definer set search_path = ''
as $$
  select s.day, sum(s.amount)::bigint
  from public.payroll_entry p
  cross join lateral app.spread_over_days(p.tenant_id, p.location_id, p.amount, p.period_start, p.period_end, p.period_start,
                                          p.period_end, 'open_days') s
  where p.tenant_id = p_tenant and p.location_id = p_location and p.period_start <= p_end and p.period_end >= p_start
    and s.day between p_start and p_end
  group by s.day
  order by s.day
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
create function app.read_payroll_entries(p_id uuid, p_after uuid, p_limit int)
returns table (id uuid, location_id uuid, period_start date, period_end date, amount bigint, area text, note text, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  return query
  select p.id, p.location_id, p.period_start, p.period_end, p.amount, p.area, p.note, p.version
  from public.payroll_entry p
  where p.tenant_id = w.tenant_id and (p_id is null or p.id = p_id) and p.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, p.location_id)
  order by p.id limit p_limit;
end
$$;

-- The same checks for a create and a change.
create function app.payroll_check(p_values jsonb, p_present text[]) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if 'amount' = any (p_present) and (jsonb_typeof(p_values -> 'amount') is distinct from 'number'
       or (p_values ->> 'amount')::numeric <> trunc((p_values ->> 'amount')::numeric)
       or (p_values ->> 'amount')::numeric <= 0 or (p_values ->> 'amount')::numeric > 1000000000000) then
    raise exception 'amount is a whole number of centavos above 0' using errcode = '22023', detail = 'amount';
  end if;
  if 'area' = any (p_present) and p_values ->> 'area' is not null and (p_values ->> 'area') not in ('kitchen', 'floor', 'bar', 'admin') then
    raise exception 'area is kitchen, floor, bar or admin' using errcode = '22023', detail = 'area';
  end if;
  if 'period_start' = any (p_present) and p_values ->> 'period_start' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'period_start is a date' using errcode = '22023', detail = 'period_start';
  end if;
  if 'period_end' = any (p_present) and p_values ->> 'period_end' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'period_end is a date' using errcode = '22023', detail = 'period_end';
  end if;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
  raise exception 'a field is not valid' using errcode = '22023';
end
$$;

-- The period and its overlap with the location's other entries (p_self is left out). Call it under finance_lock.
create function app.payroll_check_period(p_tenant uuid, p_location uuid, p_start date, p_end date, p_area text, p_self uuid)
returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  o public.payroll_entry;
begin
  if p_end < p_start then
    raise exception 'period_end is not before period_start' using errcode = '22023', detail = 'period_end';
  end if;
  if p_end - p_start + 1 > 31 then
    raise exception 'a period is at most 31 days' using errcode = '22023', detail = 'period_end',
      hint = 'Un periodo de nómina dura máximo 31 días.';
  end if;
  select * into o from public.payroll_entry x
  where x.tenant_id = p_tenant and x.location_id = p_location and x.id is distinct from p_self
    and x.period_start <= p_end and x.period_end >= p_start
    and (x.area is null or p_area is null or x.area = p_area)
  order by x.period_start, x.id limit 1;
  if found then
    raise exception 'payroll entry % overlaps these dates', o.id using errcode = '23001',
      hint = format('Ya hay una nómina %s (%s) que se encima con estas fechas.', app.payroll_dates_es(o.period_start, o.period_end),
                    case o.area when 'kitchen' then 'cocina' when 'floor' then 'piso' when 'bar' then 'barra'
                                when 'admin' then 'administración' else 'total' end);
  end if;
end
$$;

create function app.payroll_audit_values(p_p public.payroll_entry) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('location_id', p_p.location_id, 'period_start', p_p.period_start, 'period_end', p_p.period_end,
                            'amount', p_p.amount, 'area', p_p.area, 'note', p_p.note)
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
create function app.create_payroll_entry(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
  p public.payroll_entry;
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  if jsonb_typeof(kept -> 'location_id') is distinct from 'string' then
    raise exception 'a location is needed' using errcode = '22023', detail = 'location_id';
  end if;
  begin
    loc := (kept ->> 'location_id')::uuid;
  exception when invalid_text_representation then
    raise exception 'location_id is not an id' using errcode = '22023', detail = 'location_id';
  end;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  if jsonb_typeof(kept -> 'amount') is distinct from 'number' then
    raise exception 'an amount is needed' using errcode = '22023', detail = 'amount';
  end if;
  if jsonb_typeof(kept -> 'period_start') is distinct from 'string' then
    raise exception 'a start date is needed' using errcode = '22023', detail = 'period_start';
  end if;
  if jsonb_typeof(kept -> 'period_end') is distinct from 'string' then
    raise exception 'an end date is needed' using errcode = '22023', detail = 'period_end';
  end if;
  perform app.payroll_check(kept, array(select jsonb_object_keys(kept)));
  perform app.payroll_check_period(w.tenant_id, loc, (kept ->> 'period_start')::date, (kept ->> 'period_end')::date,
                                   kept ->> 'area', null);
  insert into public.payroll_entry (tenant_id, location_id, period_start, period_end, amount, area, note)
  values (w.tenant_id, loc, (kept ->> 'period_start')::date, (kept ->> 'period_end')::date, (kept ->> 'amount')::bigint,
          kept ->> 'area', app.inv_text(kept, 'note', 500))
  returning * into p;
  id := p.id;
  perform app.api_audit('payroll_entry.created', 'payroll_entry', p.id, null, app.payroll_audit_values(p), p_request_id);
end
$$;

-- p_changes: period_start, period_end, amount, area, note (area and note may be null: cleared). outcome: stale | same | changed.
create function app.update_payroll_entry(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  p public.payroll_entry;
  keys constant text[] := array['period_start', 'period_end', 'amount', 'area', 'note'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.finance_actor('finance.write');
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.finance_lock(w.tenant_id);
  select * into p from public.payroll_entry x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'payroll entry % not found', p_id using errcode = 'P0002';
  end if;
  version := p.version;
  if p_version is not null and p_version <> p.version then
    outcome := 'stale';
    return;
  end if;
  perform app.payroll_check(p_changes, array(select jsonb_object_keys(p_changes)));
  cur := app.payroll_audit_values(p) - 'location_id';
  nw := cur || p_changes;
  if p_changes ? 'note' then
    nw := nw || jsonb_build_object('note', to_jsonb(app.inv_text(p_changes, 'note', 500)));
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  perform app.payroll_check_period(w.tenant_id, p.location_id, (nw ->> 'period_start')::date, (nw ->> 'period_end')::date,
                                   nw ->> 'area', p.id);
  update public.payroll_entry x
  set period_start = (nw ->> 'period_start')::date, period_end = (nw ->> 'period_end')::date, amount = (nw ->> 'amount')::bigint,
      area = nw ->> 'area', note = nw ->> 'note'
  where x.id = p.id returning x.version into version;
  perform app.api_audit('payroll_entry.updated', 'payroll_entry', p.id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

create function app.delete_payroll_entry(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  p public.payroll_entry;
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  select * into p from public.payroll_entry x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'payroll entry % not found', p_id using errcode = 'P0002';
  end if;
  delete from public.payroll_entry x where x.id = p.id;
  changed := true;
  perform app.api_audit('payroll_entry.deleted', 'payroll_entry', p.id, app.payroll_audit_values(p), null, p_request_id);
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on function
  app.payroll_dates_es(date, date), app.daily_payroll(uuid, uuid, date, date), app.payroll_check(jsonb, text[]),
  app.payroll_check_period(uuid, uuid, date, date, text, uuid), app.payroll_audit_values(public.payroll_entry)
  from public, anon, authenticated, service_role;
revoke all on function
  app.read_payroll_entries(uuid, uuid, int), app.create_payroll_entry(jsonb, text),
  app.update_payroll_entry(uuid, jsonb, int, text), app.delete_payroll_entry(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.read_payroll_entries(uuid, uuid, int), app.create_payroll_entry(jsonb, text),
  app.update_payroll_entry(uuid, jsonb, int, text), app.delete_payroll_entry(uuid, text)
  to authenticated;
