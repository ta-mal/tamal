-- TM-1389: every closed bill left out of sales is said, not only the held ones. No contract shape change and no figure
-- changes: one more sentence of quality.missing_es, one per branch, for the closed bills the sales projection left out
-- (pos_sales_gap 'refused', 'out_of_window', 'out_of_bounds') that have no counting ticket. One sentence for the three, since
-- the owner can do the same for each: the hourly job retries them, and what stays needs support. `missing` is not said.
-- app.income_statement_gaps is as 20261222130000_income_statement_left_out.sql and app.read_income_statement as
-- 20261222160000_card_terminals.sql but for that; both keep their grants (`create or replace`).

create or replace function app.income_statement_gaps(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (day date, gap text, ref uuid, amount bigint)
language sql stable security definer set search_path = ''
as $$
  with facts as (
    -- the orders whose sales are facts, as app.income_statement_days reads them
    select o.id as order_id, o.location_id, o.business_date as day
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id and sr.kind = 'mermia_pos'
    join public.pos_order o on o.tenant_id = t.tenant_id and o.location_id = t.location_id
     and o.id = (case when t.external_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t.external_id::uuid end)
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only and o.status = 'closed'
  ), moves as (
    -- a sale and its return by the order's day, waste and counts by their own
    select f.location_id, f.day, m.ingredient_id, 'sale' as grp, m.qty_delta, m.value
    from facts f
    join public.stock_movement m on m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_id = f.order_id
     and m.kind in ('sale', 'sale_return')
    union all
    select m.location_id, m.business_date, m.ingredient_id, m.kind::text, m.qty_delta, m.value
    from public.stock_movement m
    where m.tenant_id = p_tenant and m.location_id = any (p_locs) and m.kind in ('waste', 'count_adjustment')
      and m.business_date between p_start and p_end
  )
  select x.day, 'no_price', x.ingredient_id, null::bigint
  from moves x
  where x.value is null
  group by x.location_id, x.day, x.ingredient_id, x.grp
  having sum(x.qty_delta) <> 0
  union all
  select f.day, 'not_depleted', l.id, null::bigint
  from facts f
  join public.pos_order_line l on l.tenant_id = p_tenant and l.order_id = f.order_id and l.superseded_by is null
   and (l.void_at is null or l.void_was_prepared)
  join public.sale_depletion_failure x on x.tenant_id = p_tenant and x.line_id = l.id
  where not exists (select 1 from public.stock_movement m
                    where m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale')
  union all
  -- a draft, a reversed purchase and the document that reverses one are not purchases
  select p.document_date, 'unlinked_purchase', pl.id,
         coalesce(pl.line_total, round(pl.qty * pl.unit_price_net * 100))::bigint
  from public.purchase_doc p
  join public.purchase_line pl on pl.tenant_id = p.tenant_id and pl.purchase_doc_id = p.id and pl.ingredient_id is null
  where p.tenant_id = p_tenant and p.location_id = any (p_locs) and p.document_date between p_start and p_end
    and p.status = 'confirmed' and p.reverses_purchase_id is null
    and not exists (select 1 from public.purchase_doc r where r.tenant_id = p_tenant and r.reverses_purchase_id = p.id)
  union all
  -- closed and with no ticket that counts (a change of a counted order keeps its last clean facts): held for review, or left
  -- out by the sales projection. One row per order in pos_sales_gap, so a bill is in one of the two only. A left-out bill
  -- carries its total unless no bill can be that large (app.pos_sales_bounds: 100000000)
  select g.business_date, case when g.reason like 'held: %' then 'held_order' else 'left_out_order' end, g.order_id,
         case when g.reason in ('refused', 'out_of_window') and o.total <= 100000000 then o.total end
  from public.pos_sales_gap g
  join public.pos_order o on o.tenant_id = g.tenant_id and o.id = g.order_id and o.status = 'closed'
  where g.tenant_id = p_tenant and g.location_id = any (p_locs) and g.business_date between p_start and p_end
    and (g.reason like 'held: %'
         or (g.reason in ('refused', 'out_of_window', 'out_of_bounds')
             -- emptied into another bill: its lines are sold there
             and not (o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id))))
    and not exists (select 1 from public.sale_ticket t
                    where t.tenant_id = p_tenant and t.location_id = g.location_id and t.business_date = g.business_date
                      and t.external_id = g.order_id::text and t.status = 'paid' and not t.voids_only)
$$;

create or replace function app.read_income_statement(p_start date, p_end date, p_location uuid, p_granularity text)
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
           coalesce(sum(r.waste_value), 0)::bigint as waste, coalesce(sum(r.sales_no_recipe), 0)::bigint as no_recipe,
           coalesce(sum(r.inventory_shortage), 0)::bigint as shortage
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
           sum(d.waste) as waste, sum(d.no_recipe) as no_recipe,
           sum(d.shortage) as shortage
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
  ), part_rows as (
    select r.day, (p.value ->> 'terminal_id')::uuid as terminal_id, sum((p.value ->> 'charged')::bigint)::bigint as charged,
           sum((p.value ->> 'fee')::bigint)::bigint as fee
    from r cross join lateral jsonb_array_elements(r.card_parts) p (value) group by r.day, 2
  ), part_sums as (
    select b.kind, b.ps, b.pe, c.terminal_id, sum(c.charged)::bigint as charged, sum(c.fee)::bigint as fee
    from buckets b join part_rows c on c.day = b.day group by b.kind, b.ps, b.pe, c.terminal_id
  ), part_json as (
    -- what each terminal charged and keeps (no terminal: at the general percentage); the fees add up to the line's card_fees
    select s.kind, s.ps, s.pe,
           jsonb_agg(jsonb_build_object('terminal_id', s.terminal_id, 'name', ct.name,
                       'fee_pct', trim_scale(coalesce(ct.fee_pct, app.card_fee_pct(w.tenant_id)))::text,
                       'charged', s.charged, 'fee', s.fee) order by s.fee desc, ct.name nulls last, s.terminal_id) as parts
    from part_sums s
    left join public.card_terminal ct on ct.tenant_id = w.tenant_id and ct.id = s.terminal_id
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
  ), gap_rows as (
    select * from app.income_statement_gaps(w.tenant_id, locs, p_start, p_end)
  ), gaps as (
    select b.kind, b.ps, b.pe,
           count(distinct g.ref) filter (where g.gap = 'no_price') as no_price,
           count(distinct g.ref) filter (where g.gap = 'not_depleted') as not_depleted,
           coalesce(sum(g.amount) filter (where g.gap = 'unlinked_purchase'), 0) as unlinked,
           count(distinct g.ref) filter (where g.gap = 'held_order') as held
    from buckets b join gap_rows g on g.day = b.day group by b.kind, b.ps, b.pe
  ), left_out as (
    -- TM-1389: by branch; `amount` sums the `known` bills only, `big` are those whose total is not said
    select b.kind, b.ps, b.pe, li.id as location_id, li.name, count(g.amount) as known, sum(g.amount) as amount,
           count(*) - count(g.amount) as big, count(*) as n
    from buckets b
    join gap_rows g on g.day = b.day and g.gap = 'left_out_order'
    join public.pos_order o on o.tenant_id = w.tenant_id and o.id = g.ref
    join loc_info li on li.id = o.location_id
    group by b.kind, b.ps, b.pe, li.id, li.name
  ), left_json as (
    select x.kind, x.ps, x.pe,
           jsonb_agg(case when x.known > 0 then x.known else x.big end
                     || case when case when x.known > 0 then x.known else x.big end = 1 then ' cuenta cerrada'
                             else ' cuentas cerradas' end
                     || case when cardinality(locs) = 1 then '' else ' de ' || x.name end
                     || case when x.known = 0 then ' con cantidades demasiado grandes'
                             else ' por ' || regexp_replace(app.fmt_money(x.amount::bigint), '\.00$', '') || ' con IVA'
                                  || case when x.big > 0 then ' y ' || x.big || ' más con cantidades demasiado grandes'
                                          else '' end end
                     || case when x.n = 1 then ' no suma ventas ni costos: si sigue así mañana, avisa a soporte'
                             else ' no suman ventas ni costos: si siguen así mañana, avisa a soporte' end
                     order by x.name, x.location_id) as sentences
    from left_out x group by x.kind, x.ps, x.pe
  ), shaped as (
    select s.kind, s.ps, s.pe,
           s.net_sales, s.cogs, s.expenses, s.payroll, s.card_fees, s.tips, s.discounts, s.waste, s.shortage, s.no_recipe,
           coalesce(gp.no_price, 0) as no_price, coalesce(gp.not_depleted, 0) as not_depleted,
           coalesce(gp.unlinked, 0) as unlinked, coalesce(gp.held, 0) as held,
           coalesce(lo.sentences, '[]'::jsonb) as left_out,
           s.net_sales - s.cogs - s.waste - s.shortage as gross_profit,
           s.net_sales - s.cogs - s.waste - s.shortage - s.expenses - s.payroll - s.card_fees as net_profit,
           case when s.net_sales > 0 then round(100.0 * s.no_recipe / s.net_sales, 4) else 0 end as no_recipe_pct,
           case when s.net_sales > 0
                then round(100.0 * (s.net_sales - s.cogs - s.waste - s.shortage - s.expenses - s.payroll - s.card_fees) / s.net_sales, 4) end as margin,
           coalesce(cj.cats, '[]'::jsonb) as cats, coalesce(pj.parts, '[]'::jsonb) as parts, coalesce(ru.sentences, '[]'::jsonb) || coalesce(ir.sentences, '[]'::jsonb) || coalesce(ng.sentences, '[]'::jsonb)
             || coalesce((select to_jsonb('Estoy recalculando las ventas ' || x.w || ' por el cambio de fecha de inicio de Tamal; estas cifras pueden cambiar.')
                          from (select app.sales_recounting_words(locs, s.ps, s.pe) as w) x where x.w is not null), '[]'::jsonb) as sentences
    from sums s
    left join cat_json cj on (cj.kind, cj.ps, cj.pe) = (s.kind, s.ps, s.pe)
    left join part_json pj on (pj.kind, pj.ps, pj.pe) = (s.kind, s.ps, s.pe)
    left join runs ru on (ru.kind, ru.ps, ru.pe) = (s.kind, s.ps, s.pe)
    left join import_runs ir on (ir.kind, ir.ps, ir.pe) = (s.kind, s.ps, s.pe)
    left join neg_runs ng on (ng.kind, ng.ps, ng.pe) = (s.kind, s.ps, s.pe)
    left join gaps gp on (gp.kind, gp.ps, gp.pe) = (s.kind, s.ps, s.pe)
    left join left_json lo on (lo.kind, lo.ps, lo.pe) = (s.kind, s.ps, s.pe)
  ), periods as (
    select z.kind, z.ps,
           jsonb_build_object(
             'start', z.ps, 'end', z.pe,
             'lines', jsonb_build_object(
               'net_sales', z.net_sales, 'cost_of_goods', z.cogs, 'gross_profit', z.gross_profit,
               'expenses_by_category', z.cats, 'expenses', z.expenses, 'payroll', z.payroll, 'card_fees', z.card_fees,
               'card_fees_by_terminal', z.parts,
               'net_profit', z.net_profit,
               -- a margin the contract's percent cannot hold is left out, as a dish's food cost %: judged on the ROUNDED value (-999.99995
               -- rounds to -1000.0000, which Pct refuses)
               'net_margin_pct', case when z.margin between -999.9999 and 999.9999 then z.margin::text end,
               'tips', z.tips, 'discounts', z.discounts, 'waste_value', z.waste, 'inventory_shortage', z.shortage),
             'quality', jsonb_build_object(
               'cogs_basis', 'theoretical', 'sales_without_recipe_pct', z.no_recipe_pct::text,
               'missing_es', z.sentences
                 || case when z.no_recipe_pct >= 10
                      then to_jsonb('Margen poco confiable: ' || round(z.no_recipe_pct)::int || ' % de las ventas no tiene receta')
                    when z.no_recipe > 0
                      then to_jsonb(regexp_replace(app.fmt_money(z.no_recipe), '\.00$', '') || ' de ventas sin receta: su costo cuenta como $0')
                    else '[]'::jsonb end
                 || case when z.no_price = 0 then '[]'::jsonb
                      else to_jsonb(z.no_price || case when z.no_price = 1 then ' insumo' else ' insumos' end
                                    || ' sin precio: su costo cuenta como $0') end
                 || case when z.not_depleted = 0 then '[]'::jsonb
                      else to_jsonb(z.not_depleted || case when z.not_depleted = 1 then ' línea de venta no se descontó'
                                                           else ' líneas de venta no se descontaron' end
                                    || ' del inventario: su costo cuenta como $0') end
                 || case when z.unlinked = 0 then '[]'::jsonb
                      else to_jsonb(regexp_replace(app.fmt_money(z.unlinked), '\.00$', '')
                                    || ' de compras sin insumo no se restan: captúralas como gasto') end
                 || case when z.held = 0 then '[]'::jsonb
                      else to_jsonb(z.held || case when z.held = 1 then ' cuenta en revisión no suma'
                                                   else ' cuentas en revisión no suman' end
                                    || ' ventas ni costos') end
                 || z.left_out)) as j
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
