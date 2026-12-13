-- TM-277: a read RPC (C3) answers forbidden, not an empty answer, when the caller's token carries
-- no app_role or a role without the permission the RPC reads with. RLS hides every row from such
-- a token, so without this an owner whose token lost its role would read "no hay ventas cargadas"
-- or an empty alert list. A role RLS does not apply to (the service role, postgres) is not
-- refused. Runs on the El Güero seed, as `authenticated` with member claims.
begin;
select * from no_plan();

\set TENANT '03299e41-28bd-5779-bcc6-0e5e76580fad'
\set CENTRO '705e8e51-376b-5785-adbb-405eff4e2a22'

create function pg_temp.claims(app_role text, session text default 'account') returns text language sql as $$
  select (jsonb_strip_nulls(jsonb_build_object(
    'role', 'authenticated', 'tenant_id', '03299e41-28bd-5779-bcc6-0e5e76580fad',
    'app_role', app_role, 'session', session))
    || '{"location_ids": null}'::jsonb)::text
$$;

-- Runs an expression as a member with the given claims; an exception comes back as its sqlstate.
create function pg_temp.rpc(claims text, expr text) returns jsonb language plpgsql as $$
declare r jsonb;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  perform set_config('app.today', '2026-10-12', true);
  begin
    execute 'select ' || expr into r;
  exception when others then
    r := jsonb_build_object('raised', sqlstate);
  end;
  reset role;
  perform set_config('request.jwt.claims', '', true);
  return r;
end $$;

-- each of the 11 read RPCs, with arguments the owner gets an answer for
create temp table rpc_call (rpc text primary key, expr text not null);
insert into rpc_call values
  ('get_sales_summary', $$api.get_sales_summary('"last_7d"')$$),
  ('compare_periods', $$api.compare_periods('net_sales', '"last_week"', '"prev_week"')$$),
  ('compare_locations', $$api.compare_locations('net_sales', '"last_7d"')$$),
  ('get_top_dishes', $$api.get_top_dishes('"last_30d"', 'units')$$),
  ('get_sales_breakdown', $$api.get_sales_breakdown('"last_7d"', 'category')$$),
  ('get_cancellations', $$api.get_cancellations('"last_7d"')$$),
  ('get_dish_margin', $$api.get_dish_margin('tacos al pastor', '705e8e51-376b-5785-adbb-405eff4e2a22')$$),
  ('get_food_cost_pct', $$api.get_food_cost_pct('"last_7d"')$$),
  ('get_menu_engineering', $$api.get_menu_engineering('"last_7d"')$$),
  ('get_cost_alerts', $$api.get_cost_alerts('"last_30d"')$$),
  ('get_data_status', $$api.get_data_status()$$);

select is((select count(*) from pg_proc where pronamespace = 'api'::regnamespace), 11::bigint,
          'api has the 11 read RPCs and nothing else this file does not cover');
select is((select count(*) from rpc_call c join pg_proc p on p.proname = c.rpc and p.pronamespace = 'api'::regnamespace),
          11::bigint, 'each of them is called below');

-- the nightly job's dish costs for the week the cost RPCs read (the seed has none)
select ok(app.fill_dish_costs(:'TENANT', '2026-10-05', '2026-10-11') > 0, 'the week''s dish costs are computed');

create temp table outcome as
select c.rpc, k.who, pg_temp.rpc(k.claims, c.expr) as answer
from rpc_call c
cross join (values
  ('owner', pg_temp.claims('owner')),
  ('manager', pg_temp.claims('manager')),
  ('admin', pg_temp.claims('admin')),
  ('support', pg_temp.claims('support')),
  ('owner by pin', pg_temp.claims('owner', 'pin')),
  ('no app_role', pg_temp.claims(null)),
  ('blank app_role', pg_temp.claims('')),
  ('unknown app_role', pg_temp.claims('chef')),
  ('cashier', pg_temp.claims('cashier')),
  ('waiter', pg_temp.claims('waiter')),
  ('kitchen', pg_temp.claims('kitchen')),
  ('cashier by pin', pg_temp.claims('cashier', 'pin')),
  ('kitchen by pin', pg_temp.claims('kitchen', 'pin'))) k(who, claims);

