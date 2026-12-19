-- TM-1112: sales and theoretical cost per dish, for the Resumen's best and worst dishes (GET /v1/reports/dashboard).
-- Read-only; no table changes.
-- app.dish_performance(tenant, locations, start, end): one row per dish sold in the range, on the SAME basis as the income statement
--   (migrations/20261215120000_income_statement_api.sql), so the dish costs add up to its cost_of_goods for POS days:
--   net_sales    the view's net of the dish (app.v_item_sales_daily) without IVA at the dish's own rate (latest price row of the day; none or
--                a null rate = the tenant's default, 0.16 when the setting is absent), summed over the range, rounded ONCE per dish.
--   cost         -sum(stock_movement.value) of kinds 'sale' and 'sale_return' of the dish's order lines, ONLY of POS orders that are facts
--                (a paid ticket of the POS source: closed, not held), dated with the order's business day.
--   has_recipe   the dish had a recipe of record (app.recipe_of_record) on some day it sold.
--   Only (location, day)s with POS facts count: an import's days (Soft Restaurant) have no recipe cost, and would show a margin of 100 %.
--   Internal: not executable by any client role.
-- app.read_dish_performance(start, end, location): finance.read on an account session (else 42501 = 403), the statement's scope rules and
--   range checks (a location outside the scope is P0002 = 404; none given = every location in scope; 22023 = 422 for a bad range).
create function app.dish_performance(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (menu_item_id uuid, name text, units numeric, net_sales bigint, cost bigint, has_recipe boolean)
language sql stable security definer set search_path = ''
as $$
  with facts as (
    select o.id as order_id, o.location_id, o.business_date as day
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id and sr.kind = 'mermia_pos'
    join public.pos_order o on o.tenant_id = t.tenant_id and o.location_id = t.location_id
     and o.id = (case when t.external_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t.external_id::uuid end)
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only and o.status = 'closed'
  ), fact_days as (
    select distinct f.location_id, f.day from facts f
  ), cfg as (
    select coalesce((tn.settings ->> 'default_tax_rate')::numeric, 0.16) as def from public.tenant tn where tn.id = p_tenant
  ), items as (
    select v.location_id, v.business_date as day, v.menu_item_id, v.units, v.net / (1 + coalesce(pr.rate, cfg.def)) as ex
    from app.v_item_sales_daily v
    join fact_days d on d.location_id = v.location_id and d.day = v.business_date
    cross join cfg
    left join lateral (
      select p.tax_rate as rate from public.menu_item_price p
      where p.tenant_id = p_tenant and p.menu_item_id = v.menu_item_id and p.location_id = v.location_id
        and p.effective_from <= v.business_date and (p.effective_to is null or p.effective_to >= v.business_date)
      order by p.effective_from desc, p.created_at desc limit 1
    ) pr on true
    where v.tenant_id = p_tenant and v.location_id = any (p_locs) and v.business_date between p_start and p_end
  ), rec as (
    select u.menu_item_id, u.day, app.recipe_of_record(u.menu_item_id, null, u.day) is not null as has_recipe
    from (select distinct x.menu_item_id, x.day from items x) u
  ), sold as (
    select x.menu_item_id, sum(x.units) as units, sum(x.ex) as ex, bool_or(r.has_recipe) as has_recipe
    from items x join rec r on r.menu_item_id = x.menu_item_id and r.day = x.day
    group by x.menu_item_id
  ), costs as (
    select pl.menu_item_id, coalesce(-sum(m.value), 0)::bigint as cost
    from facts f
    join public.stock_movement m on m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_id = f.order_id
     and m.kind in ('sale', 'sale_return')
    join public.pos_order_line pl on pl.tenant_id = p_tenant and pl.id = m.source_line_id
    group by pl.menu_item_id
  )
  select s.menu_item_id, mi.name, s.units, greatest(round(s.ex), 0)::bigint, coalesce(c.cost, 0)::bigint, s.has_recipe
  from sold s
  join public.menu_item mi on mi.tenant_id = p_tenant and mi.id = s.menu_item_id
  left join costs c on c.menu_item_id = s.menu_item_id
  where s.units > 0
$$;

create function app.read_dish_performance(p_start date, p_end date, p_location uuid)
returns table (menu_item_id uuid, name text, units numeric, net_sales bigint, cost bigint, has_recipe boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
  locs uuid[];
begin
  w := app.finance_actor('finance.read');
  if p_start is null or p_end is null then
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
  return query select * from app.dish_performance(w.tenant_id, locs, p_start, p_end);
end
$$;

revoke all on function app.dish_performance(uuid, uuid[], date, date) from public, anon, authenticated, service_role;
revoke all on function app.read_dish_performance(date, date, uuid) from public, anon, service_role;
grant execute on function app.read_dish_performance(date, date, uuid) to authenticated;
