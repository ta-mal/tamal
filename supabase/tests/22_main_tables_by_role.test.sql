-- TM-265 (security review of the landing branch). Layers: policy. Main's tables check the role's
-- permission (tamal_contracts.permissions) like the POS tables, so a cashier, a waiter or a
-- kitchen login, by account or by PIN, reads no costs, margins, sales, purchases, pending changes
-- or audit log, while owner, manager and admin read what they read before. 10_isolation runs the
-- rule over every table and claim shape with generated rows; this file states it on the El Güero
-- seed and through the read RPCs the agent calls (C3).
begin;
select * from no_plan();

-- the permission each of main's tables asks for (written out, not read from the migration)
create temp table want (tbl text primary key, perm text not null);
insert into want values
  ('supplier', 'purchasing.read'), ('ingredient_alias', 'purchasing.read'), ('purchase_doc', 'purchasing.read'),
  ('purchase_line', 'purchasing.read'),
  ('ingredient', 'inventory.read'), ('unit_conversion', 'inventory.read'),
  ('ingredient_price', 'costing.read'), ('recipe', 'costing.read'), ('recipe_line', 'costing.read'),
  ('dish_cost_snapshot', 'costing.read'), ('price_suggestion', 'costing.read'),
  ('alert', 'alerts.read'),
  ('sale_ticket', 'reports.read'), ('sale_line', 'reports.read'), ('payment', 'reports.read'),
  ('item_sales_agg', 'reports.read'), ('daily_sales_agg', 'reports.read'), ('daily_location_metrics', 'reports.read'),
  ('import_batch', 'reports.read'), ('source', 'reports.read'),
  ('pending_change', 'reports.read'), ('audit_log', 'reports.read');

select is((select count(*) from want w join pg_class c on c.relname = w.tbl and c.relnamespace = 'public'::regnamespace
           where obj_description(c.oid, 'pg_class') like '%;perm=' || w.perm), 22::bigint,
          'each of main''s 22 readable tables of costs, sales, purchases, alerts, imports, changes and audit names its permission');

-- how many seed rows a member with these claims reads ----------------------------------------
create function pg_temp.seen(claims text, tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select count(*) from public.%I', tbl) into n;
  reset role;
  return n;
end $$;

create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', '03299e41-28bd-5779-bcc6-0e5e76580fad',
                            'location_ids', null, 'app_role', app_role, 'session', session)::text
$$;

-- the members: every role by its own login, and the POS roles and the managers by PIN
create temp table member (app_role text, session text);
insert into member values ('owner', 'account'), ('manager', 'account'), ('admin', 'account'),
  ('owner', 'pin'), ('manager', 'pin'),
  ('cashier', 'account'), ('waiter', 'account'), ('kitchen', 'account'),
  ('cashier', 'pin'), ('waiter', 'pin'), ('kitchen', 'pin');

create temp table seed_rows as
select w.tbl, w.perm, (xpath('/row/n/text()', query_to_xml(
         format('select count(*) as n from public.%I where tenant_id = %L', w.tbl, '03299e41-28bd-5779-bcc6-0e5e76580fad'),
         false, true, '')))[1]::text::bigint as n
from want w;

select ok((select bool_and(n > 0) from seed_rows
           where tbl in ('supplier', 'purchase_doc', 'purchase_line', 'ingredient_price', 'recipe', 'recipe_line',
                         'sale_ticket', 'sale_line', 'item_sales_agg', 'daily_sales_agg', 'import_batch', 'ingredient')),
          'the seed has purchases, prices, recipes, sales and imports to read');

create temp table outcome as
select s.tbl, s.perm, m.app_role, m.session, s.n as seed, pg_temp.seen(pg_temp.claims(m.app_role, m.session), s.tbl) as seen
from seed_rows s cross join member m;

select is((select count(*) from outcome where app_role in ('owner', 'manager', 'admin') and seen <> seed), 0::bigint,
          'owner, manager and admin with all locations read every seed row of these tables, by account and by PIN');
select is((select count(*) from outcome where app_role in ('cashier', 'waiter') and seen <> 0), 0::bigint,
          'a cashier or a waiter reads none of them, by account or by PIN');
select is((select count(*) from outcome where app_role = 'kitchen' and perm <> 'inventory.read' and seen <> 0), 0::bigint,
          'the kitchen reads no costs, recipes, prices, purchases, sales, alerts, imports, pending changes or audit log');
select is((select count(*) from outcome where app_role = 'kitchen' and perm = 'inventory.read' and seen <> seed), 0::bigint,
          'the kitchen reads the ingredients and their unit conversions (inventory.read)');
select is(pg_temp.seen('{"role":"authenticated","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}', 'sale_ticket'),
          0::bigint, 'a claim without app_role reads no sales (fail-closed)');
