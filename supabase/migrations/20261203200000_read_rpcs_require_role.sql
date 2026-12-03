-- TM-277 (security review of TM-265): the read RPCs (C3) refuse a token without app_role, or with
-- a role that lacks the permission they read with, with the contract's forbidden error.
--
-- 20261202100200_main_tables_by_role.sql made main's tables ask for the role's permission, and a
-- claim without app_role reads nothing there (fail-closed). The RPCs run as the member (security
-- invoker), so such a token got an ordinary empty answer: an owner whose token lost its role would
-- read "no hay ventas cargadas" or an empty alert list, and a cashier got no_data. Each RPC now
-- asks app.read_forbidden first, before its argument and location checks (those would tell a
-- refused caller what exists), for the permissions of the tables its answer is built from:
--   reports.read   sales, tickets, payments, imports: every RPC but get_cost_alerts (get_dish_margin ranks dish names by sales)
--   costing.read   recipes, prices, dish costs: the cost RPCs, and compare_* of food_cost_pct and
--                  get_top_dishes by margin or margin_pct
--   inventory.read the ingredients: get_dish_margin (its cost drivers), get_cost_alerts, get_data_status
--   alerts.read    get_cost_alerts
-- Owner, admin, manager and support hold all of them, so their answers do not change; cashier,
-- waiter and kitchen hold none of reports.read, costing.read and alerts.read, so they are refused.
-- A role RLS does not apply to (service_role, postgres) is let through: it reads every row anyway,
-- and the backend's jobs, the eval and ingestion keep working. The RPCs stay granted to
-- authenticated only, as before.
--
-- The bodies below are the latest ones (each names its migration), unchanged except for the
-- `forbidden` variable and the check at the top of the body.

-- The forbidden answer of a read RPC, or null when the caller may read with `perms`. Fail-closed
-- like app.has_permission: no claims, a blank or unknown role, a missing permission is refused.
create function app.read_forbidden(perms text[]) returns jsonb
language plpgsql stable set search_path = ''
as $$
declare
  role_name constant text := nullif(btrim(auth.jwt() ->> 'app_role'), '');
  missing text[];
begin
  if (select r.rolsuper or r.rolbypassrls from pg_catalog.pg_roles r where r.rolname = current_user) then
    return null;
  end if;
  if role_name is null then
    return app.rpc_error('forbidden', 'the token carries no app_role');
  end if;
  missing := array(select p from unnest(perms) with ordinality u(p, o) where not app.has_permission(p) order by o);
  if cardinality(missing) > 0 then
    return app.rpc_error('forbidden', format('role %s may not read this (needs %s)', role_name, array_to_string(missing, ', ')));
  end if;
  return null;
end
$$;

grant execute on function app.read_forbidden(text[]) to authenticated, service_role;

-- api.get_sales_summary: the body of 20261107130000_rpc_arg_errors.sql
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
    return app.rpc_error('no_data', 'No sales loaded for the period', locs);
  end if;

  p := app.previous_period(period, r);
  select * into prev from app.sales_totals(locs, p[1], p[2]);
  if prev.covered_days > 0 and prev.net_sales > 0 then
    change := round(100.0 * (s.net_sales - prev.net_sales) / prev.net_sales, 4);
    if prev.expected_covered < prev.expected_days then
      flags := flags || app.flag('previous_partial', 'Faltan días en el periodo anterior: la comparación es aproximada.');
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

-- api.compare_periods: the body of 20261108090200_iva_by_tax_rate.sql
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
  if a is null or b is null then
    return app.rpc_error('no_data',
      format('No %s data for %s', metric, case when a is null then 'period_a' else 'period_b' end), locs);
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
    flags := flags || app.flag('missing_days', 'Algún periodo tiene días sin datos: la comparación es aproximada.');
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

-- api.compare_locations: the body of 20261108090100_read_rpcs_sales.sql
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
    select l.id, l.name, (app.figure(metric, app.metric_value(metric, array[l.id], r[1], r[2])) ->> 'raw')::numeric as value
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
          where v.value is null and exists (select from app.open_location_days(array[v.id], r[1], r[2]))),
         (select array_agg(v.name order by v.name) from v
          where v.value is null and not exists (select from app.open_location_days(array[v.id], r[1], r[2])))
  into rows, missing, closed;

  if rows is null then
    return app.rpc_error('no_data', format('No %s data for the period', metric), locs);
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

