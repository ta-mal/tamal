-- TM-394: the sales readers say which days are being re-counted, not only that days are missing.
--
-- Since TM-314 (20261209200000_pos_cutover_batches.sql section 8) a day still being re-counted after
-- a move of a location's Tamal start date is left out of every sales reader and counted as a missing
-- day ("Faltan datos de N de M días del periodo."). That is honest but vague: the owner cannot tell
-- the days are being re-counted, not lost. Now a reader whose answer flags missing days also flags
-- `recounting` when some of them are being re-counted:
--
--   "Estoy recalculando las ventas [de <locations> ]del 10 al 12 de octubre por el cambio de fecha de
--    inicio de Tamal; estas cifras pueden cambiar."
--
-- The locations are named, each with its own days, when the answer covers more than one. The days are
-- the first and last day of the period being re-counted, worded as
-- tamal_contracts.sales_review.days_es words them.
--
-- Where: app.rpc_ok, the one way every reader answers, adds the flag to a period answer (`r` given)
-- that already flags `missing_days`. The re-counted days with sales are always missing days (owed,
-- not covered: section 8 of 20261209200000), so this reaches get_sales_summary, compare_locations,
-- get_top_dishes, get_sales_breakdown, get_cancellations, get_food_cost_pct and
-- get_menu_engineering, and never the readers that pass `r` for something other than sales days
-- (get_dish_margin's cost date, get_cost_alerts' price window), which never flag missing days.
-- compare_locations keeps its `recounting_locations` line (the locations with no figure at all) and
-- also gets this one, which gives every re-counting location's days, those with a figure too.
-- compare_periods (no `r`: it carries two ranges) and get_data_status (no `r`) add the flag
-- themselves below.
--
-- TODO: #403 get_sales_summary flags only the current period's re-count; a previous period being
-- re-counted still reads as the generic `previous_partial`.
--
-- No table, no write: the flag reads app.sales_recounting_days, the definer that checks the caller's
-- tenant and locations (no service role in the readers).

-- 1. The words ---------------------------------------------------------------------------------------

-- A span of days in Spanish: "del 1 de diciembre", "del 1 al 3 de diciembre", "del 28 de noviembre al
-- 3 de diciembre"; the years only when they differ ("del 30 de diciembre de 2026 al 2 de enero de 2027").
create function app.fmt_days_es(f date, t date) returns text
language sql immutable set search_path = ''
as $$
  with m(names) as (
    select array['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
                 'septiembre', 'octubre', 'noviembre', 'diciembre']
  ), d(fd, fm, fy, td, tm, ty) as (
    select extract(day from f)::int, names[extract(month from f)::int], extract(year from f)::int,
           extract(day from t)::int, names[extract(month from t)::int], extract(year from t)::int
    from m
  )
  select case
    when f = t then format('del %s de %s', fd, fm)
    when fy = ty and fm = tm then format('del %s al %s de %s', fd, td, tm)
    when fy = ty then format('del %s de %s al %s de %s', fd, fm, td, tm)
    else format('del %s de %s de %s al %s de %s de %s', fd, fm, fy, td, tm, ty)
  end
  from d
$$;

