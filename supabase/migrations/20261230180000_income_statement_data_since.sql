-- TM-2233: the income statement says since when there is data, so the screen does not compare against
-- days before the restaurant used Tamal. One more key of app.read_income_statement; no figure changes.

-- The first business day with data of the location, among these, that started last by `p_end`: one that
-- opened later does not count yet. Null when none had started.
-- A location starts with its first sale; its expenses and payroll say when only where it never sold (a
-- payroll may cover days before, and one mistyped year would move the date). What is a sale is what the
-- statement counts: a paid ticket of an applied batch that is not only voids (so no open, held, left-out
-- or cancelled bill), or an imported day or dish with sales. A recurring expense never says it:
-- `starts_on` is when the rent was agreed, maybe years before Tamal.
-- Each `limit 1` walks its (tenant, location, day) index and stops at the first row.
create function app.first_data_on(p_tenant uuid, p_locs uuid[], p_end date) returns date
language sql stable security definer set search_path = ''
as $$
  select max(f.day)
  from unnest(p_locs) loc (id)
  cross join lateral (select coalesce(
    least(
      (select t.business_date from public.sale_ticket t
       join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
       where t.tenant_id = p_tenant and t.location_id = loc.id and t.status = 'paid' and not t.voids_only
       order by t.business_date limit 1),
      (select s.business_date from public.daily_sales_agg s
       join public.import_batch b on b.tenant_id = s.tenant_id and b.id = s.batch_id and b.status = 'applied'
       where s.tenant_id = p_tenant and s.location_id = loc.id and s.net_sales <> 0
       order by s.business_date limit 1),
      -- a file of several days is no day's sale (app.v_item_sales_daily)
      (select i.period_from from public.item_sales_agg i
       join public.import_batch b on b.tenant_id = i.tenant_id and b.id = i.batch_id and b.status = 'applied'
       where i.tenant_id = p_tenant and i.location_id = loc.id and i.period_from = i.period_to and i.net <> 0
       order by i.period_from limit 1)),
    least(
      (select e.business_date from public.expense e
       where e.tenant_id = p_tenant and e.location_id = loc.id order by e.business_date limit 1),
      (select p.period_start from public.payroll_entry p
       where p.tenant_id = p_tenant and p.location_id = loc.id order by p.period_start limit 1)))) f (day)
  where f.day <= p_end
$$;
revoke all on function app.first_data_on(uuid, uuid[], date) from public, anon, authenticated, service_role;

-- Changed on the text the database holds, as 20261229050100_sales_dish_refunds.sql does: the signature,
-- the security and the grants stay. `locs` is already only what the caller may see.
do $change$
declare
  fn regprocedure := 'app.read_income_statement(date, date, uuid, text)';
  src text := pg_get_functiondef(fn);
  old constant text := '''granularity'', p_granularity,';
begin
  if (length(src) - length(replace(src, old, ''))) / length(old) <> 1 then
    raise exception '%: not found once: %', fn, old;
  end if;
  execute replace(src, old, old || ' ''data_since'', app.first_data_on(w.tenant_id, locs, p_end),');
end
$change$;