select is(pg_temp.seen('{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000009","location_ids":null,"app_role":"owner","session":"account"}', 'sale_ticket'),
          0::bigint, 'the owner of another tenant reads none of El Güero''s sales');

-- the read RPCs (C3) run as the member: same answer for owner, manager and admin, nothing for the POS roles
create function pg_temp.rpc(claims text, expr text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  perform set_config('app.today', '2026-10-12', true);
  begin
    execute 'select ' || expr into r;
  exception when others then
    r := jsonb_build_object('error', sqlstate);
  end;
  reset role;
  return r;
end $$;

-- the nightly job's dish costs for the week the RPCs read (the seed has none)
select ok(app.fill_dish_costs('03299e41-28bd-5779-bcc6-0e5e76580fad', '2026-10-05', '2026-10-11') > 0,
          'the week''s dish costs are computed');

create temp table rpc_call (expr text primary key);
insert into rpc_call values
  ($$api.get_sales_summary('"last_7d"')$$),
  ($$api.get_sales_breakdown('"last_7d"', 'category')$$),
  ($$api.get_food_cost_pct('"last_7d"')$$),
  ($$api.get_menu_engineering('"last_7d"')$$),
  ($$api.get_cost_alerts('"last_30d"')$$),
  ($$api.get_data_status()$$);

create temp table rpc_outcome as
select c.expr, m.app_role, m.session, pg_temp.rpc(pg_temp.claims(m.app_role, m.session), c.expr) as answer
from rpc_call c cross join member m;

select is((select count(*) from rpc_outcome where app_role = 'owner' and session = 'account' and answer ->> 'ok' = 'true'), 6::bigint,
          'the owner gets an answer with data from each of the 6 read RPCs');
select is((select count(*) from rpc_outcome o join rpc_outcome b on b.expr = o.expr and b.app_role = 'owner' and b.session = 'account'
           where o.app_role in ('manager', 'admin') and o.answer is distinct from b.answer), 0::bigint,
          'a manager and an admin with all locations get the owner''s answer, by account and by PIN');

-- what a cashier, a waiter or a kitchen login gets, exactly (only meta.as_of, the clock, is left out):
-- the sales and cost RPCs answer no_data, the alerts come back empty and the data status sees no
-- source and every day of the window missing. A regression that hands them data, or that answers
-- ok with zeros where it now says no_data, fails here.
create temp table pos_want (expr text primary key, answer jsonb not null);
insert into pos_want values
  ($$api.get_sales_summary('"last_7d"')$$,
   '{"ok": false, "meta": {}, "error": {"code": "no_data", "message": "No sales loaded for the period"}, "flags": []}'),
  ($$api.get_sales_breakdown('"last_7d"', 'category')$$,
   '{"ok": false, "meta": {}, "error": {"code": "no_data", "message": "No sales loaded for the period"}, "flags": []}'),
  ($$api.get_food_cost_pct('"last_7d"')$$,
   '{"ok": false, "meta": {}, "error": {"code": "no_data", "message": "No costed dish sales for the period"}, "flags": []}'),
  ($$api.get_menu_engineering('"last_7d"')$$,
   '{"ok": false, "meta": {}, "error": {"code": "no_data", "message": "No costed dish sales for the period"}, "flags": []}'),
  ($$api.get_cost_alerts('"last_30d"')$$,
   '{"ok": true, "data": {"breaches": [], "price_moves": [], "suggestions": []},
     "meta": {"coverage_pct": null, "period_resolved": {"from": "2026-09-12", "to": "2026-10-12"}}, "flags": []}'),
  ($$api.get_data_status()$$,
   jsonb_build_object('ok', true, 'meta', '{"coverage_pct": null, "period_resolved": null}'::jsonb, 'flags', '[]'::jsonb, 'data', jsonb_build_object(
     'sources', '[]'::jsonb, 'coverage', '{"raw": 0, "text": "0.0%"}'::jsonb, 'stale_costs', 0,
     'missing_business_days', (select jsonb_agg(to_char(d, 'YYYY-MM-DD') order by d)
                               from generate_series('2026-09-12'::date, '2026-10-11', '1 day') d))));

select is((select count(*) from rpc_outcome o join pos_want w using (expr)
           where o.app_role in ('cashier', 'waiter', 'kitchen')), 36::bigint,
          'each of the 6 read RPCs ran for a cashier, a waiter and a kitchen login, by account and by PIN');
select is((select count(*) from rpc_outcome o join pos_want w using (expr)
           where o.app_role in ('cashier', 'waiter', 'kitchen') and o.answer #- '{meta,as_of}' is distinct from w.answer),
          0::bigint,
          'a cashier, a waiter or a kitchen login gets no_data for sales, food cost and menu engineering, '
          'no alerts, and a data status with no source and every day missing, by account and by PIN');

select * from finish();
rollback;
