-- TM-403: get_sales_summary says which days of the PREVIOUS period are being re-counted.
--
-- Since TM-394 (20261210090000_sales_recounting_flag.sql) a sales reader names the days being
-- re-counted after a move of a location's Tamal start date, but only for the period it answers.
-- get_sales_summary also compares with the previous period: when the current period is complete and
-- the previous one has days being re-counted, `change_vs_previous` is computed without those days and
-- the owner read only the generic `previous_partial` ("Faltan días en el periodo anterior: la
-- comparación es aproximada."). Now, when `previous_partial` is flagged and some of the previous
-- period's days are being re-counted, a `recounting` flag follows it, naming them:
--
--   "En el periodo anterior estoy recalculando las ventas [de <locations> ]del 10 al 12 de octubre
--    por el cambio de fecha de inicio de Tamal; la comparación puede cambiar."
--
-- It is a second `recounting` flag, as compare_periods already gives one per period; the current
-- period's own flag (app.rpc_ok, "Estoy recalculando las ventas ...") is unchanged and comes last.
-- Same code, so no contract change; the text says which period it is about.
--
-- The days and locations are worded as app.sales_recounting_flag words them (one helper now, below),
-- from app.sales_recounting_days, the definer that checks the caller's tenant and locations.
-- No table, no write.

-- 1. The words, shared ---------------------------------------------------------------------------------
-- "[de <location> ]del 1 al 3 de diciembre[, de <location> ...]" for the days of [f, t] being
-- re-counted at the locations the caller sees, never past a location's business today; null when none.
-- This is the query app.sales_recounting_flag ran, as it ran it.
create function app.sales_recounting_words(locs uuid[], f date, t date) returns text
language sql stable set search_path = ''
as $$
  with r as (
    select x.location_id, min(x.day) as first_day, max(x.day) as last_day
    from app.sales_recounting_days(locs, f, t) x
    where x.day <= app.business_today(x.location_id)  -- as LocationCutover: later days have no sales
    group by x.location_id
  )
  select string_agg(
           case when cardinality(locs) > 1 then coalesce('de ' || l.name || ' ', '') else '' end
           || app.fmt_days_es(r.first_day, r.last_day),
           ', ' order by l.name, r.location_id)
  from r left join public.location l on l.id = r.location_id
$$;

create or replace function app.sales_recounting_flag(locs uuid[], f date, t date) returns jsonb
language sql stable set search_path = ''
as $$
  select case when w.words is not null then
    jsonb_build_array(app.flag('recounting',
      'Estoy recalculando las ventas ' || w.words
      || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.'))
  else '[]'::jsonb end
  from (select app.sales_recounting_words(locs, f, t) as words) w
$$;

-- The same for the period a comparison is made with.
create function app.sales_recounting_prior_flag(locs uuid[], f date, t date) returns jsonb
language sql stable set search_path = ''
as $$
  select case when w.words is not null then
    jsonb_build_array(app.flag('recounting',
      'En el periodo anterior estoy recalculando las ventas ' || w.words
      || ' por el cambio de fecha de inicio de Tamal; la comparación puede cambiar.'))
  else '[]'::jsonb end
  from (select app.sales_recounting_words(locs, f, t) as words) w
$$;

-- 2. get_sales_summary -----------------------------------------------------------------------------------
-- The body of 20261209200000_pos_cutover_batches.sql, plus the previous period's `recounting` flag
-- after `previous_partial`.
create or replace function api.get_sales_summary(period jsonb, location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  r date[];
  p date[];
  s record;
  prev record;
  change numeric;
  missing text[] := '{}';
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  today := app.business_today(location_id);
  -- the arguments: a 22023 here is the caller's
  begin
    r := app.resolve_period(period, today);
  exception when sqlstate '22023' then
    return app.rpc_error('invalid_args', sqlerrm, locs);
  end;
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.covered_days = 0 then
    return app.sales_no_data(locs, r[1], r[2], 'No sales loaded for the period');
  end if;

  p := app.previous_period(period, r);
  select * into prev from app.sales_totals(locs, p[1], p[2]);
  if prev.covered_days > 0 and prev.net_sales > 0 then
    change := round(100.0 * (s.net_sales - prev.net_sales) / prev.net_sales, 4);
    if prev.expected_covered < prev.expected_days then
      flags := flags || app.flag('previous_partial', 'Faltan días en el periodo anterior: la comparación es aproximada.')
                     || app.sales_recounting_prior_flag(locs, p[1], p[2]);
    end if;
  end if;

  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;
  if s.tickets is null then missing := missing || 'tickets'::text; end if;
  if s.guests is null then missing := missing || 'comensales'::text; end if;
  if s.discounts is null then missing := missing || 'descuentos'::text; end if;
  if s.cancellations is null then missing := missing || 'cancelaciones'::text; end if;
  if cardinality(missing) > 0 then
    flags := flags || app.flag('partial_data', 'La fuente no reporta: ' || array_to_string(missing, ', ') || '.');
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'net_sales', jsonb_build_object('raw', s.net_sales, 'text', app.fmt_money(s.net_sales)),
      'tickets', s.tickets,
      'avg_ticket', case when s.tickets > 0 then jsonb_build_object(
        'raw', round(s.net_sales::numeric / s.tickets),
        'text', app.fmt_money(round(s.net_sales::numeric / s.tickets))) end,
      'guests', s.guests,
      'discounts', case when s.discounts is not null then
        jsonb_build_object('raw', s.discounts, 'text', app.fmt_money(s.discounts)) end,
      'cancellations', case when s.cancellations is not null then
        jsonb_build_object('raw', s.cancellations, 'text', app.fmt_money(s.cancellations)) end,
      'change_vs_previous', case when change is not null then
        jsonb_build_object('raw', trim_scale(change), 'text', app.fmt_pct(change, true)) end),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  -- past the argument check: bad data or a bug of ours (a location time zone, a helper)
  return app.rpc_error('internal', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- 3. Who may run what ----------------------------------------------------------------------------------
-- As app.sales_recounting_flag: the readers run as the person (authenticated), never anon.
revoke all on function
  app.sales_recounting_words(uuid[], date, date),
  app.sales_recounting_prior_flag(uuid[], date, date)
  from public, anon;
grant execute on function
  app.sales_recounting_words(uuid[], date, date),
  app.sales_recounting_prior_flag(uuid[], date, date)
  to authenticated, service_role;
