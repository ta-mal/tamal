-- TM-194: the back office reads and writes fixed monthly costs (`/v1/finance/recurring-expenses`), and the cost of a day is
-- computed from them (`app.daily_fixed_cost`, for the income statement of TM-196).
--
-- Who may: the same as TM-193 (app.finance_actor: an ACCOUNT session whose role holds finance.read / finance.write, else 42501 =
-- 403; a location outside the caller's scope is P0002 = 404; one audit row per change).
--
-- Spreading (app.spread_over_days, generic: payroll, TM-195, reuses it). A PERIOD (a month, a Monday-to-Sunday week, a 14-day block)
-- has an amount; it is charged to the days it covers:
--   open_days: the days of the period whose ISO weekday (1 = Monday) is not in location.closed_weekdays (a holiday is an open
--   day); calendar_days: every day. A period with no open day (cannot happen: a location never closes all seven) falls back
--   to every day.
--   Every covered day but the last gets the amount it has when the period is not cut: floor(amount / open days of the WHOLE
--   period). The last covered day gets the rest of the covered total, so the covered days add up to it.
--   Covered in full the covered total is the amount (the leftover centavos land on the period's last open day).
--   Covered in part (starts_on / ends_on cut the period) the covered total is round(amount x covered open days / open days of
--   the period), HALF UP (a half centavo goes up). So ending a cost mid-period changes only the last covered day (by the
--   rounding) and the days before it stay as they were. A closed day has no row (it is 0). A period cut to no open day
--   charges nothing.
-- app.daily_fixed_cost(tenant, location, start, end): one row per (day, category) of every recurring expense active in the range.
--   monthly = the calendar month; weekly = Monday to Sunday; biweekly = 14-day blocks counted from starts_on.
--   Internal: not executable by any client role.
--
-- POST: a starts_on before the first day of the current business month is 22023 (field starts_on, "No se pueden cambiar meses cerrados").
-- PATCH. Closed months are never rewritten: a closed month is any month before the location's current business month (today =
--   app.menu_business_day).
--   A change of amount takes effect from `applies_from` (the business day today when it is not sent; no new amount, no
--   `applies_from`: 22023):
--   a row that has not started (starts_on is today or later) changes in place (an applies_from after its start splits it);
--   a started row ends the day before and a NEW row (same name, category, period, proration; version 1) starts that day with
--   the amount, so the month splits in two, each part prorated. The answer is the new row. For a started row applies_from must
--   be after starts_on and not before the first day of the current month ("No se pueden cambiar meses cerrados"), else 22023.
--   A biweekly row splits only at a block start of the old one (starts_on + 14k; 22023 names the next one), so the cadence holds.
--   A name or category sent with it is the new row's; ends_on (null clears it) is the new row's end. `applies_from` outside the
--   row's range is 22023. Name, category and ends_on without an amount change are edited in place (a reclassification changes
--   no total); an ends_on that would add or remove a day before the current month's first day - 1 is 22023.
-- DELETE: a row that has not started (starts_on is today or later) is deleted; one that has started ends the day before today,
--   so it stops charging from today (the days before yesterday keep their amount; yesterday's may move by the rounding).
-- List: by default the rows with no end or an end of today or later (at the location's business day); include_inactive also gives
--   the ended ones.

-- The contract's Name is up to 120 characters (the column said 80).
alter table public.recurring_expense
  drop constraint recurring_expense_name_check,
  add constraint recurring_expense_name_check check (char_length(name) <= 120);

-- ---------------------------------------------------------------------------------------------------------------------------
-- The days of a period an amount is spread over, and how much each gets. p_from / p_to cut the period (starts_on / ends_on).
create function app.spread_over_days(
  p_tenant uuid, p_location uuid, p_amount bigint, p_period_start date, p_period_end date, p_from date, p_to date,
  p_proration text
) returns table (day date, amount bigint)
language sql stable security definer set search_path = ''
as $$
  with closed as (
    select coalesce((select l.closed_weekdays from public.location l where l.tenant_id = p_tenant and l.id = p_location),
                    '{}') as weekdays
  ),
  raw as (
    select p_period_start + g.i as d,
           p_proration = 'calendar_days'
             or not ((select weekdays from closed) @> array[extract(isodow from p_period_start + g.i)::smallint]) as is_open
    from generate_series(0, p_period_end - p_period_start) g (i)
  ),
  eff as (select r.d, r.is_open or not bool_or(r.is_open) over () as is_open from raw r),
  whole as (select count(*) filter (where e.is_open) as n from eff e),
  covered as (
    select e.d, row_number() over (order by e.d) as rn, count(*) over () as c
    from eff e where e.is_open and e.d between p_from and p_to
  ),
  total as (
    -- half up: floor((2 x amount x covered + open) / (2 x open))
    select (2 * p_amount * (select max(c) from covered) + (select n from whole)) / (2 * (select n from whole)) as t
  )
  select c.d, case when c.rn < c.c then (p_amount / w.n) else t.t - (c.c - 1) * (p_amount / w.n) end
  from covered c, total t, whole w
  order by c.d
$$;

create function app.daily_fixed_cost(p_tenant uuid, p_location uuid, p_start date, p_end date)
returns table (day date, category_id uuid, amount bigint)
language sql stable security definer set search_path = ''
as $$
  select s.day, r.category_id, sum(s.amount)::bigint
  from public.recurring_expense r
  cross join lateral (
    select p.ps, p.pe from (
      select case r.period
               when 'monthly' then date_trunc('month', g.d)::date
               when 'weekly' then date_trunc('week', g.d)::date
               else r.starts_on + (14 * ((g.d::date - r.starts_on) / 14)) end as ps,
             case r.period
               when 'monthly' then (date_trunc('month', g.d) + interval '1 month - 1 day')::date
               when 'weekly' then (date_trunc('week', g.d) + interval '6 days')::date
               else r.starts_on + (14 * ((g.d::date - r.starts_on) / 14)) + 13 end as pe
      from generate_series(greatest(r.starts_on, p_start), least(coalesce(r.ends_on, p_end), p_end), interval '1 day') g (d)
    ) p group by p.ps, p.pe
  ) per
  cross join lateral app.spread_over_days(r.tenant_id, r.location_id, r.amount, per.ps, per.pe, r.starts_on,
                                          coalesce(r.ends_on, per.pe), r.proration) s
  where r.tenant_id = p_tenant and r.location_id = p_location and r.starts_on <= p_end
    and (r.ends_on is null or r.ends_on >= p_start) and s.day between p_start and p_end
  group by s.day, r.category_id
  order by s.day, r.category_id
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- Read (finance.read). A row with no end, or an end of today or later at its location, is active.
create function app.read_recurring_expenses(p_id uuid, p_after uuid, p_include_inactive boolean, p_limit int)
returns table (id uuid, location_id uuid, category_id uuid, name text, amount bigint, period text, proration text,
               starts_on date, ends_on date, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  return query
  select r.id, r.location_id, r.category_id, r.name, r.amount, r.period::text, r.proration, r.starts_on, r.ends_on, r.version
  from public.recurring_expense r
  where r.tenant_id = w.tenant_id and (p_id is null or r.id = p_id) and r.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, r.location_id)
    and (p_include_inactive or p_id is not null or r.ends_on is null
         or r.ends_on >= app.menu_business_day(w.tenant_id, r.location_id))
  order by r.id limit p_limit;
end
$$;

-- The same checks for a create and a change; a date is a date.
create function app.recurring_check(p_tenant uuid, p_values jsonb, p_present text[]) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if 'category_id' = any (p_present) and not exists (
       select 1 from public.expense_category c
       where c.tenant_id = p_tenant and c.id = (p_values ->> 'category_id')::uuid and c.is_active) then
    raise exception 'no such active category' using errcode = '22023', detail = 'category_id';
  end if;
  if 'amount' = any (p_present) and (jsonb_typeof(p_values -> 'amount') is distinct from 'number'
       or (p_values ->> 'amount')::numeric <> trunc((p_values ->> 'amount')::numeric)
       or (p_values ->> 'amount')::numeric <= 0 or (p_values ->> 'amount')::numeric > 1000000000000) then
    raise exception 'amount is a whole number of centavos above 0' using errcode = '22023', detail = 'amount';
  end if;
  if 'period' = any (p_present) and (p_values ->> 'period') not in ('weekly', 'biweekly', 'monthly') then
    raise exception 'period is weekly, biweekly or monthly' using errcode = '22023', detail = 'period';
  end if;
  if 'proration' = any (p_present) and (p_values ->> 'proration') not in ('open_days', 'calendar_days') then
    raise exception 'proration is open_days or calendar_days' using errcode = '22023', detail = 'proration';
  end if;
  if 'starts_on' = any (p_present) and p_values ->> 'starts_on' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'starts_on is a date' using errcode = '22023', detail = 'starts_on';
  end if;
  if 'applies_from' = any (p_present) and p_values ->> 'applies_from' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'applies_from is a date' using errcode = '22023', detail = 'applies_from';
  end if;
  if 'ends_on' = any (p_present) and p_values ->> 'ends_on' is not null and p_values ->> 'ends_on' !~ '^\d{4}-\d{2}-\d{2}$' then
    raise exception 'ends_on is a date' using errcode = '22023', detail = 'ends_on';
  end if;
exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
  raise exception 'a field is not valid' using errcode = '22023';
end
$$;

create function app.recurring_audit_values(p_r public.recurring_expense) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_build_object('location_id', p_r.location_id, 'category_id', p_r.category_id, 'name', p_r.name,
                            'amount', p_r.amount, 'period', p_r.period, 'proration', p_r.proration,
                            'starts_on', p_r.starts_on, 'ends_on', p_r.ends_on)
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
create function app.create_recurring_expense(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  loc uuid;
  r public.recurring_expense;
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
  if jsonb_typeof(kept -> 'category_id') is distinct from 'string' then
    raise exception 'a category is needed' using errcode = '22023', detail = 'category_id';
  end if;
  if jsonb_typeof(kept -> 'amount') is distinct from 'number' then
    raise exception 'an amount is needed' using errcode = '22023', detail = 'amount';
  end if;
  if jsonb_typeof(kept -> 'starts_on') is distinct from 'string' then
    raise exception 'a start date is needed' using errcode = '22023', detail = 'starts_on';
  end if;
  perform app.recurring_check(w.tenant_id, kept, array(select jsonb_object_keys(kept)));
  if (kept ->> 'ends_on')::date < (kept ->> 'starts_on')::date then
    raise exception 'ends_on is not before starts_on' using errcode = '22023', detail = 'ends_on';
  end if;
  if (kept ->> 'starts_on')::date < date_trunc('month', app.menu_business_day(w.tenant_id, loc))::date then
    raise exception 'starts_on is in a closed month' using errcode = '22023', detail = 'starts_on',
      hint = 'No se pueden cambiar meses cerrados.';
  end if;
  insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, proration, starts_on, ends_on)
  values (w.tenant_id, loc, (kept ->> 'category_id')::uuid, app.floor_name(kept, 'name', 120), (kept ->> 'amount')::bigint,
          coalesce(kept ->> 'period', 'monthly')::app.recurring_period, coalesce(kept ->> 'proration', 'open_days'),
          (kept ->> 'starts_on')::date, (kept ->> 'ends_on')::date)
  returning * into r;
  id := r.id;
  perform app.api_audit('recurring_expense.created', 'recurring_expense', r.id, null, app.recurring_audit_values(r), p_request_id);
end
$$;

-- p_changes: name, category_id, amount, applies_from, ends_on. outcome: stale | same | changed; id is the row to answer with
-- (the NEW row when the amount changed from a later day).
create function app.update_recurring_expense(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int, out id uuid
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  r public.recurring_expense;
  n public.recurring_expense;
  keys constant text[] := array['name', 'category_id', 'amount', 'applies_from', 'ends_on'];
  key text;
  today date;
  month_start date;
  started boolean;
  explicit boolean := p_changes ? 'applies_from';
  from_day date;
  new_amount bigint;
  new_name text;
  new_cat uuid;
  new_ends date;
  next_block date;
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
  select * into r from public.recurring_expense x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'recurring expense % not found', p_id using errcode = 'P0002';
  end if;
  id := r.id;
  version := r.version;
  if p_version is not null and p_version <> r.version then
    outcome := 'stale';
    return;
  end if;
  perform app.recurring_check(w.tenant_id, p_changes,
    array(select k from jsonb_object_keys(p_changes) k
          where not (k = 'category_id' and (p_changes ->> k)::uuid is not distinct from r.category_id)));
  today := app.menu_business_day(w.tenant_id, r.location_id);
  month_start := date_trunc('month', today)::date;
  started := r.starts_on < today;
  new_name := case when p_changes ? 'name' then app.floor_name(p_changes, 'name', 120) else r.name end;
  new_cat := coalesce((p_changes ->> 'category_id')::uuid, r.category_id);
  new_amount := coalesce((p_changes ->> 'amount')::bigint, r.amount);
  new_ends := case when p_changes ? 'ends_on' then (p_changes ->> 'ends_on')::date else r.ends_on end;
  if new_ends < r.starts_on then
    raise exception 'ends_on is not before starts_on' using errcode = '22023', detail = 'ends_on';
  end if;
  -- an end date moves the days between the old end and the new one: none of them may be in a closed month
  if started and new_ends is distinct from r.ends_on
     and least(coalesce(r.ends_on, 'infinity'), coalesce(new_ends, 'infinity')) < month_start - 1 then
    raise exception 'ends_on would change a closed month' using errcode = '22023', detail = 'ends_on',
      hint = 'No se pueden cambiar meses cerrados.';
  end if;
  if explicit and new_amount = r.amount then
    raise exception 'applies_from goes with a new amount' using errcode = '22023', detail = 'applies_from',
      hint = 'La fecha de inicio del cambio solo se usa junto con un monto nuevo.';
  end if;

  if new_amount <> r.amount then
    from_day := coalesce((p_changes ->> 'applies_from')::date, today);
    if explicit and (from_day < r.starts_on or from_day > coalesce(r.ends_on, 'infinity')) then
      raise exception 'applies_from is outside the days of this cost' using errcode = '22023', detail = 'applies_from',
        hint = 'La fecha debe estar dentro de los días de este costo.';
    end if;
    if from_day > coalesce(r.ends_on, 'infinity') then
      raise exception 'this cost has ended' using errcode = '22023', detail = 'applies_from',
        hint = 'Este costo ya terminó.';
    end if;
    if started and from_day < month_start then
      raise exception 'applies_from is in a closed month' using errcode = '22023', detail = 'applies_from',
        hint = 'No se pueden cambiar meses cerrados.';
    end if;
    if started and from_day <= r.starts_on then
      raise exception 'applies_from must be after the start of a started cost' using errcode = '22023', detail = 'applies_from',
        hint = 'El cambio debe empezar después del inicio del costo.';
    end if;
    if from_day > r.starts_on then
      if r.period = 'biweekly' and (from_day - r.starts_on) % 14 <> 0 then
        next_block := r.starts_on + 14 * (((from_day - r.starts_on) + 13) / 14);
        raise exception 'a biweekly cost changes at the start of a 14-day block: %', next_block
          using errcode = '22023', detail = 'applies_from',
                hint = format('En un costo quincenal el cambio empieza al inicio de un bloque de 14 días: usa %s.', next_block);
      end if;
      if new_ends < from_day then
        raise exception 'ends_on is before applies_from' using errcode = '22023', detail = 'ends_on';
      end if;
      -- the old row stops the day before; the new one carries on from the day
      update public.recurring_expense x set ends_on = from_day - 1 where x.id = r.id;
      insert into public.recurring_expense (tenant_id, location_id, category_id, name, amount, period, proration, starts_on, ends_on)
      values (r.tenant_id, r.location_id, new_cat, new_name, new_amount, r.period, r.proration, from_day, new_ends)
      returning * into n;
      perform app.api_audit('recurring_expense.updated', 'recurring_expense', r.id,
                            jsonb_build_object('ends_on', r.ends_on), jsonb_build_object('ends_on', from_day - 1), p_request_id);
      perform app.api_audit('recurring_expense.created', 'recurring_expense', n.id, null,
                            app.recurring_audit_values(n) || jsonb_build_object('split_from', r.id), p_request_id);
      id := n.id;
      version := n.version;
      outcome := 'changed';
      return;
    end if;
  end if;

  -- in place: a row that has not started, or a name, category or end date
  cur := jsonb_build_object('name', r.name, 'category_id', r.category_id, 'amount', r.amount, 'ends_on', r.ends_on);
  nw := jsonb_build_object('name', new_name, 'category_id', new_cat, 'amount', new_amount, 'ends_on', new_ends);
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  update public.recurring_expense x set name = new_name, category_id = new_cat, amount = new_amount, ends_on = new_ends
  where x.id = r.id returning x.version into version;
  perform app.api_audit('recurring_expense.updated', 'recurring_expense', r.id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

create function app.delete_recurring_expense(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  r public.recurring_expense;
  today date;
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  select * into r from public.recurring_expense x
  where x.tenant_id = w.tenant_id and x.id = p_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, x.location_id)
  for update;
  if not found then
    raise exception 'recurring expense % not found', p_id using errcode = 'P0002';
  end if;
  today := app.menu_business_day(w.tenant_id, r.location_id);
  changed := true;
  if r.starts_on >= today then
    delete from public.recurring_expense x where x.id = r.id;
    perform app.api_audit('recurring_expense.deleted', 'recurring_expense', r.id, app.recurring_audit_values(r), null, p_request_id);
  elsif r.ends_on is null or r.ends_on >= today then
    update public.recurring_expense x set ends_on = today - 1 where x.id = r.id;
    perform app.api_audit('recurring_expense.ended', 'recurring_expense', r.id,
                          jsonb_build_object('ends_on', r.ends_on), jsonb_build_object('ends_on', today - 1), p_request_id);
  end if;
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on function
  app.spread_over_days(uuid, uuid, bigint, date, date, date, date, text), app.daily_fixed_cost(uuid, uuid, date, date),
  app.recurring_check(uuid, jsonb, text[]), app.recurring_audit_values(public.recurring_expense)
  from public, anon, authenticated, service_role;
revoke all on function
  app.read_recurring_expenses(uuid, uuid, boolean, int), app.create_recurring_expense(jsonb, text),
  app.update_recurring_expense(uuid, jsonb, int, text), app.delete_recurring_expense(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.read_recurring_expenses(uuid, uuid, boolean, int), app.create_recurring_expense(jsonb, text),
  app.update_recurring_expense(uuid, jsonb, int, text), app.delete_recurring_expense(uuid, text)
  to authenticated;
