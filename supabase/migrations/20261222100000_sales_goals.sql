-- TM-1357: an optional sales goal per branch and weekday (`GET /v1/finance/sales-goals`,
-- `PUT /v1/finance/sales-goals/{location_id}`).
--
-- One row per (location, ISO weekday: 1 = Monday ... 7 = Sunday), in centavos, without IVA, more than 0; no row = no goal.
-- Class L, read with finance.read; no history (a change also changes how past weeks read).
-- The functions are the finances' (20261214150000_expenses_api.sql): definers for an ACCOUNT session whose role holds the
-- permission (app.finance_actor; else 42501 = 403), a location outside the caller's scope or another tenant's is P0002 = 404.
--   app.read_sales_goals(location, after, limit): one row per branch in scope (or the one asked), by id, its goals by weekday
--     ([] with none).
--   app.replace_sales_goals(location, [{weekday, amount}]): the branch's whole week at once ([] clears it), one audit row
--     when something changed. Under app.finance_lock, so two replacements never mix.

create table public.sales_goal (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  weekday smallint not null check (weekday between 1 and 7),
  amount bigint not null check (amount > 0 and amount <= 9007199254740991),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, weekday),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
select app.tag('public.sales_goal', 'unit=centavos', array['amount']);
select app.finish_table('public.sales_goal', 'location', 'location_id');
select app.require_permission('public.sales_goal', 'finance.read');

create function app.read_sales_goals(p_location uuid, p_after uuid, p_limit int)
returns table (location_id uuid, goals jsonb)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  if p_location is not null then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, p_location);
  end if;
  return query
    select l.id,
           coalesce((select jsonb_agg(jsonb_build_object('weekday', g.weekday, 'amount', g.amount) order by g.weekday)
                     from public.sales_goal g where g.tenant_id = w.tenant_id and g.location_id = l.id), '[]'::jsonb)
    from public.location l
    where l.tenant_id = w.tenant_id and (p_location is null or l.id = p_location)
      and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, l.id)
      and (p_after is null or l.id > p_after)
    order by l.id
    limit p_limit;
end
$$;

create function app.replace_sales_goals(p_location uuid, p_goals jsonb, p_request_id text default null)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  was jsonb;
  now_is jsonb;
begin
  w := app.finance_actor('finance.write');
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, p_location);
  if jsonb_typeof(p_goals) is distinct from 'array' then
    raise exception 'The goals are not valid.' using errcode = '22023', detail = 'goals';
  end if;
  perform app.finance_lock(w.tenant_id);
  select coalesce(jsonb_agg(jsonb_build_object('weekday', g.weekday, 'amount', g.amount) order by g.weekday), '[]'::jsonb) into was
  from public.sales_goal g where g.tenant_id = w.tenant_id and g.location_id = p_location;
  delete from public.sales_goal g
  where g.tenant_id = w.tenant_id and g.location_id = p_location
    and not exists (select 1 from jsonb_to_recordset(p_goals) as n (weekday smallint) where n.weekday = g.weekday);
  -- a repeated weekday is 21000 (cannot affect a row twice), a weekday or amount out of range the table's check
  insert into public.sales_goal as g (tenant_id, location_id, weekday, amount)
  select w.tenant_id, p_location, n.weekday, n.amount from jsonb_to_recordset(p_goals) as n (weekday smallint, amount bigint)
  on conflict (tenant_id, location_id, weekday) do update set amount = excluded.amount where g.amount <> excluded.amount;
  select coalesce(jsonb_agg(jsonb_build_object('weekday', g.weekday, 'amount', g.amount) order by g.weekday), '[]'::jsonb) into now_is
  from public.sales_goal g where g.tenant_id = w.tenant_id and g.location_id = p_location;
  if was <> now_is then
    perform app.api_audit('sales_goals.replaced', 'location', p_location, jsonb_build_object('goals', was),
                          jsonb_build_object('goals', now_is), p_request_id);
  end if;
end
$$;

revoke all on function app.read_sales_goals(uuid, uuid, int), app.replace_sales_goals(uuid, jsonb, text) from public, anon, service_role;
grant execute on function app.read_sales_goals(uuid, uuid, int), app.replace_sales_goals(uuid, jsonb, text) to authenticated;
