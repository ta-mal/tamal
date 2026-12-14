-- TM-196: the back office reads the real profit per day, week and month (`GET /v1/finance/income-statement`).
--
-- Everything is computed PER DAY, per location, in centavos, and a period adds up whole days, so the lines add up exactly to
-- net_profit at every granularity (gross_profit - expenses - payroll - card_fees, no rounding between days and periods).
--
-- WHICH SALES COUNT (decision of 2026-12-13): the same source as the rest of the product, app.v_daily_sales (which days have sales, net_sales,
-- discounts) and app.v_item_sales_daily (the dishes). That source already applies the SR / POS cut-over, the holds (a flagged order is not a
-- fact until a person clears it) and the merges, and it counts CLOSED orders only (a closed order is a `paid` ticket; an open one has no
-- facts). Its net_sales is AFTER discounts and WITHOUT tips but WITH IVA, so the IVA is taken out of each day with the most exact figure the
-- data has, ONE rounding per location and day:
--   - a ticket day: the sum of its paid tickets' total - tax (a POS ticket's own IVA, money rule 5; an import's tax only when it is between 1
--     and the total, else total / (1 + the tenant's default rate));
--   - an aggregate day (SR "ventas por día"): net_sales - the file's own daily_sales_agg.tax when it is between 0 and net_sales, else net_sales / (1 + the tenant's default rate);
--   - a day with dish rows and no row in v_daily_sales (a "products sold" upload with no daily sales; app.sales_totals counts these days too):
--     the sum of the dishes' net / (1 + their rate): the latest menu price row of the day, and a price with no rate of its own is the TENANT's
--     default (tenant.settings default_tax_rate, 0.16 when the setting is absent, as the POS push reads it), never a constant.
--   discounts (memo) = the view's discounts x (net_sales without IVA / net_sales with it) of the same day, the tenant's rate on a day with none.
-- app.income_statement_days(tenant, locations, start, end): one row per (location, day of the range), every day, with:
--   net_sales     as above, without IVA, after discounts, without tips.
--   discounts     (memo) round(v_daily_sales.discounts x the same factor): without IVA, like net_sales.
--   cost_of_goods (theoretical) the stock movements 'sale' and 'sale_return' at their value, sale minus return, ONLY of POS orders that are
--                 facts (a paid ticket of the POS source: closed, not held, after the cut-over). An open order's cost waits until it closes.
--                 Both are dated with the ORDER's business day, as its sale is (so a line sent after the cut-off cannot move its cost to
--                 the next day, and a return stays on the day of the sale it gives back: a void after the shift never makes a negative day).
--   expenses      one-off expenses (public.expense, by business_date) plus app.daily_fixed_cost; expense_cats says it by category.
--   payroll       app.daily_payroll.
--   card_fees     the payments by 'card' that were not reversed, of those same orders, by the order's business day: round(sum(amount + tip)
--                 x app.card_fee_pct / 100 x app.card_fee_iva_factor), half up, ONE rounding per location and day.
--   tips          (memo) the tips of those payments that were not reversed, any method.
--   waste_value   (memo) the 'waste' movements at their value (by their own business day).
--   sales_no_recipe the part of net_sales whose dish had no recipe of record that day (app.recipe_of_record, once per dish and day), by the dishes' share.
--   is_negative   the view's own net_sales of the day is negative (a bad import): the day counts as 0 and the statement says so.
--   is_open       the day is not one of the location's closed weekdays.
--   is_import     the day has sales and they are not the POS's (Soft Restaurant files): no recipe cost and no card payments exist for it, so
--                 cost_of_goods and card_fees are 0 there and the statement says so (quality.missing_es).
--   Internal: not executable by any client role.
-- app.read_income_statement(start, end, location, granularity): finance.read on an account session (else 42501 = 403).
--   A location outside the caller's scope, or another tenant's, is P0002 = 404; none given is the SUM of every location in scope.
--   start after end, or more than 366 days, is 22023 = 422. granularity: day | week (Monday to Sunday) | month | total; weeks and
--   months are cut to [start, end]; 'total' is one period, and the answer's `total` is always the whole range.
--   Returns the contract's IncomeStatement as jsonb (percent points as strings, as the contract has them). net_margin_pct is null with no
--   sales, and also when the ROUNDED value would pass +-999.9999 (the contract's Pct cannot hold it).
--   quality.missing_es, per location:
--   - each run of consecutive OPEN days (a closed weekday does not break a run) with no payroll, up to the location's business today
--     (app.menu_business_day: a future day is never missing): "Falta la nómina del 1 al 7 de diciembre" (app.payroll_dates_es);
--   - each run of days of imported sales (SR; a closed weekday with imported sales is in it): "Sin costo de lo vendido ni comisiones del 1
--     al 15 de octubre (ventas importadas de Soft Restaurant)";
--   - each run of days whose sales the view has below zero: "Ventas negativas el 10 de marzo: revisa la importación" (counted as 0);
--   - the days of the period being re-counted (a move of the Tamal start date, app.sales_recounting_words over the POS days, up to the
--     location's business today) stay in the figures, as in the other readers, with their sentence: "Estoy recalculando las ventas del 1 al 3
--     de diciembre por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.";
--   with one location in the answer that is the whole sentence; with several each one names its location ("Falta la nómina de Polanco
--   del 2 al 8 de marzo");
--   - from 10 % of the sales without a recipe: "Margen poco confiable: N % de las ventas no tiene receta".

create index stock_movement_day_idx on public.stock_movement (tenant_id, location_id, business_date);

create function app.income_statement_days(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (location_id uuid, day date, is_open boolean, is_import boolean, is_negative boolean, net_sales bigint, discounts bigint,
               cost_of_goods bigint, expenses bigint, expense_cats jsonb, payroll bigint, card_fees bigint, tips bigint,
               waste_value bigint, sales_no_recipe bigint)
language sql stable security definer set search_path = ''
as $$
  with d as (
    select l.id as location_id, g.d::date as day,
           not (l.closed_weekdays @> array[extract(isodow from g.d)::smallint]) as is_open
    from public.location l
    cross join lateral generate_series(p_start, p_end, interval '1 day') g (d)
    where l.tenant_id = p_tenant and l.id = any (p_locs)
  ), facts as (
    -- the POS orders whose sales are facts: a paid ticket of the POS source (closed, not held, after the cut-over), by the order's day
    select o.id as order_id, o.location_id, o.business_date as day
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id and sr.kind = 'mermia_pos'
    join public.pos_order o on o.tenant_id = t.tenant_id and o.location_id = t.location_id
     and o.id = (case when t.external_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t.external_id::uuid end)
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only and o.status = 'closed'
  ), cfg as (
    -- the tenant's default IVA rate: what a menu price with no rate of its own means (as the POS push reads it)
    select coalesce((tn.settings ->> 'default_tax_rate')::numeric, 0.16) as def from public.tenant tn where tn.id = p_tenant
  ), items as (
    -- the dishes of the product's view, each without its IVA at its own rate (the latest price row of the day; none or a null rate = the tenant's)
    select v.location_id, v.business_date as day, v.menu_item_id, v.net, v.net / (1 + coalesce(pr.rate, cfg.def)) as ex
    from app.v_item_sales_daily v
    cross join cfg
    left join lateral (
      select p.tax_rate as rate from public.menu_item_price p
      where p.tenant_id = p_tenant and p.menu_item_id = v.menu_item_id and p.location_id = v.location_id
        and p.effective_from <= v.business_date and (p.effective_to is null or p.effective_to >= v.business_date)
      order by p.effective_from desc, p.created_at desc limit 1
    ) pr on true
    where v.tenant_id = p_tenant and v.location_id = any (p_locs) and v.business_date between p_start and p_end
  ), rec as (
    -- one lookup per (dish, day), whatever the number of locations
    select u.menu_item_id, u.day, app.recipe_of_record(u.menu_item_id, null, u.day) is not null as has_recipe
    from (select distinct x.menu_item_id, x.day from items x) u
  ), dish_sums as (
    select x.location_id, x.day, sum(x.ex) as ex,
           coalesce(sum(x.ex) filter (where not r.has_recipe), 0) as ex_no_recipe
    from items x join rec r on r.menu_item_id = x.menu_item_id and r.day = x.day
    group by x.location_id, x.day
  ), tick_ex as (
    -- paid tickets of the day without their IVA: the POS's own (rule 5); an import's when it carries one, else at the tenant's rate
    select t.location_id, t.business_date as day,
           sum(case when sr.kind = 'mermia_pos' or t.tax between 1 and t.total then t.total - t.tax else t.total / (1 + cfg.def) end) as ex
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id
    cross join cfg
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only
    group by t.location_id, t.business_date
  ), agg_tax as (
    -- the IVA of the daily aggregate v_daily_sales picked (the latest applied batch of the day), as the file says it
    select distinct on (s.location_id, s.business_date) s.location_id, s.business_date as day, s.tax
    from public.daily_sales_agg s
    join public.import_batch b on b.tenant_id = s.tenant_id and b.id = s.batch_id and b.status = 'applied'
    where s.tenant_id = p_tenant and s.location_id = any (p_locs) and s.business_date between p_start and p_end
    order by s.location_id, s.business_date, b.applied_at desc, s.id desc
  ), day_ex as (
    -- every day with sales: the view's days, and the days with only dish rows (a "products sold" upload without the daily sales)
    select v.location_id, v.business_date as day, v.net_sales as gross, coalesce(v.discounts, 0) as disc,
           case v.grain when 'ticket' then te.ex else case when ag.tax between 0 and v.net_sales then v.net_sales - ag.tax else v.net_sales / (1 + cfg.def) end end as ex
    from app.v_daily_sales v
    cross join cfg
    left join tick_ex te on te.location_id = v.location_id and te.day = v.business_date
    left join agg_tax ag on ag.location_id = v.location_id and ag.day = v.business_date
    where v.tenant_id = p_tenant and v.location_id = any (p_locs) and v.business_date between p_start and p_end
    union all
    select s.location_id, s.day, 0, 0, s.ex from dish_sums s
    where not exists (select 1 from app.v_daily_sales v
                      where v.tenant_id = p_tenant and v.location_id = s.location_id and v.business_date = s.day)
  ), sales as (
    -- ONE rounding per location and day
    select x.location_id, x.day,
           case when x.gross < 0 then 0 else round(x.ex)::bigint end as net_sales,
           case when x.gross < 0 then 0 else round(x.disc * case when x.gross > 0 then x.ex / x.gross else 1 / (1 + cfg.def) end)::bigint end as discounts,
           case when x.gross < 0 then 0 else round(x.ex * coalesce(s.ex_no_recipe / nullif(s.ex, 0), 0))::bigint end as no_recipe,
           x.gross < 0 as is_negative,
           not exists (select 1 from facts f where f.location_id = x.location_id and f.day = x.day) as is_import
    from day_ex x
    cross join cfg
    left join dish_sums s on s.location_id = x.location_id and s.day = x.day
  ), stock as (
    select f.location_id, f.day,
           coalesce(-sum(m.value), 0)::bigint as cogs
    from facts f
    join public.stock_movement m on m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_id = f.order_id
     and m.kind in ('sale', 'sale_return')
    group by f.location_id, f.day
  ), waste as (
    select m.location_id, m.business_date as day, coalesce(-sum(m.value), 0)::bigint as waste
    from public.stock_movement m
    where m.tenant_id = p_tenant and m.location_id = any (p_locs) and m.kind = 'waste' and m.business_date between p_start and p_end
    group by m.location_id, m.business_date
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
    select f.location_id, f.day,
           sum(y.amount + y.tip) filter (where y.method = 'card') as card_base,
           sum(y.tip) as tips
    from facts f
    join public.pos_payment y on y.tenant_id = p_tenant and y.order_id = f.order_id and y.reversal_at is null
    group by f.location_id, f.day
  )
  select d.location_id, d.day, d.is_open, coalesce(s.is_import, false), coalesce(s.is_negative, false),
         coalesce(s.net_sales, 0), coalesce(s.discounts, 0), coalesce(k.cogs, 0),
         coalesce(x.expenses, 0), coalesce(x.cats, '{}'::jsonb), coalesce(w.amount, 0),
         coalesce(round(y.card_base * app.card_fee_pct(p_tenant) / 100 * app.card_fee_iva_factor())::bigint, 0),
         coalesce(y.tips, 0)::bigint, coalesce(z.waste, 0), coalesce(s.no_recipe, 0)
  from d
  left join sales s on s.location_id = d.location_id and s.day = d.day
  left join stock k on k.location_id = d.location_id and k.day = d.day
  left join waste z on z.location_id = d.location_id and z.day = d.day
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
    raise exception 'The date range is not valid.' using errcode = '22023';
  end if;
  if p_end < p_start then
    raise exception 'The date range is not valid.' using errcode = '22023', detail = 'end',
      hint = 'La fecha final no puede ser anterior a la inicial.';
  end if;
  if p_end - p_start + 1 > 366 then
    raise exception 'The date range is longer than 366 days.' using errcode = '22023', detail = 'end',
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
  loc_info as (
    select l.id, l.name, app.menu_business_day(w.tenant_id, l.id) as today
    from public.location l where l.tenant_id = w.tenant_id and l.id = any (locs)
  ),
  day_rows as (
    -- every day of the range has a row, even with no location in scope (the answer always has its total)
    select g.d::date as day, coalesce(sum(r.net_sales), 0)::bigint as net_sales,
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
    -- each location's open days of each period up to its business today; a run of them with no payroll is one island, a day with
    -- payroll starts the next
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.payroll = 0 as missing,
           count(*) filter (where r.payroll > 0) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
    where r.is_open and b.day <= li.today
  ), runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg(case when cardinality(locs) = 1 then 'Falta la nómina ' || app.payroll_dates_es(o.first_day, o.last_day)
                          else 'Falta la nómina de ' || o.name || ' ' || app.payroll_dates_es(o.first_day, o.last_day) end
                     order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from open_days x where x.missing group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), import_days as (
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.is_import,
           count(*) filter (where not r.is_import) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
    where r.is_open or r.is_import  -- a closed weekday with imported sales is in the run, one with none does not break it
  ), import_runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg('Sin costo de lo vendido ni comisiones '
                     || case when cardinality(locs) = 1 then '' else 'de ' || o.name || ' ' end
                     || app.payroll_dates_es(o.first_day, o.last_day) || ' (ventas importadas de Soft Restaurant)'
                     order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from import_days x where x.is_import group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), neg_days as (
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, b.day, r.is_negative,
           count(*) filter (where not r.is_negative) over (partition by b.kind, b.ps, b.pe, li.id order by b.day) as island
    from buckets b
    join r on r.day = b.day
    join loc_info li on li.id = r.location_id
  ), neg_runs as (
    select o.kind, o.ps, o.pe,
           jsonb_agg('Ventas negativas '
                     || case when cardinality(locs) = 1 then '' else 'de ' || o.name || ' ' end
                     || case when o.first_day = o.last_day then regexp_replace(app.payroll_dates_es(o.first_day, o.last_day), '^del ', 'el ')
                             else app.payroll_dates_es(o.first_day, o.last_day) end
                     || ': revisa la importación' order by o.first_day, o.name, o.location_id) as sentences
    from (select x.kind, x.ps, x.pe, x.location_id, x.name, min(x.day) as first_day, max(x.day) as last_day
          from neg_days x where x.is_negative group by x.kind, x.ps, x.pe, x.location_id, x.name, x.island) o
    group by o.kind, o.ps, o.pe
  ), shaped as (
    select s.kind, s.ps, s.pe,
           s.net_sales, s.cogs, s.expenses, s.payroll, s.card_fees, s.tips, s.discounts, s.waste,
           s.net_sales - s.cogs as gross_profit,
           s.net_sales - s.cogs - s.expenses - s.payroll - s.card_fees as net_profit,
           case when s.net_sales > 0 then round(100.0 * s.no_recipe / s.net_sales, 4) else 0 end as no_recipe_pct,
           case when s.net_sales > 0
                then round(100.0 * (s.net_sales - s.cogs - s.expenses - s.payroll - s.card_fees) / s.net_sales, 4) end as margin,
           coalesce(cj.cats, '[]'::jsonb) as cats, coalesce(ru.sentences, '[]'::jsonb) || coalesce(ir.sentences, '[]'::jsonb) || coalesce(ng.sentences, '[]'::jsonb)
             || coalesce((select to_jsonb('Estoy recalculando las ventas ' || x.w || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.')
                          from (select app.sales_recounting_words(locs, s.ps, s.pe) as w) x where x.w is not null), '[]'::jsonb) as sentences
    from sums s
    left join cat_json cj on (cj.kind, cj.ps, cj.pe) = (s.kind, s.ps, s.pe)
    left join runs ru on (ru.kind, ru.ps, ru.pe) = (s.kind, s.ps, s.pe)
    left join import_runs ir on (ir.kind, ir.ps, ir.pe) = (s.kind, s.ps, s.pe)
    left join neg_runs ng on (ng.kind, ng.ps, ng.pe) = (s.kind, s.ps, s.pe)
  ), periods as (
    select z.kind, z.ps,
           jsonb_build_object(
             'start', z.ps, 'end', z.pe,
             'lines', jsonb_build_object(
               'net_sales', z.net_sales, 'cost_of_goods', z.cogs, 'gross_profit', z.gross_profit,
               'expenses_by_category', z.cats, 'expenses', z.expenses, 'payroll', z.payroll, 'card_fees', z.card_fees,
               'net_profit', z.net_profit,
               -- a margin the contract's percent cannot hold is left out, as a dish's food cost %: judged on the ROUNDED value (-999.99995
               -- rounds to -1000.0000, which Pct refuses)
               'net_margin_pct', case when z.margin between -999.9999 and 999.9999 then z.margin::text end,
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
