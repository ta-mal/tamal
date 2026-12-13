-- #423 (follow-up of #343): the no_data answers of get_top_dishes, get_sales_breakdown,
-- get_food_cost_pct and get_menu_engineering name the POS sales held for review too.
--
-- Since 20261210120000_sales_held_meta.sql a reader's no_data answer carries `meta.held_sales` when
-- it goes through app.sales_no_data (get_sales_summary, compare_periods, compare_locations,
-- get_cancellations). These four called app.rpc_error directly, so "¿qué platos vendí hoy?" on a day
-- whose only sales are new held orders got a bare no_data. Now their "no sales for the period" answers
-- go through app.sales_no_data(locs, from, to, message), with the same messages as before; as for the
-- other readers, a period still being re-counted answers with the re-count message (TM-314/TM-394),
-- which the agent already turns into its re-count reply. The other no_data answers are left alone:
-- a breakdown by staff, hour or channel says the source lacks ticket data, which held sales do not
-- change.
--
-- The bodies are those of 20261203200000_read_rpcs_require_role.sql; only the no_data return changes.
-- No table, no write, no new grant (the readers keep theirs: create or replace).

-- 1. api.get_top_dishes ----------------------------------------------------------------------------------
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
    return app.sales_no_data(locs, r[1], r[2],
      case when metric in ('margin', 'margin_pct') then 'No costed dish sales for the period'
           else 'No dish sales loaded for the period' end);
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

-- 2. api.get_sales_breakdown -----------------------------------------------------------------------------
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
    if "by" in ('staff', 'hour', 'channel') then
      return app.rpc_error('no_data', format('The source has no ticket data to break sales down by %s', "by"), locs);
    end if;
    return app.sales_no_data(locs, r[1], r[2], 'No sales loaded for the period');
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

-- 3. api.get_food_cost_pct -------------------------------------------------------------------------------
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
    return app.sales_no_data(locs, r[1], r[2], 'No costed dish sales for the period');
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

-- 4. api.get_menu_engineering ----------------------------------------------------------------------------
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
    return app.sales_no_data(locs, r[1], r[2], 'No costed dish sales for the period');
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