-- api.get_top_dishes: the body of 20261108090200_iva_by_tax_rate.sql
create or replace function api.get_top_dishes(
  period jsonb, metric text, "order" text default 'desc', "limit" int default 5,
  location_id uuid default null, category text default null
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  s record;
  rows jsonb;
  uncosted bigint;
  levels app.cost_confidence[];
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(case when metric in ('margin', 'margin_pct') then array['reports.read', 'costing.read'] else array['reports.read'] end);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if metric is null or metric not in ('units', 'revenue', 'margin', 'margin_pct') then
    raise exception 'unknown metric: %', metric using errcode = '22023';
  end if;
  if "order" is null or "order" not in ('asc', 'desc') then
    raise exception 'order must be asc or desc' using errcode = '22023';
  end if;
  if "limit" is null or "limit" not between 1 and 10 then
    raise exception 'limit must be between 1 and 10' using errcode = '22023';
  end if;
  if category is not null and not exists (
    select 1 from public.menu_category c where lower(c.name) = lower(btrim(category))) then
    return app.rpc_error('not_found', 'category not found', locs);
  end if;
  r := app.resolve_period(period, app.business_today(location_id));

  with x as (
    select x.* from (
      select c.menu_item_id, c.units, c.net, c.cost, c.confidence, c.net_ex_iva
      from app.item_cost_rows(locs, r[1], r[2]) c where metric in ('margin', 'margin_pct')
      union all
      select i.menu_item_id, i.units, i.net, i.cost, null, null
      from app.item_rows(locs, r[1], r[2]) i where metric in ('units', 'revenue')
    ) x
    join public.menu_item m on m.id = x.menu_item_id
    left join public.menu_category c on c.id = m.category_id
    where category is null or lower(c.name) = lower(btrim(category))
  ), v as (
    select x.menu_item_id,
      case metric
        when 'units' then sum(x.units)
        when 'revenue' then sum(x.net)
        when 'margin' then round(sum(x.net_ex_iva)) - sum(x.units * x.cost)
        when 'margin_pct' then 100 * (round(sum(x.net_ex_iva)) - sum(x.units * x.cost))
                               / nullif(round(sum(x.net_ex_iva)), 0)
      end as value,
      array_agg(distinct x.confidence) filter (where x.confidence is not null) as levels
    from x
    where metric in ('units', 'revenue') or x.cost is not null
    group by x.menu_item_id
  ), ranked as (
    select v.menu_item_id, m.name, v.value, v.levels,
      row_number() over (order by case when "order" = 'desc' then v.value end desc nulls last,
                                  case when "order" = 'asc' then v.value end asc nulls last,
                                  m.name, v.menu_item_id) as rank
    from v join public.menu_item m on m.id = v.menu_item_id
    where v.value is not null
  )
  select jsonb_agg(jsonb_build_object('rank', ranked.rank, 'menu_item_id', ranked.menu_item_id,
                                      'name', ranked.name, 'value', app.figure(metric, ranked.value))
                   order by ranked.rank),
         (select count(*) from x where x.cost is null),
         (select array_agg(distinct l) from ranked k cross join unnest(k.levels) l where k.rank <= "limit")
  into rows, uncosted, levels
  from ranked where ranked.rank <= "limit";

  if rows is null then
    return app.rpc_error('no_data',
      case when metric in ('margin', 'margin_pct') then 'No costed dish sales for the period'
           else 'No dish sales loaded for the period' end, locs);
  end if;
  if metric in ('margin', 'margin_pct') then
    flags := flags || app.confidence_flag(levels);
  end if;
  if metric in ('margin', 'margin_pct') and uncosted > 0 then
    flags := flags || app.flag('uncosted_sales', 'Algunos platillos vendidos no tienen costo y no entran en el ranking.');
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

-- api.get_sales_breakdown: the body of 20261108090100_read_rpcs_sales.sql
create or replace function api.get_sales_breakdown(period jsonb, "by" text, location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  s record;
  rows jsonb;
  detail_days int;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if "by" is null or "by" not in ('payment_method', 'staff', 'hour', 'weekday', 'channel', 'category') then
    raise exception 'unknown breakdown: %', "by" using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(location_id));

  select jsonb_agg(jsonb_build_object(
           'key', b.key, 'net_sales', app.money(b.net_sales), 'tickets', b.tickets,
           'share', app.pct(case when b.total > 0 then 100.0 * b.net_sales / b.total else 0 end))
         order by case when "by" in ('hour', 'weekday') then b.ord end, b.net_sales desc, b.key)
  into rows
  from (select x.*, sum(x.net_sales) over () as total
        from app.breakdown_rows("by", locs, r[1], r[2]) x) b;
  if rows is null then
    return app.rpc_error('no_data',
      case when "by" in ('staff', 'hour', 'channel') then format('The source has no ticket data to break sales down by %s', "by")
           else 'No sales loaded for the period' end, locs);
  end if;

  select * into s from app.sales_totals(locs, r[1], r[2]);
  if "by" = 'category' then
    select count(*) into detail_days from (
      select distinct v.location_id, v.business_date from app.v_item_sales_daily v
      where v.location_id = any (locs) and v.business_date between r[1] and r[2]) d;
  elsif "by" in ('staff', 'hour', 'channel', 'payment_method') then
    select count(*) into detail_days from (
      select v.location_id, v.business_date from app.v_daily_sales v
      where v.location_id = any (locs) and v.business_date between r[1] and r[2]
        and case when "by" <> 'payment_method' then v.grain = 'ticket'
                 when v.grain = 'ticket' then exists (
                   select 1 from app.paid_tickets(array[v.location_id], v.business_date, v.business_date) pt
                   join public.payment p on p.ticket_id = pt.id
                   join public.import_batch b on b.tenant_id = p.tenant_id and b.id = p.batch_id
                   where b.status = 'applied')
                 else exists (
                   select 1 from app.v_daily_payment_mix x
                   where x.location_id = v.location_id and x.business_date = v.business_date and x.payment_mix <> '{}')
            end) d;
  end if;
  if "by" <> 'weekday' and detail_days < s.covered_days then
    flags := flags || app.flag('partial_data',
      format('Solo %s de %s días con ventas tienen este detalle.', detail_days, s.covered_days));
  end if;
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(jsonb_build_object('by', "by", 'rows', rows), locs, flags,
                    100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_cancellations: the body of 20261108090100_read_rpcs_sales.sql
create or replace function api.get_cancellations(period jsonb, kind text default 'cancellations', location_id uuid default null)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  s record;
  tot record;
  n bigint;
  top_items jsonb;
  by_staff jsonb;
  adds_up boolean;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if kind is null or kind not in ('cancellations', 'discounts') then
    raise exception 'kind must be cancellations or discounts' using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(location_id));
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.covered_days = 0 then
    return app.rpc_error('no_data', 'No sales loaded for the period', locs);
  end if;

  -- totals of the days that report both figures; a day that does not is flagged, never a zero
  select sum(d.n) filter (where d.reported)::bigint as n,
         sum(d.amount) filter (where d.reported)::bigint as amount,
         count(*) filter (where d.reported) as reported,
         count(*) filter (where not d.reported) + s.item_only_days as unreported
  into tot
  from app.cancellation_days(kind, locs, r[1], r[2]) d;
  if tot.reported = 0 then
    return app.rpc_error('no_data', format('The source does not report %s with their count for the period', kind), locs);
  end if;

  with d as (
    select * from app.cancellation_detail(locs, r[1], r[2]) where kind = 'cancellations'
    union all
    select * from app.discount_detail(locs, r[1], r[2]) where kind = 'discounts'
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n, 'amount', app.money(x.amount))
                               order by x.amount desc, x.name), '[]')
     from (select * from d where d.part = 'item' order by d.amount desc, d.name limit 3) x),
    (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n, 'amount', app.money(x.amount))
                               order by x.n desc, x.amount desc, x.name), '[]')
     from d x where x.part = 'staff'),
    case when kind = 'cancellations' then tot.n
         else coalesce((select sum(d.n) from d where d.part in ('item', 'ticket')), 0) end,
    case when kind = 'cancellations' then
           coalesce((select sum(d.n) from d where d.part = 'staff'), 0) = tot.n
           and coalesce((select sum(d.amount) from d where d.part = 'staff'), 0) = tot.amount
         else coalesce((select sum(d.amount) from d where d.part = 'staff'), 0) = tot.amount
           and coalesce((select sum(d.amount) from d where d.part in ('item', 'ticket')), 0) = tot.amount end
  into top_items, by_staff, n, adds_up;

  if tot.unreported > 0 then
    flags := flags || app.flag('partial_data',
      format('%s de %s días no reportan %s con su número: quedan fuera de las cifras.', tot.unreported, s.covered_days,
             case when kind = 'cancellations' then 'cancelaciones' else 'descuentos' end));
  end if;
  if kind = 'discounts' and exists (select 1 from app.discount_detail(locs, r[1], r[2]) d where d.part = 'item_day') then
    flags := flags || app.flag('count_by_day', 'Sin detalle por ticket: cada platillo con descuento cuenta una vez por día.');
  end if;
  if tot.amount > 0 and top_items = '[]' and by_staff = '[]' then
    flags := flags || app.flag('no_detail', 'La fuente no detalla por platillo ni por mesero.');
  elsif not adds_up then
    flags := flags || app.flag('partial_detail',
      'El detalle por platillo o mesero no cubre todo el total: algunos días no lo traen completo.');
  end if;
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(
    jsonb_build_object('kind', kind, 'count', n, 'amount', app.money(tot.amount),
                       'top_items', top_items, 'by_staff', by_staff),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_dish_margin: the body of 20261108090000_read_rpcs_cost.sql
create or replace function api.get_dish_margin(dish text, location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  q text;
  item_id uuid;
  item_name text;
  matches int;
  candidates jsonb;
  opts jsonb;
  pick jsonb;
  food numeric;
  drivers jsonb;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read', 'costing.read', 'inventory.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  q := app.norm_name(coalesce(dish, ''));
  if q = '' then
    raise exception 'dish must name a dish' using errcode = '22023';
  end if;
  today := app.business_today(location_id);

  if btrim(dish) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    select m.id, m.name into item_id, item_name from public.menu_item m where m.id = btrim(dish)::uuid;
  end if;
  if item_id is null then
    -- an exact name; when several items share it ("Coca-Cola" and "Coca Cola"), the one costed
    -- in these locations, else they are ambiguous
    with e as (
      select m.id, m.name, exists (select 1 from public.dish_cost_snapshot s
                                   where s.menu_item_id = m.id and s.location_id = any (locs) and s.date <= today) as costed
      from public.menu_item m where m.is_active and app.norm_name(m.name) = q
    )
    select case when count(*) = 1 then min(e.id::text)
                when count(*) filter (where e.costed) = 1 then min(e.id::text) filter (where e.costed) end::uuid,
           count(*)::int,
           (select jsonb_agg(jsonb_build_object('menu_item_id', x.id, 'name', x.name) order by x.costed desc, x.name, x.id)
            from (select * from e order by e.costed desc, e.name, e.id limit 5) x)
    into item_id, matches, candidates
    from e;
    if item_id is null and matches > 1 then
      return app.rpc_ok(jsonb_build_object('match', 'ambiguous', 'candidates', candidates), locs);
    end if;
    select m.name into item_name from public.menu_item m where m.id = item_id;
  end if;
  if item_id is null then
    with c as (
      select m.id, m.name,
             (select coalesce(sum(v.units), 0) from app.v_item_sales_daily v
              where v.menu_item_id = m.id and v.location_id = any (locs)
                and v.business_date between today - 30 and today - 1) as units
      from public.menu_item m
      where m.is_active
        and not exists (select 1 from unnest(string_to_array(q, ' ')) w
                        where strpos(app.norm_name(m.name), w) = 0)
    )
    select count(*)::int,
           (select jsonb_agg(jsonb_build_object('menu_item_id', x.id, 'name', x.name) order by x.units desc, x.name, x.id)
            from (select * from c order by c.units desc, c.name, c.id limit 5) x),
           (select c.id from c limit 1), (select c.name from c limit 1)
    into matches, candidates, item_id, item_name
    from c;
    if matches = 0 then
      return app.rpc_error('not_found', 'no dish matches that name', locs);
    elsif matches > 1 then
      return app.rpc_ok(jsonb_build_object('match', 'ambiguous', 'candidates', candidates), locs);
    end if;
  end if;
  if item_id is null then
    return app.rpc_error('not_found', 'dish not found', locs);
  end if;

  -- freshest first (PR #77 review): a stale location never wins over a current one
  select jsonb_agg(to_jsonb(x) - 'latest' || jsonb_build_object(
           'stale', x.stale, 'snapshot_confidence', x.confidence,
           'confidence', case when x.stale then 'estimated'::app.cost_confidence else x.confidence end)
         order by x.stale, x.date desc, x.name, x.location_id) into opts
  from (
    select y.*, (y.date < y.latest or y.date < today - 30) as stale
    from (
      select distinct on (s.location_id) s.location_id, l.name, s.date, s.cost, s.price_net, s.confidence,
             app.menu_price_on(item_id, s.location_id, s.date) as price_gross,
             (select max(o.date) from public.dish_cost_snapshot o
              where o.location_id = s.location_id and o.date <= today) as latest
      from public.dish_cost_snapshot s
      join public.location l on l.id = s.location_id
      where s.menu_item_id = item_id and s.location_id = any (locs) and s.date <= today
      order by s.location_id, s.date desc
    ) y
  ) x
  where x.price_net > 0 and x.price_gross >= x.price_net;

  if opts is null then
    return app.rpc_error('no_data', 'the dish has no cost: its recipe or a price is missing', locs);
  end if;
  if jsonb_array_length(opts) > 1 and (
      select count(distinct (o ->> 'cost', o ->> 'price_net', o ->> 'price_gross', o ->> 'snapshot_confidence'))
      from jsonb_array_elements(opts) o) > 1 then
    return app.rpc_ok(
      jsonb_build_object('match', 'needs_location', 'menu_item_id', item_id, 'name', item_name,
        'locations', (select jsonb_agg(jsonb_build_object('location_id', o -> 'location_id', 'name', o -> 'name')
                                       order by o ->> 'name', o ->> 'location_id')
                      from jsonb_array_elements(opts) o)),
      locs, '[]', 100);
  end if;

  pick := opts -> 0;
  food := 100.0 * (pick ->> 'cost')::bigint / (pick ->> 'price_net')::bigint;
  if (pick ->> 'stale')::boolean then
    flags := flags || app.flag('stale_cost',
      format('Costo calculado al %s: no hay uno más reciente de este platillo (falta un precio o la receta).',
             to_char((pick ->> 'date')::date, 'DD/MM/YYYY')));
  end if;
  begin
    select coalesce(jsonb_agg(jsonb_build_object('ingredient', d.ingredient, 'share', app.pct(d.share))), '[]')
    into drivers
    from app.cost_drivers(item_id, (pick ->> 'date')::date) d;
  exception when sqlstate '54001' then
    drivers := '[]';  -- the recipe now nests more than 8 levels: no drivers, still the margin
  end;
  return app.rpc_ok(
    jsonb_build_object(
      'match', 'resolved',
      'menu_item_id', item_id,
      'location_id', pick -> 'location_id',
      'name', item_name,
      'cost', app.money((pick ->> 'cost')::bigint),
      'price_gross', app.money((pick ->> 'price_gross')::bigint),
      'net_price', app.money((pick ->> 'price_net')::bigint),
      'margin', app.money((pick ->> 'price_net')::bigint - (pick ->> 'cost')::bigint),
      'margin_pct', app.pct(100 - round(food, 4)),
      'food_cost', app.pct(food),
      'confidence', pick -> 'confidence',
      'cost_drivers', drivers),
    locs, flags, 100, array[(pick ->> 'date')::date, (pick ->> 'date')::date]);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_food_cost_pct: the body of 20261108090000_read_rpcs_cost.sql
create or replace function api.get_food_cost_pct(period jsonb, location_id uuid default null, group_by text default 'none')
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  x record;
  s record;
  categories jsonb := '[]';
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read', 'costing.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if group_by is null or group_by not in ('none', 'category') then
    raise exception 'group_by must be none or category' using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(location_id));

  select sum(c.units * c.cost) filter (where c.cost is not null) as cost,
         sum(c.net) filter (where c.cost is not null) as covered_net,
         round(sum(c.net_ex_iva) filter (where c.cost is not null)) as covered_ex_iva,
         sum(c.net) as total_net,
         array_agg(distinct c.confidence) filter (where c.confidence is not null) as levels
  into x
  from app.item_cost_rows(locs, r[1], r[2]) c;
  if coalesce(x.covered_ex_iva, 0) <= 0 then
    return app.rpc_error('no_data', 'No costed dish sales for the period', locs);
  end if;

  if group_by = 'category' then
    select coalesce(jsonb_agg(jsonb_build_object('category', g.name, 'food_cost', app.pct(g.fc))
                              order by g.total_net desc, g.name), '[]')
    into categories
    from (
      select coalesce(mc.name, 'Sin categoría') as name, sum(c.net) as total_net,
             100 * sum(c.units * c.cost) filter (where c.cost is not null)
               / nullif(round(sum(c.net_ex_iva) filter (where c.cost is not null)), 0) as fc
      from app.item_cost_rows(locs, r[1], r[2]) c
      join public.menu_item m on m.id = c.menu_item_id
      left join public.menu_category mc on mc.id = m.category_id
      group by coalesce(mc.name, 'Sin categoría')
    ) g
    where g.fc is not null;
  end if;

  flags := flags || app.confidence_flag(x.levels);
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'theoretical', app.pct(100 * x.cost / x.covered_ex_iva),
      'target', app.pct(app.food_cost_target()),
      'coverage', app.pct(100.0 * x.covered_net / x.total_net),
      'by_category', categories),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_menu_engineering: the body of 20261108090000_read_rpcs_cost.sql
create or replace function api.get_menu_engineering(period jsonb, location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  s record;
  quadrants jsonb;
  levels app.cost_confidence[];
  uncosted bigint;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read', 'costing.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  r := app.resolve_period(period, app.business_today(location_id));

  with x as (
    select c.* from app.item_cost_rows(locs, r[1], r[2]) c
    join public.menu_item m on m.id = c.menu_item_id
    where m.kind <> 'modifier'
  ), d as (
    select x.menu_item_id, sum(x.units) as units,
           round(sum(x.net_ex_iva)) - sum(x.units * x.cost) as cm
    from x where x.cost is not null
    group by x.menu_item_id having sum(x.units) > 0
  ), tot as (
    select count(*) as n, sum(d.units) as units, sum(d.cm) as cm from d
  ), q as (
    select m.name, d.units,
           case when d.units / tot.units >= 0.7 / tot.n then
                  case when d.cm / d.units >= tot.cm / tot.units then 'star' else 'plowhorse' end
                else case when d.cm / d.units >= tot.cm / tot.units then 'puzzle' else 'dog' end
           end as quadrant
    from d cross join tot join public.menu_item m on m.id = d.menu_item_id
  )
  select case when exists (select 1 from q) then (
           select jsonb_agg(jsonb_build_object(
                    'name', k.name,
                    'count', (select count(*) from q where q.quadrant = k.name),
                    'top_items', coalesce((select jsonb_agg(t.name order by t.units desc, t.name)
                                           from (select q.name, q.units from q where q.quadrant = k.name
                                                 order by q.units desc, q.name limit 3) t), '[]'))
                  order by k.ord)
           from unnest(array['star', 'plowhorse', 'puzzle', 'dog']) with ordinality k(name, ord)) end,
         (select array_agg(distinct x.confidence) from x where x.confidence is not null),
         (select count(*) from x where x.cost is null)
  into quadrants, levels, uncosted;

  if quadrants is null then
    return app.rpc_error('no_data', 'No costed dish sales for the period', locs);
  end if;
  flags := flags || app.confidence_flag(levels);
  if uncosted > 0 then
    flags := flags || app.flag('uncosted_sales', 'Algunos platillos vendidos no tienen costo y no entran en el análisis.');
  end if;
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(jsonb_build_object('quadrants', quadrants), locs, flags,
                    100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_cost_alerts: the body of 20261108090300_cost_alerts.sql
create or replace function api.get_cost_alerts(since jsonb default '"last_7d"', location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  r date[];
  w_to date;
  moves jsonb;
  breaches jsonb;
  suggestions jsonb;
  levels app.cost_confidence[];
  flags jsonb := '[]';
  breach_above numeric := app.food_cost_target() + (select s.breach_pts from app.cost_alert_settings() s);
begin
  forbidden := app.read_forbidden(array['alerts.read', 'costing.read', 'inventory.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  today := app.business_today(location_id);
  r := app.resolve_period(coalesce(since, '"last_7d"'), today);
  if r[1] > today then
    raise exception 'since must start on or before today' using errcode = '22023';
  end if;
  w_to := today;

  select coalesce(jsonb_agg(jsonb_build_object(
           'ingredient', m.name,
           'change', app.pct(m.change_pct, true),
           'new_unit_price', jsonb_build_object('raw', trim_scale(m.new_price), 'base_unit', m.base_unit,
                                                'text', app.price_text(m.new_price, m.base_unit)))
         order by m.started, m.name), '[]')
  into moves
  from (
    select i.name, i.base_unit, cur.unit_price_net as new_price, j.started,
           100 * (cur.unit_price_net - coalesce(nullif(pre.unit_price_net, 0), j.first_old))
             / coalesce(nullif(pre.unit_price_net, 0), j.first_old) as change_pct
    from (select x.ingredient_id, max(x.started) as started,
                 (array_agg(x.old_unit_price order by x.started))[1] as first_old
          from app.price_jumps((select app.current_tenant_id()), r[1], w_to) x
          group by x.ingredient_id) j
    join public.ingredient i on i.id = j.ingredient_id
    cross join lateral app.price_of_record(j.ingredient_id, w_to) cur
    left join lateral app.price_of_record(j.ingredient_id, r[1] - 1) pre on true
    where cur.unit_price_net > 0
  ) m
  where abs(m.change_pct) >= (select s.jump_vs_avg_pct from app.cost_alert_settings() s);

  with latest as (
    select distinct on (s.menu_item_id, s.location_id) s.menu_item_id, s.cost, s.price_net, s.confidence
    from public.dish_cost_snapshot s
    where s.location_id = any (locs) and s.date between r[1] and w_to and s.price_net > 0
    order by s.menu_item_id, s.location_id, s.date desc
  ), worst as (
    select distinct on (l.menu_item_id) l.menu_item_id, 100.0 * l.cost / l.price_net as fc, l.confidence
    from latest l order by l.menu_item_id, 100.0 * l.cost / l.price_net desc
  )
  select coalesce((select jsonb_agg(jsonb_build_object('menu_item_id', b.menu_item_id, 'name', m.name,
                                                       'food_cost', app.pct(b.fc), 'target', app.pct(app.food_cost_target()))
                                    order by round(b.fc, 4) desc, m.name)
                   from worst b join public.menu_item m on m.id = b.menu_item_id
                   where b.fc > breach_above), '[]'),
         (select array_agg(distinct b.confidence) from worst b where b.fc > breach_above)
  into breaches, levels;

  select coalesce(jsonb_agg(jsonb_build_object(
           'menu_item_id', x.item_id,
           'name', coalesce(x.item_name, nullif(btrim(x.subject), ''), x.rule),
           'current_price', case when x.price is not null then app.money(x.price) end,
           'suggested_price', app.money(x.suggested_price))
         order by x.created_at, x.id), '[]')
  into suggestions
  from (
    select ps.id, ps.subject, ps.rule, ps.suggested_price, ps.created_at, m.id as item_id, m.name as item_name,
           case when m.id is not null and ps.loc is not null then app.menu_price_on(m.id, ps.loc, today) end as price
    from (select p.*, coalesce(p.location_id, get_cost_alerts.location_id) as loc from public.price_suggestion p) ps
    left join public.menu_item m
      on m.id = app.subject_item(ps.subject, case when ps.loc is not null then array[ps.loc] else locs end, today)
    where (ps.location_id = any (locs) or ps.location_id is null)
      and (ps.status is null or ps.status in ('open', 'pending'))
      and ps.suggested_price is not null
  ) x;

  if breaches <> '[]' then
    flags := flags || app.confidence_flag(levels);
  end if;
  return app.rpc_ok(
    jsonb_build_object('price_moves', moves, 'breaches', breaches, 'suggestions', suggestions),
    locs, flags, null, array[r[1], w_to]);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_data_status: the body of 20261107140000_closed_weekdays.sql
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
    locs, '[]', null, null);
end
$$;