-- The `recounting` flag of a reader's answer over [f, t]: one flag when some day of it is being
-- re-counted at a location the caller sees, none otherwise. Runs as the caller.
-- Never past a location's business today, as the back office's LocationCutover.recounting_to (a move
-- from or to no date re-counts up to business tomorrow, which has no sales yet).
-- TODO: #407 name only pending days that have POS orders.
-- With several locations each one is named with its own days ("de Centro del 1 al 3 de diciembre, de
-- Polanco del 28 al 30 de diciembre"): a location has one pending row, so its days are one span.
create function app.sales_recounting_flag(locs uuid[], f date, t date) returns jsonb
language sql stable set search_path = ''
as $$
  with r as (
    select x.location_id, min(x.day) as first_day, max(x.day) as last_day
    from app.sales_recounting_days(locs, f, t) x
    where x.day <= app.business_today(x.location_id)  -- as LocationCutover: later days have no sales
    group by x.location_id
  ), spans as (
    select string_agg(
             case when cardinality(locs) > 1 then coalesce('de ' || l.name || ' ', '') else '' end
             || app.fmt_days_es(r.first_day, r.last_day),
             ', ' order by l.name, r.location_id) as words
    from r left join public.location l on l.id = r.location_id
  )
  select case when exists (select 1 from r) then
    jsonb_build_array(app.flag('recounting',
      'Estoy recalculando las ventas ' || (select words from spans)
      || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.'))
  else '[]'::jsonb end
$$;

-- 2. Every period answer: after missing_days, the days being re-counted ---------------------------
-- As 20261019200000_read_rpcs_first4.sql, plus the `recounting` flag (see the header).
create or replace function app.rpc_ok(
  data jsonb, locs uuid[], flags jsonb default '[]', coverage numeric default null, r date[] default null
) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'ok', true, 'data', data,
    'flags', coalesce(flags, '[]')
      || case when r is not null
               and coalesce(flags, '[]') @> '[{"code": "missing_days"}]'
          then app.sales_recounting_flag(locs, r[1], r[2]) else '[]'::jsonb end,
    'meta', jsonb_build_object(
      'as_of', app.data_as_of(locs),
      'coverage_pct', trim_scale(round(coverage, 1)),
      'period_resolved', case when r is not null then jsonb_build_object('from', r[1], 'to', r[2]) end))
$$;

-- 3. compare_periods: the days being re-counted in either period -----------------------------------
-- The body of 20261209200000_pos_cutover_batches.sql, plus a `recounting` flag per period with days
-- being re-counted (one, when both periods give the same line).
create or replace function api.compare_periods(
  metric text, period_a jsonb, period_b jsonb, location_id uuid default null
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  ra date[];
  rb date[];
  a numeric;
  b numeric;
  la app.cost_confidence[];
  lb app.cost_confidence[];
  ca record;
  cb record;
  fa jsonb;
  fb jsonb;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(case when metric = 'food_cost_pct' then array['reports.read', 'costing.read'] else array['reports.read'] end);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if metric is null or metric not in ('net_sales', 'tickets', 'avg_ticket', 'guests', 'food_cost_pct', 'units') then
    raise exception 'unknown metric: %', metric using errcode = '22023';
  end if;
  today := app.business_today(location_id);
  ra := app.resolve_period(period_a, today);
  rb := app.resolve_period(period_b, today);
  if metric = 'food_cost_pct' then
    select fc.pct, fc.levels into a, la from app.food_cost(locs, ra[1], ra[2]) fc;
    select fc.pct, fc.levels into b, lb from app.food_cost(locs, rb[1], rb[2]) fc;
  else
    a := app.metric_value(metric, locs, ra[1], ra[2]);
    b := app.metric_value(metric, locs, rb[1], rb[2]);
  end if;
  if a is null then
    return app.sales_no_data(locs, ra[1], ra[2], format('No %s data for period_a', metric));
  elsif b is null then
    return app.sales_no_data(locs, rb[1], rb[2], format('No %s data for period_b', metric));
  end if;
  -- raw figures are rounded to their scale before the change, so abs_change = a - b exactly
  a := ((app.figure(metric, a)) ->> 'raw')::numeric;
  b := ((app.figure(metric, b)) ->> 'raw')::numeric;

  if metric = 'food_cost_pct' then
    flags := flags || app.confidence_flag(la || lb);
  end if;
  select * into ca from app.sales_totals(locs, ra[1], ra[2]);
  select * into cb from app.sales_totals(locs, rb[1], rb[2]);
  if ca.expected_covered < ca.expected_days or cb.expected_covered < cb.expected_days then
    flags := flags || app.flag('missing_days', 'Faltan datos de algunos días: la comparación es aproximada.');
    fa := app.sales_recounting_flag(locs, ra[1], ra[2]);
    fb := app.sales_recounting_flag(locs, rb[1], rb[2]);
    flags := flags || fa || case when fb = fa then '[]'::jsonb else fb end;
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'metric', metric,
      'period_a', jsonb_build_object('from', ra[1], 'to', ra[2]),
      'period_b', jsonb_build_object('from', rb[1], 'to', rb[2]),
      'a', app.figure(metric, a),
      'b', app.figure(metric, b),
      'abs_change', app.figure(metric, a - b, true),
      'pct_change', case when b <> 0 then jsonb_build_object(
        'raw', trim_scale(round(100 * (a - b) / b, 4)), 'text', app.fmt_pct(100 * (a - b) / b, true)) end),
    locs, flags,
    100.0 * (ca.expected_covered + cb.expected_covered) / nullif(ca.expected_days + cb.expected_days, 0), null);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- 4. get_data_status: the days being re-counted in its window ---------------------------------------
-- The body of 20261203200000_read_rpcs_require_role.sql, plus the `recounting` flag over the window
-- its missing_business_days and coverage read (the last 30 business days before today).
create or replace function api.get_data_status(location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  sources jsonb;
  missing jsonb;
  stale bigint;
  s record;
  coverage numeric;
begin
  forbidden := app.read_forbidden(array['reports.read', 'costing.read', 'inventory.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  today := app.business_today(location_id);

  select coalesce(jsonb_agg(jsonb_build_object('source_kind', k.kind, 'last_batch_at', k.last_at) order by k.kind), '[]')
  into sources
  from (
    select src.kind, max(b.applied_at) filter (where b.status = 'applied') as last_at
    from public.source src
    left join public.import_batch b on b.tenant_id = src.tenant_id and b.source_id = src.id
      and (b.location_id = any (locs) or b.location_id is null)
    where src.location_id = any (locs) or src.location_id is null
    group by src.kind
  ) k;

  missing := app.missing_business_days(locs, today - 30, today - 1);

  select count(*) into stale
  from public.ingredient i
  where exists (
      select 1 from public.recipe_line rl join public.recipe rc on rc.id = rl.recipe_id
      where rl.ingredient_id = i.id
        and (rc.effective_from is null or rc.effective_from <= today)
        and (rc.effective_to is null or rc.effective_to >= today))
    and coalesce((select max(p.effective_from) from public.ingredient_price p
                  where p.ingredient_id = i.id and p.effective_from <= today), '-infinity') < today - 45;

  select * into s from app.sales_totals(locs, today - 30, today - 1);
  coverage := round(100.0 * s.expected_covered / nullif(s.expected_days, 0), 4);

  return app.rpc_ok(
    jsonb_build_object(
      'sources', sources,
      'missing_business_days', missing,
      'stale_costs', stale,
      'coverage', jsonb_build_object('raw', trim_scale(coalesce(coverage, 0)), 'text', app.fmt_pct(coalesce(coverage, 0)))),
    locs, app.sales_recounting_flag(locs, today - 30, today - 1), null, null);
end
$$;

-- 5. Who may run what --------------------------------------------------------------------------------
-- As the other read-RPC helpers: the readers run as the person (authenticated), never anon.
revoke all on function
  app.fmt_days_es(date, date),
  app.sales_recounting_flag(uuid[], date, date)
  from public, anon;
grant execute on function
  app.fmt_days_es(date, date),
  app.sales_recounting_flag(uuid[], date, date)
  to authenticated, service_role;
