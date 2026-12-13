-- TM-659 (#659, proposed): a PIN session on a shared tablet reads no cost or price, whatever
-- permission it keeps; the same person's own account reads everything.
--   - a count's expected quantities and their unit cost (stock_count_expected) ask for
--     costing.read, not inventory.write, which the database leaves a PIN session;
--   - an alert that carries money (price_increase, inventory_variance, margin_breach) asks for
--     costing.read besides alerts.read: a PIN session reads only low_stock;
--   - pending changes (proposed prices) and the audit log are class F: a PIN session, always at
--     its tablet's location alone, reads none (this held before #659; the rows here prove it).
begin;
select * from no_plan();

-- El Güero: tenant, Centro, Longaniza (an ingredient), one of its dishes
create temp table g (t uuid, loc uuid, ing uuid, dish uuid);
insert into g
select '03299e41-28bd-5779-bcc6-0e5e76580fad', '705e8e51-376b-5785-adbb-405eff4e2a22',
       'fbec1c62-0a4e-5537-9b17-5f57eab8e610',
       (select id from public.menu_item where tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad' order by id limit 1);
grant select on g to authenticated;

-- a person's claims as the API sends them: an account with every location, or a PIN session at
-- the tablet's location alone (mermia_api.v1.session.pin_caller)
create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', (select t from g), 'app_role', app_role,
                            'session', session,
                            'location_ids', case when session = 'pin' then jsonb_build_array((select loc from g)) end)::text
$$;

-- what a member with these claims reads of a table: the sorted list of one column
create function pg_temp.seen(claims text, tbl text, col text) returns text language plpgsql as $$
declare s text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select coalesce(string_agg(%I::text, '','' order by %I::text), '''') from public.%I', col, col, tbl) into s;
  reset role;
  return s;
end $$;

-- This file's own rows: set the seeded ones aside (rolled back at the end).
delete from public.alert;
delete from public.stock_count_expected;
delete from public.stock_count_line;
delete from public.stock_count;
insert into public.stock_count (tenant_id, location_id, status, started_at, started_by)
select t, loc, 'open', now(), gen_random_uuid() from g;
insert into public.stock_count_line (tenant_id, location_id, count_id, ingredient_id)
select g.t, g.loc, c.id, g.ing from g join public.stock_count c on c.tenant_id = g.t;
insert into public.stock_count_expected (tenant_id, location_id, count_line_id, expected_qty, unit_cost)
select l.tenant_id, l.location_id, l.id, 7000, 0.185 from public.stock_count_line l join g on g.t = l.tenant_id;

-- A count's expected quantities and unit cost -------------------------------------------------
select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'stock_count_expected', 'unit_cost'), '',
          'a manager by PIN reads no expected quantity or unit cost of a count');
select is(pg_temp.seen(pg_temp.claims('owner', 'pin'), 'stock_count_expected', 'unit_cost'), '',
          'nor does an owner by PIN');
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'stock_count_expected', 'unit_cost'), '0.185000',
          'the same manager with their own account reads it');
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'stock_count_expected', 'unit_cost'), '0.185000',
          'support reads it, as it reads the variance (costing.read)');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'account'), 'stock_count_expected', 'unit_cost'), '',
          'the kitchen still does not see what a count expects');

-- Alerts: only low_stock carries no money -------------------------------------------------------
insert into public.alert (tenant_id, location_id, kind, ingredient_id, as_of, value, threshold)
select t, loc, 'low_stock', ing, current_date, 2, 5 from g;
insert into public.alert (tenant_id, location_id, kind, menu_item_id, as_of, value, threshold, confidence)
select t, loc, 'margin_breach', dish, current_date, 41, 35, 'confirmed' from g;
insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold, old_unit_price, new_unit_price, avg_unit_price)
select t, 'price_increase', ing, current_date, 20, 10, 0.150, 0.180, 0.155 from g;
insert into public.alert (tenant_id, location_id, kind, stock_count_id, as_of, value, threshold)
select g.t, g.loc, 'inventory_variance', c.id, current_date, 90000, 50000 from g join public.stock_count c on c.tenant_id = g.t;

select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'alert', 'kind'), 'low_stock',
          'a manager by PIN reads the low-stock alert and no price increase, count variance or margin breach');
select is(pg_temp.seen(pg_temp.claims('owner', 'pin'), 'alert', 'kind'), 'low_stock',
          'nor does an owner by PIN');
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'alert', 'kind'),
          'inventory_variance,low_stock,margin_breach,price_increase',
          'the same manager with their own account reads every alert');
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'alert', 'kind'),
          'inventory_variance,low_stock,margin_breach,price_increase', 'and so does support');
select is(pg_temp.seen(pg_temp.claims('cashier', 'pin'), 'alert', 'kind'), '', 'a cashier reads no alert');

-- Pending changes and the audit log ----------------------------------------------------------------
insert into public.pending_change (tenant_id, kind, payload, proposed_via)
select t, 'ingredient_price', '{"unit_price": "0.185"}', 'agent' from g;
insert into public.audit_log (tenant_id, actor_kind, action, after)
select t, 'system', 'ingredient_price.set', '{"unit_price_net": "0.185"}' from g;

select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'pending_change', 'kind'), '',
          'a manager by PIN reads no proposed price');
select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'audit_log', 'action'), '',
          'nor the audit log');
select ok(pg_temp.seen(pg_temp.claims('manager', 'account'), 'pending_change', 'kind') like '%ingredient_price%',
          'the same manager with their own account reads the proposed price');
select ok(pg_temp.seen(pg_temp.claims('manager', 'account'), 'audit_log', 'action') like '%ingredient_price.set%',
          'and the audit log');

select * from finish();
rollback;
