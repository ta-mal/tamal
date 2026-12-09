-- TM-431 (#431): the re-count's words speak only of days where the re-count can change something.
--
-- 20261210150000 made the `recounting` flag name only pending days that have POS orders, and left a
-- TODO: app.sales_no_data and compare_locations' `recounting_locations` still counted every pending
-- day, so a period whose pending days have no POS order could answer "the period's sales are being
-- re-counted" though nothing will change on those days. A plain swap to POS days would be wrong too:
-- a pending day with no POS order can still hold Soft Restaurant sales, which app.sales_totals leaves
-- out and owes, so there the re-count message is still true.
--
-- 1. app.sales_recounting_live_days: the pending days with a POS order or with SR sales (the sales
--    app.sales_totals leaves out). A day with neither gets the readers' own message
--    ('No sales loaded...'). app.sales_no_data and compare_locations use it.
-- 2. get_data_status named days that have POS orders but no sales (only open or cancelled orders)
--    while listing no missing day (a closed weekday is not owed). Proposed: its `recounting` flag
--    names only the pending POS days it also lists in `missing_business_days` (app.missing_business_days
--    rule: an open day, or a day with sales). The other readers keep the POS-day words.
--
-- No table, no write. The first helper runs as the caller (the sales views and the two definers it
-- reads already check the tenant and the locations).

-- 1. The pending days a re-count can change ---------------------------------------------------------
create function app.sales_recounting_live_days(locs uuid[], f date, t date)
returns table (location_id uuid, day date)
language sql stable security invoker set search_path = ''
as $$
  select p.location_id, p.day from app.sales_recounting_pos_days(locs, f, t) p
  union
  select d.location_id, d.day from app.sales_recounting_days(locs, f, t) d
  where exists (select 1 from app.v_daily_sales v
                where v.location_id = d.location_id and v.business_date = d.day)
     or exists (select 1 from app.v_item_sales_daily v
                where v.location_id = d.location_id and v.business_date = d.day)
$$;

-- 2. get_data_status's flag: the pending POS days it lists as missing ------------------------------------
create function app.sales_recounting_status_flag(locs uuid[], f date, t date) returns jsonb
language sql stable set search_path = ''
as $$
  with r as (
    select x.location_id, min(x.day) as first_day, max(x.day) as last_day
    from app.sales_recounting_pos_days(locs, f, t) x
    where x.day <= app.business_today(x.location_id)  -- as LocationCutover: later days have no sales
      and (exists (select 1 from app.open_location_days(array[x.location_id], x.day, x.day))
           or exists (select 1 from app.v_daily_sales v
                      where v.location_id = x.location_id and v.business_date = x.day)
           or exists (select 1 from app.v_item_sales_daily v
                      where v.location_id = x.location_id and v.business_date = x.day))
    group by x.location_id
  ), w as (
    select string_agg(
             case when cardinality(locs) > 1 then coalesce('de ' || l.name || ' ', '') else '' end
             || app.fmt_days_es(r.first_day, r.last_day),
             ', ' order by l.name, r.location_id) as words
    from r left join public.location l on l.id = r.location_id
  )
  select case when w.words is not null then
    jsonb_build_array(app.flag('recounting',
      'Estoy recalculando las ventas ' || w.words
      || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.'))
  else '[]'::jsonb end
  from w
$$;

-- 3. The no_data answer: as 20261210120000_sales_held_meta.sql, over the live days -------------------------
create or replace function app.sales_no_data(locs uuid[], f date, t date, message text) returns jsonb
language sql stable set search_path = ''
as $$
  select e || jsonb_build_object('meta', app.with_held_sales(e -> 'meta', app.sales_held(locs, f, t)))
  from (
    select app.rpc_error('no_data',
      case when exists (select 1 from app.sales_recounting_live_days(locs, f, t))
           then 'the period''s sales are being re-counted' else message end,
      locs) as e
  ) x
$$;

-- 4. api.compare_locations: the body of 20261209200000_pos_cutover_batches.sql, with `recounting` over the live days
create or replace function api.compare_locations(metric text, period jsonb, location_ids uuid[] default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[];
  r date[];
  s record;
  rows jsonb;
  missing text;
  closed text[];
  recounting text;
  levels app.cost_confidence[];
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(case when metric = 'food_cost_pct' then array['reports.read', 'costing.read'] else array['reports.read'] end);
  if forbidden is not null then
    return forbidden;
  end if;
  if location_ids is null then
    locs := app.scope_locations(null);
  elsif cardinality(location_ids) = 0 then
    raise exception 'location_ids must not be empty' using errcode = '22023';
  else
    locs := array(select distinct u from unnest(location_ids) u where u is not null order by u);
    if cardinality(locs) <> (select count(*) from public.location l where l.id = any (locs))
       or cardinality(locs) <> cardinality(array(select distinct u from unnest(location_ids) u)) then
      return app.rpc_error('not_found', 'location not found');
    end if;
  end if;
  if metric is null or metric not in ('net_sales', 'tickets', 'avg_ticket', 'guests', 'food_cost_pct', 'units') then
    raise exception 'unknown metric: %', metric using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(locs[1]));

  with v as (
    select l.id, l.name, (app.figure(metric, app.metric_value(metric, array[l.id], r[1], r[2])) ->> 'raw')::numeric as value,
           exists (select from app.sales_recounting_live_days(array[l.id], r[1], r[2])) as recounting
    from public.location l where l.id = any (locs)
  ), ranked as (
    select v.*, rank() over (order by case when metric = 'food_cost_pct' then v.value end asc,
                                      case when metric <> 'food_cost_pct' then v.value end desc) as rank,
           first_value(v.value) over (order by case when metric = 'food_cost_pct' then v.value end asc,
                                               case when metric <> 'food_cost_pct' then v.value end desc) as best
    from v where v.value is not null
  )
  select (select jsonb_agg(jsonb_build_object('location_id', x.id, 'name', x.name, 'value', app.figure(metric, x.value),
                                              'rank', x.rank, 'diff_vs_best', app.figure(metric, x.value - x.best, true))
                           order by x.rank, x.name, x.id) from ranked x),
         (select string_agg(v.name, ', ' order by v.name) from v
          where v.value is null and not v.recounting
            and exists (select from app.open_location_days(array[v.id], r[1], r[2]))),
         (select array_agg(v.name order by v.name) from v
          where v.value is null and not v.recounting
            and not exists (select from app.open_location_days(array[v.id], r[1], r[2]))),
         (select string_agg(v.name, ', ' order by v.name) from v where v.value is null and v.recounting)
  into rows, missing, closed, recounting;

  if rows is null then
    return app.sales_no_data(locs, r[1], r[2], format('No %s data for the period', metric));
  end if;
  if recounting is not null then
    flags := flags || app.flag('recounting_locations', 'Estoy recalculando las ventas de: ' || recounting || '.');
  end if;
  if missing is not null then
    flags := flags || app.flag('missing_locations', 'Sin datos para: ' || missing || '.');
  end if;
  if closed is not null then
    flags := flags || app.flag('closed_locations', format('%s no %s %s.',
      case when cardinality(closed) = 1 then closed[1]
           else array_to_string(closed[1:cardinality(closed) - 1], ', ') || ' y ' || closed[cardinality(closed)] end,
      case when cardinality(closed) = 1 then 'abre' else 'abren' end,
      case when r[1] = r[2] then 'ese día' else 'esos días' end));
  end if;
  if metric = 'food_cost_pct' then
    select array_agg(distinct c.confidence) into levels
    from app.item_cost_rows(locs, r[1], r[2]) c where c.confidence is not null;
    flags := flags || app.confidence_flag(levels);
  end if;
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(jsonb_build_object('metric', metric, 'rows', rows), locs, flags,
                    100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- 5. api.get_data_status: the body of 20261210090000_sales_recounting_flag.sql, with the status flag -------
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
    locs, app.sales_recounting_status_flag(locs, today - 30, today - 1), null, null);
end
$$;

-- 6. Who may run what ------------------------------------------------------------------------------------
revoke all on function
  app.sales_recounting_live_days(uuid[], date, date),
  app.sales_recounting_status_flag(uuid[], date, date)
  from public, anon;
grant execute on function
  app.sales_recounting_live_days(uuid[], date, date),
  app.sales_recounting_status_flag(uuid[], date, date)
  to authenticated, service_role;
