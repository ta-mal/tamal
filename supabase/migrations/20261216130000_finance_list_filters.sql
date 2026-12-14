-- TM-632: the three finance lists take optional filters, in the database so a filter and the cursor
-- (the id the page starts after) work together. With no filter a read gives what it gave before.
--
--   read_expenses:            p_location, p_start / p_end (business_date, inclusive), p_category
--   read_recurring_expenses:  p_location, p_active_on (starts_on <= d and (ends_on is null or ends_on >= d))
--   read_payroll_entries:     p_location, p_start / p_end (an entry that touches the range:
--                             period_start <= end and period_end >= start)
--
-- A location the caller cannot see (another tenant's, or out of scope) is 'no such row' (P0002: the API
-- answers 404); start after end is 22023 with the field in DETAIL (422). A category of another tenant
-- matches nothing: an empty list, as the category filter of the costing routes. The new parameters come
-- after the old ones with a default of null, so a call with the old arguments still works.
--
-- The signature changes, so the old functions are dropped and their grants made again.

drop function app.read_expenses(uuid, uuid, int);
drop function app.read_recurring_expenses(uuid, uuid, boolean, int);
drop function app.read_payroll_entries(uuid, uuid, int);

-- What the three share: the location must be one the caller sees, and a range must be in order.
create function app.finance_list_check(p_tenant uuid, p_all boolean, p_locations uuid[], p_location uuid, p_start date, p_end date)
returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_location is not null
     and not app.menu_in_scope(p_tenant, p_all, p_locations, p_location) then
    raise exception 'location not found' using errcode = 'P0002';
  end if;
  if p_start > p_end then
    raise exception 'start is after end' using errcode = '22023', detail = 'start',
      hint = 'La fecha de inicio no puede ser después de la fecha final.';
  end if;
end
$$;

create function app.read_expenses(
  p_id uuid, p_after uuid, p_limit int,
  p_location uuid default null, p_start date default null, p_end date default null, p_category uuid default null)
returns table (id uuid, location_id uuid, category_id uuid, amount bigint, business_date date, payment_method text,
               description text, supplier_id uuid, receipt_file_id uuid, cash_movement_id uuid, created_by uuid,
               created_at timestamptz, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  perform app.finance_list_check(w.tenant_id, w.all_locations, w.location_ids, p_location, p_start, p_end);
  return query
  select e.id, e.location_id, e.category_id, e.amount, e.business_date, e.payment_method::text, e.description,
         e.supplier_id, e.receipt_file_id, e.cash_movement_id, e.created_by, e.created_at, e.version
  from public.expense e
  where e.tenant_id = w.tenant_id and (p_id is null or e.id = p_id) and e.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, e.location_id)
    and (p_location is null or e.location_id = p_location)
    and (p_start is null or e.business_date >= p_start)
    and (p_end is null or e.business_date <= p_end)
    and (p_category is null or e.category_id = p_category)
  order by e.id limit p_limit;
end
$$;

-- With `p_active_on` the day decides what is active, so `p_include_inactive` does not hide a row that
-- was still running that day.
create function app.read_recurring_expenses(
  p_id uuid, p_after uuid, p_include_inactive boolean, p_limit int,
  p_location uuid default null, p_active_on date default null)
returns table (id uuid, location_id uuid, category_id uuid, name text, amount bigint, period text, proration text,
               starts_on date, ends_on date, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  perform app.finance_list_check(w.tenant_id, w.all_locations, w.location_ids, p_location, null, null);
  return query
  select r.id, r.location_id, r.category_id, r.name, r.amount, r.period::text, r.proration, r.starts_on, r.ends_on, r.version
  from public.recurring_expense r
  where r.tenant_id = w.tenant_id and (p_id is null or r.id = p_id) and r.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, r.location_id)
    and (p_location is null or r.location_id = p_location)
    and (p_active_on is null or (r.starts_on <= p_active_on and (r.ends_on is null or r.ends_on >= p_active_on)))
    and (p_active_on is not null or p_include_inactive or p_id is not null or r.ends_on is null
         or r.ends_on >= app.menu_business_day(w.tenant_id, r.location_id))
  order by r.id limit p_limit;
end
$$;

create function app.read_payroll_entries(
  p_id uuid, p_after uuid, p_limit int,
  p_location uuid default null, p_start date default null, p_end date default null)
returns table (id uuid, location_id uuid, period_start date, period_end date, amount bigint, area text, note text, version int)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  perform app.finance_list_check(w.tenant_id, w.all_locations, w.location_ids, p_location, p_start, p_end);
  return query
  select p.id, p.location_id, p.period_start, p.period_end, p.amount, p.area, p.note, p.version
  from public.payroll_entry p
  where p.tenant_id = w.tenant_id and (p_id is null or p.id = p_id) and p.id > p_after
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, p.location_id)
    and (p_location is null or p.location_id = p_location)
    and (p_end is null or p.period_start <= p_end)
    and (p_start is null or p.period_end >= p_start)
  order by p.id limit p_limit;
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
revoke all on function app.finance_list_check(uuid, boolean, uuid[], uuid, date, date) from public, anon, authenticated, service_role;
revoke all on function
  app.read_expenses(uuid, uuid, int, uuid, date, date, uuid),
  app.read_recurring_expenses(uuid, uuid, boolean, int, uuid, date),
  app.read_payroll_entries(uuid, uuid, int, uuid, date, date)
  from public, anon, service_role;
grant execute on function
  app.read_expenses(uuid, uuid, int, uuid, date, date, uuid),
  app.read_recurring_expenses(uuid, uuid, boolean, int, uuid, date),
  app.read_payroll_entries(uuid, uuid, int, uuid, date, date)
  to authenticated;
