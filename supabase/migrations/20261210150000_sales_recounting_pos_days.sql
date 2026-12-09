-- TM-421 (#407): the `recounting` flag names only the days being re-counted that have POS orders.
--
-- Since TM-394 (20261210090000_sales_recounting_flag.sql) the flag names every pending day up to the
-- location's business today. An owner who sets the start date to Dec 1 while the tablets sold only
-- from Dec 5 read "recalculando ... del 1 al 8 de diciembre" until the first chunk of the re-count
-- deleted the pending row, though the re-count has nothing to move on Dec 1-4. Now the words span
-- the first and last pending day (up to business today) at which the location has a POS order, and a
-- location with no such day is not named; with none at all there is no flag.
--
-- Only the words change. app.sales_recounting_days is untouched: a pending day is still left out of
-- app.sales_totals and owed as a missing day, so `missing_days` still counts it. The flag, which is
-- how an owner learns that figures may change, speaks only of days where something can change.
--
-- The backend's LocationCutover.recounting_from/recounting_to follow the same rule
-- (mermia_api.v1.sales_review_data.recounting, contract v0.13.1).
--
-- TODO: #431 app.sales_no_data and compare_locations' `recounting_locations` (20261209200000) still
-- count every pending day, so a period whose pending days have no POS order can still answer "being
-- re-counted"; the days may hold SR sales that are owed, so it needs its own look.
--
-- No table, no write: a definer reads pos_order (backend-side RLS needs the permission and the
-- location), after app.sales_recounting_days has checked the caller's tenant and locations.

-- 1. The pending days that have POS orders ---------------------------------------------------------------
create function app.sales_recounting_pos_days(locs uuid[], f date, t date)
returns table (location_id uuid, day date)
language sql stable security definer set search_path = ''
as $$
  select d.location_id, d.day
  from app.sales_recounting_days(locs, f, t) d
  where exists (
    select 1 from public.pos_order o
    where o.tenant_id = app.current_tenant_id()
      and o.location_id = d.location_id
      and o.business_date = d.day)
$$;

revoke all on function app.sales_recounting_pos_days(uuid[], date, date) from public, anon;
grant execute on function app.sales_recounting_pos_days(uuid[], date, date) to authenticated, service_role;

-- 2. The words: as 20261210110000_sales_recounting_previous.sql, over those days ---------------------------
create or replace function app.sales_recounting_words(locs uuid[], f date, t date) returns text
language sql stable set search_path = ''
as $$
  with r as (
    select x.location_id, min(x.day) as first_day, max(x.day) as last_day
    from app.sales_recounting_pos_days(locs, f, t) x
    where x.day <= app.business_today(x.location_id)  -- as LocationCutover: later days have no sales
    group by x.location_id
  )
  select string_agg(
           case when cardinality(locs) > 1 then coalesce('de ' || l.name || ' ', '') else '' end
           || app.fmt_days_es(r.first_day, r.last_day),
           ', ' order by l.name, r.location_id)
  from r left join public.location l on l.id = r.location_id
$$;
