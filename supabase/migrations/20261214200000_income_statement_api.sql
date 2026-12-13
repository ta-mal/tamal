-- TM-196: the back office reads the real profit per day, week and month (`GET /v1/finance/income-statement`).
--
-- Everything is computed PER DAY, per location, in centavos, and a period adds up whole days, so the lines add up exactly to
-- net_profit at every granularity (gross_profit - expenses - payroll - card_fees, no rounding between days and periods).
-- app.income_statement_days(tenant, locations, start, end): one row per (location, day of the range), every day, with:
--   net_sales     the live lines (not voided, not superseded) of the orders that are not cancelled, by the ORDER's business_date, without
--                 IVA and after discounts: line.net - line.tax (the line's own IVA, as the POS computed it: round(net / (1 + rate))). Tips
--                 are not in it.
--   discounts     (memo) the discounts of those lines without IVA, so that net_sales + discounts = the gross without IVA:
--                 round(gross / (1 + rate)) - (net - tax), per line.
--   cost_of_goods (theoretical) the stock movements 'sale' and 'sale_return' (what the recipes say was used) at their value: sale minus
--                 return. A return counts on the day of the SALE it gives back (a void after the shift must not make a negative day).
--   expenses      one-off expenses (public.expense, by business_date) plus app.daily_fixed_cost; expense_cats says it by category.
--   payroll       app.daily_payroll.
--   card_fees     the payments by 'card' that were not reversed, by the order's business_date: round(sum(amount + tip) x
--                 app.card_fee_pct / 100 x app.card_fee_iva_factor), half up, ONE rounding per location and day.
--   tips          (memo) the tips of the payments that were not reversed, any method.
--   waste_value   (memo) the 'waste' movements at their value.
--   sales_no_recipe the part of net_sales whose dish had no recipe of record on that day (app.recipe_of_record).
--   is_open       the day is not one of the location's closed weekdays.
--   Internal: not executable by any client role.
-- app.read_income_statement(start, end, location, granularity): finance.read on an account session (else 42501 = 403).
--   A location outside the caller's scope, or another tenant's, is P0002 = 404; none given is the SUM of every location in scope.
--   start after end, or more than 366 days, is 22023 = 422. granularity: day | week (Monday to Sunday) | month | total; weeks and
--   months are cut to [start, end]; 'total' is one period, and the answer's `total` is always the whole range.
--   Returns the contract's IncomeStatement as jsonb (percent points as strings, as the contract has them). net_margin_pct is null with no
--   sales, and also when it would pass +-999.9999 (the contract's Pct cannot hold it).
--   quality.missing_es: each run of consecutive OPEN days (a closed weekday does not break a run) with no payroll, "Falta la nómina del 1 al 7 de
--   diciembre" (app.payroll_dates_es); a day counts as open when any location in the sum is open, and as with payroll when the sum is above 0.
--   From 10 % of the sales without a recipe it adds "Margen poco confiable: N % de las ventas no tiene receta".

create index stock_movement_day_idx on public.stock_movement (tenant_id, location_id, business_date);

create function app.income_statement_days(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (location_id uuid, day date, is_open boolean, net_sales bigint, discounts bigint, cost_of_goods bigint,
               expenses bigint, expense_cats jsonb, payroll bigint, card_fees bigint, tips bigint, waste_value bigint,
               sales_no_recipe bigint)
language sql stable security definer set search_path = ''
as $$
  with d as (
    select l.id as location_id, g.d::date as day,
           not (l.closed_weekdays @> array[extract(isodow from g.d)::smallint]) as is_open
    from public.location l
    cross join lateral generate_series(p_start, p_end, interval '1 day') g (d)
    where l.tenant_id = p_tenant and l.id = any (p_locs)
  ), dishes as (
    select o.location_id, o.business_date as day, l.menu_item_id,
           sum(l.net - l.tax) as net_ex,
           sum(round(l.gross / (1 + l.tax_rate)) - (l.net - l.tax)) as disc_ex
    from public.pos_order o
    join public.pos_order_line l on l.tenant_id = o.tenant_id and l.order_id = o.id
    where o.tenant_id = p_tenant and o.location_id = any (p_locs) and o.business_date between p_start and p_end
      and o.status <> 'cancelled' and l.void_at is null and l.superseded_by is null
    group by o.location_id, o.business_date, l.menu_item_id
  ), sales as (
    select x.location_id, x.day, sum(x.net_ex)::bigint as net_sales, sum(x.disc_ex)::bigint as discounts,
           coalesce(sum(x.net_ex) filter (where app.recipe_of_record(x.menu_item_id, null, x.day) is null), 0)::bigint as no_recipe
    from dishes x group by x.location_id, x.day
  ), moves as (
    -- a return is dated as the sale it gives back; a return of a sale after the range's end still belongs to the range
    select m.location_id, coalesce(s.business_date, m.business_date) as day, m.kind, m.value
    from public.stock_movement m
    left join public.stock_movement s
      on m.kind = 'sale_return' and s.tenant_id = m.tenant_id and s.kind = 'sale' and s.source_type = 'order_line'
     and s.source_line_id = m.source_line_id and s.ingredient_id = m.ingredient_id
    where m.tenant_id = p_tenant and m.location_id = any (p_locs)
      and ((m.kind in ('sale', 'waste') and m.business_date between p_start and p_end)
        or (m.kind = 'sale_return' and m.business_date >= p_start))
  ), stock as (
    select v.location_id, v.day,
           coalesce(-sum(v.value) filter (where v.kind in ('sale', 'sale_return')), 0)::bigint as cogs,
           coalesce(-sum(v.value) filter (where v.kind = 'waste'), 0)::bigint as waste
    from moves v where v.day between p_start and p_end group by v.location_id, v.day
  ), cats as (
    select u.location_id, u.day, u.category_id, sum(u.amount)::bigint as amount
    from (
      select e.location_id, e.business_date as day, e.category_id, e.amount
      from public.expense e
      where e.tenant_id = p_tenant and e.location_id = any (p_locs) and e.business_date between p_start and p_end
      union all
      select f.location_id, f.day, f.category_id, f.amount
      from unnest(p_locs) loc (id) cross join lateral (
        select loc.id as location_id, c.day, c.category_id, c.amount
        from app.daily_fixed_cost(p_tenant, loc.id, p_start, p_end) c) f
    ) u
    group by u.location_id, u.day, u.category_id
  ), spend as (
    select c.location_id, c.day, sum(c.amount)::bigint as expenses,
           jsonb_object_agg(c.category_id, c.amount) as cats
    from cats c group by c.location_id, c.day
  ), pay as (
    select loc.id as location_id, p.day, p.amount
    from unnest(p_locs) loc (id) cross join lateral app.daily_payroll(p_tenant, loc.id, p_start, p_end) p
  ), pays as (
    select o.location_id, o.business_date as day,
           sum(y.amount + y.tip) filter (where y.method = 'card') as card_base,
           sum(y.tip) as tips
    from public.pos_payment y
    join public.pos_order o on o.tenant_id = y.tenant_id and o.id = y.order_id
    where y.tenant_id = p_tenant and o.location_id = any (p_locs) and o.business_date between p_start and p_end
      and y.reversal_at is null
    group by o.location_id, o.business_date
  )
  select d.location_id, d.day, d.is_open,
         coalesce(s.net_sales, 0), coalesce(s.discounts, 0), coalesce(k.cogs, 0),
         coalesce(x.expenses, 0), coalesce(x.cats, '{}'::jsonb), coalesce(w.amount, 0),
         coalesce(round(y.card_base * app.card_fee_pct(p_tenant) / 100 * app.card_fee_iva_factor())::bigint, 0),
         coalesce(y.tips, 0)::bigint, coalesce(k.waste, 0), coalesce(s.no_recipe, 0)
  from d
  left join sales s on s.location_id = d.location_id and s.day = d.day
  left join stock k on k.location_id = d.location_id and k.day = d.day
  left join spend x on x.location_id = d.location_id and x.day = d.day
  left join pay w on w.location_id = d.location_id and w.day = d.day
  left join pays y on y.location_id = d.location_id and y.day = d.day
  order by d.day, d.location_id
$$;

create function app.read_income_statement(p_start date, p_end date, p_location uuid, p_granularity text)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
  locs uuid[];
  result jsonb;
begin
  w := app.finance_actor('finance.read');
  if p_start is null or p_end is null or p_granularity not in ('day', 'week', 'month', 'total') then
    raise exception 'start, end and a granularity are needed' using errcode = '22023';
  end if;
  if p_end < p_start then
    raise exception 'end is not before start' using errcode = '22023', detail = 'end',
      hint = 'La fecha final no puede ser anterior a la inicial.';
  end if;
  if p_end - p_start + 1 > 366 then
    raise exception 'a range is at most 366 days' using errcode = '22023', detail = 'end',
      hint = 'Pide como máximo 366 días.';
  end if;
  if p_location is not null then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, p_location);
    locs := array[p_location];
  else
    select coalesce(array_agg(l.id), '{}') into locs from public.location l
    where l.tenant_id = w.tenant_id and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, l.id);
  end if;

  with r as (select * from app.income_statement_days(w.tenant_id, locs, p_start, p_end)),
  day_rows as (
    -- every day of the range has a row, even with no location in scope (the answer always has its total)
    select g.d::date as day, coalesce(bool_or(r.is_open), false) as is_open, coalesce(sum(r.net_sales), 0)::bigint as net_sales,
           coalesce(sum(r.discounts), 0)::bigint as discounts, coalesce(sum(r.cost_of_goods), 0)::bigint as cogs,
           coalesce(sum(r.expenses), 0)::bigint as expenses, coalesce(sum(r.payroll), 0)::bigint as payroll,
           coalesce(sum(r.card_fees), 0)::bigint as card_fees, coalesce(sum(r.tips), 0)::bigint as tips,
           coalesce(sum(r.waste_value), 0)::bigint as waste, coalesce(sum(r.sales_no_recipe), 0)::bigint as no_recipe
    from generate_series(p_start, p_end, interval '1 day') g (d) left join r on r.day = g.d::date
    group by g.d
  ), cat_rows as (
    select r.day, c.key::uuid as category_id, sum(c.value::bigint)::bigint as amount
    from r cross join lateral jsonb_each_text(r.expense_cats) c (key, value) group by r.day, c.key
  ), buckets as (
    -- 'p': the periods of the granularity; 't': the whole range, always
    select 'p' as kind, g.day,
           case p_granularity when 'day' then g.day when 'week' then greatest(date_trunc('week', g.day)::date, p_start)
                              when 'month' then greatest(date_trunc('month', g.day)::date, p_start) else p_start end as ps,
           case p_granularity when 'day' then g.day when 'week' then least(date_trunc('week', g.day)::date + 6, p_end)
                              when 'month' then least((date_trunc('month', g.day) + interval '1 month - 1 day')::date, p_end)
                              else p_end end as pe
    from day_rows g
    union all
    select 't', g.day, p_start, p_end from day_rows g
  ), sums as (
    select b.kind, b.ps, b.pe, sum(d.net_sales) as net_sales, sum(d.discounts) as discounts, sum(d.cogs) as cogs,
           sum(d.expenses) as expenses, sum(d.payroll) as payroll, sum(d.card_fees) as card_fees, sum(d.tips) as tips,
           sum(d.waste) as waste, sum(d.no_recipe) as no_recipe
    from buckets b join day_rows d on d.day = b.day group by b.kind, b.ps, b.pe
  ), cat_sums as (
    select b.kind, b.ps, b.pe, c.category_id, sum(c.amount) as amount
    from buckets b join cat_rows c on c.day = b.day group by b.kind, b.ps, b.pe, c.category_id having sum(c.amount) <> 0
  ), cat_json as (
    select s.kind, s.ps, s.pe,
           jsonb_agg(jsonb_build_object('category_id', s.category_id, 'name', ec.name, 'amount', s.amount)
                     order by s.amount desc, ec.name, s.category_id) as cats
    from cat_sums s join public.expense_category ec on ec.tenant_id = w.tenant_id and ec.id = s.category_id
    group by s.kind, s.ps, s.pe
  ), open_days as (
    -- the open days of each period; a run of them with no payroll is one island, a day with payroll starts the next
    select b.kind, b.ps, b.pe, b.day, d.payroll = 0 as missing,
           count(*) filter (where d.payroll > 0) over (partition by b.kind, b.ps, b.pe order by b.day) as island
    from buckets b join day_rows d on d.day = b.day where d.is_open
  ), runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg('Falta la nómina ' || app.payroll_dates_es(o.first_day, o.last_day) order by o.first_day) as sentences
    from (select x.kind, x.ps, x.pe, min(x.day) as first_day, max(x.day) as last_day
          from open_days x where x.missing group by x.kind, x.ps, x.pe, x.island) o
    group by o.kind, o.ps, o.pe
  ), shaped as (
    select s.kind, s.ps, s.pe,
           s.net_sales, s.cogs, s.expenses, s.payroll, s.card_fees, s.tips, s.discounts, s.waste,
           s.net_sales - s.cogs as gross_profit,
           s.net_sales - s.cogs - s.expenses - s.payroll - s.card_fees as net_profit,
           case when s.net_sales > 0 then round(100.0 * s.no_recipe / s.net_sales, 4) else 0 end as no_recipe_pct,
           coalesce(cj.cats, '[]'::jsonb) as cats, coalesce(ru.sentences, '[]'::jsonb) as sentences
    from sums s
    left join cat_json cj on (cj.kind, cj.ps, cj.pe) = (s.kind, s.ps, s.pe)
    left join runs ru on (ru.kind, ru.ps, ru.pe) = (s.kind, s.ps, s.pe)
  ), periods as (
    select z.kind, z.ps,
           jsonb_build_object(
             'start', z.ps, 'end', z.pe,
             'lines', jsonb_build_object(
               'net_sales', z.net_sales, 'cost_of_goods', z.cogs, 'gross_profit', z.gross_profit,
               'expenses_by_category', z.cats, 'expenses', z.expenses, 'payroll', z.payroll, 'card_fees', z.card_fees,
               'net_profit', z.net_profit,
               -- a margin the contract's percent cannot hold (past +-999.9999, a tiny sale against a big cost) is left out, as a dish's food cost %
               'net_margin_pct', case when z.net_sales > 0 and abs(100.0 * z.net_profit / z.net_sales) < 1000
                                      then round(100.0 * z.net_profit / z.net_sales, 4)::text end,
               'tips', z.tips, 'discounts', z.discounts, 'waste_value', z.waste),
             'quality', jsonb_build_object(
               'cogs_basis', 'theoretical', 'sales_without_recipe_pct', z.no_recipe_pct::text,
               'missing_es', z.sentences || case when z.no_recipe_pct >= 10
                 then to_jsonb('Margen poco confiable: ' || round(z.no_recipe_pct)::int || ' % de las ventas no tiene receta')
                 else '[]'::jsonb end)) as j
    from shaped z
  )
  select jsonb_build_object(
           'location_id', p_location, 'start', p_start, 'end', p_end, 'granularity', p_granularity,
           'periods', coalesce((select jsonb_agg(p.j order by p.ps) from periods p where p.kind = 'p'), '[]'::jsonb),
           'total', (select p.j from periods p where p.kind = 't'))
  into result;
  return result;
end
$$;

revoke all on function app.income_statement_days(uuid, uuid[], date, date) from public, anon, authenticated, service_role;
revoke all on function app.read_income_statement(date, date, uuid, text) from public, anon, service_role;
grant execute on function app.read_income_statement(date, date, uuid, text) to authenticated;