-- the owner and the roles that read costs and sales get answers, as before
select is((select count(*) from outcome where who = 'owner' and answer ->> 'ok' = 'true'), 11::bigint,
          'the owner gets data from each of the 11 read RPCs');
select is((select count(*) from outcome where who in ('manager', 'admin', 'support')
           and answer #>> '{error,code}' is not distinct from 'forbidden'), 0::bigint,
          'a manager, an admin and support are never refused');
select is((select count(*) from outcome o join outcome b on b.rpc = o.rpc and b.who = 'owner'
           where o.who in ('manager', 'admin') and o.answer #- '{meta,as_of}' is distinct from b.answer #- '{meta,as_of}'),
          0::bigint, 'a manager and an admin with all locations get the owner''s answer');
-- #643: an owner by PIN reads the sales but nothing that needs costing.read
create temp table needs_costing (rpc text primary key);
insert into needs_costing values ('get_dish_margin'), ('get_food_cost_pct'), ('get_menu_engineering'),
  ('get_cost_alerts'), ('get_data_status');
select is((select count(*) from outcome o join outcome b on b.rpc = o.rpc and b.who = 'owner'
           where o.who = 'owner by pin' and o.rpc not in (select rpc from needs_costing)
             and o.answer #- '{meta,as_of}' is distinct from b.answer #- '{meta,as_of}'),
          0::bigint, 'an owner by PIN gets the owner''s answer from the 6 sales readers');
select is((select count(*) from outcome where who = 'owner by pin' and rpc in (select rpc from needs_costing)
           and answer #>> '{error,message}' = 'a PIN session may not read this (needs costing.read, which takes an account)'), 5::bigint,
          'and forbidden from the 5 that need costing.read, naming it and the session, not the role (#648)');

-- The message text below is pinned to NO_ROLE_RPC_MESSAGE in packages/contracts/src/mermia_contracts/rpc.py
-- (the agent matches on it); change both together.
-- no role: forbidden, with the exact envelope, from every RPC
select is((select count(*) from outcome where who = 'no app_role'
           and answer #- '{meta,as_of}' = '{"ok": false, "error": {"code": "forbidden", "message": "the token carries no app_role"},
                                             "flags": [], "meta": {}}'::jsonb), 11::bigint,
          'a token without app_role gets forbidden from each of the 11 read RPCs, not an empty answer');
select is((select count(*) from outcome where who in ('blank app_role', 'unknown app_role')
           and answer #>> '{error,code}' = 'forbidden'), 22::bigint,
          'a blank or unknown app_role is forbidden too');
select is((select answer #>> '{error,message}' from outcome where who = 'blank app_role' and rpc = 'get_sales_summary'),
          'the token carries no app_role', 'a blank app_role counts as none');
select is((select count(*) from outcome where who = 'no app_role' and answer ? 'data'), 0::bigint,
          'a forbidden answer carries no data');

-- the POS roles hold none of reports.read, costing.read and alerts.read
select is((select count(*) from outcome where who in ('cashier', 'waiter', 'kitchen', 'cashier by pin', 'kitchen by pin')
           and answer #>> '{error,code}' = 'forbidden'), 55::bigint,
          'a cashier, a waiter or a kitchen login, by account or by PIN, gets forbidden from each read RPC');
select is((select answer #>> '{error,message}' from outcome where who = 'cashier' and rpc = 'get_food_cost_pct'),
          'role cashier may not read this (needs reports.read, costing.read)', 'the message names the role and what it lacks');
select is((select answer #>> '{error,message}' from outcome where who = 'kitchen' and rpc = 'get_cost_alerts'),
          'role kitchen may not read this (needs alerts.read, costing.read)',
          'only the permissions the role lacks are named (the kitchen holds inventory.read)');

-- the guard itself ------------------------------------------------------------------------------
select is(pg_temp.rpc(pg_temp.claims('kitchen'), $$app.read_forbidden(array['inventory.read'])$$), null,
          'a role holding every permission asked for is let through');
select is(pg_temp.rpc(pg_temp.claims('kitchen'), $$app.read_forbidden(array['inventory.read', 'costing.read'])$$) #>> '{error,message}',
          'role kitchen may not read this (needs costing.read)', 'one missing permission is enough to refuse');
-- #648: when the role holds what is missing, the session is what lacks it, and the message says so
select is(pg_temp.rpc(pg_temp.claims('owner', 'pin'), $$app.read_forbidden(array['reports.read', 'purchasing.read', 'finance.read'])$$) #>> '{error,message}',
          'a PIN session may not read this (needs purchasing.read, finance.read, which takes an account)',
          'an owner by PIN hears that the session needs an account, not that an owner may not');
select is(pg_temp.rpc(pg_temp.claims('owner', null), $$app.read_forbidden(array['costing.read'])$$) #>> '{error,message}',
          'a session without an account may not read this (needs costing.read, which takes an account)',
          'a claim that does not say how the person came in is not called a PIN session');
select is(pg_temp.rpc(pg_temp.claims('manager', 'pin'), $$app.read_forbidden(array['costing.read', 'finance.read'])$$) #>> '{error,message}',
          'role manager may not read this (needs costing.read, finance.read)',
          'when the role itself lacks one of them, the message names the role, as before');
select is(pg_temp.rpc('', $$app.read_forbidden(array['reports.read'])$$) #>> '{error,code}', 'forbidden',
          'no claims at all is forbidden');
select is(app.read_forbidden(array['reports.read']), null, 'postgres (RLS does not apply) is not refused');
set local role service_role;
select is(app.read_forbidden(array['reports.read', 'costing.read']), null, 'the service role (RLS does not apply) is not refused');
reset role;

-- the permission each RPC asks for, by its arguments: cost metrics need costing.read too
create function pg_temp.asked(expr text) returns text language plpgsql as $$
begin
  return pg_temp.rpc(pg_temp.claims('kitchen'), expr) #>> '{error,message}';
end $$;
select is(pg_temp.asked($$api.compare_periods('food_cost_pct', '"last_week"', '"prev_week"')$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'compare_periods of food cost needs costing.read');
select is(pg_temp.asked($$api.compare_periods('net_sales', '"last_week"', '"prev_week"')$$),
          'role kitchen may not read this (needs reports.read)', 'compare_periods of sales needs reports.read only');
select is(pg_temp.asked($$api.compare_locations('food_cost_pct', '"last_7d"')$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'compare_locations of food cost needs costing.read');
select is(pg_temp.asked($$api.get_top_dishes('"last_30d"', 'margin')$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'top dishes by margin need costing.read');
select is(pg_temp.asked($$api.get_top_dishes('"last_30d"', 'margin_pct')$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'top dishes by margin_pct need costing.read');
select is(pg_temp.asked($$api.get_top_dishes('"last_30d"', 'revenue')$$),
          'role kitchen may not read this (needs reports.read)', 'top dishes by revenue need reports.read only');
select is(pg_temp.asked($$api.get_dish_margin('tacos al pastor')$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'a dish margin needs reports.read (it ranks dish names by sales) and costing.read');
select is(pg_temp.asked($$api.get_data_status()$$),
          'role kitchen may not read this (needs reports.read, costing.read)', 'the data status needs reports.read and costing.read');

-- forbidden comes before the argument and location checks: they would say what exists
select is(pg_temp.rpc(pg_temp.claims(null), $$api.get_sales_summary('"nope"')$$) #>> '{error,code}', 'forbidden',
          'bad arguments without a role are forbidden, not invalid_args');
select is(pg_temp.rpc(pg_temp.claims(null), $$api.get_sales_summary('"last_7d"', 'aaaaaaaa-0000-7000-8000-00000000dead')$$) #>> '{error,code}',
          'forbidden', 'an unknown location without a role is forbidden, not not_found');
select is(pg_temp.rpc(pg_temp.claims(null), $$api.compare_locations('net_sales', '"last_7d"', array['aaaaaaaa-0000-7000-8000-00000000dead']::uuid[])$$) #>> '{error,code}',
          'forbidden', 'compare_locations without a role is forbidden before it checks the locations');

select * from finish();
rollback;
