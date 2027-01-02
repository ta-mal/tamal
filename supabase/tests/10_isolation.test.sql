-- Layers: privilege + policy. Data-driven tenant and location isolation over every table
-- (spec 7.2, 10.4). Fixtures are inserted with foreign keys switched off (replica mode) so one
-- generic generator can fill all 65 tables; the integrity of the keys is proven in 40_integrity.
-- TM-121: a table whose comment names a permission (perm=...) is also checked per app_role.
-- TM-265: and per kind of session: a PIN session never holds the eight permissions that need an
-- account (#643: costing.read is the seventh; #648: purchasing.read the eighth).
-- TM-265 (security review): main's tables name a permission too, so a cashier, a waiter or a
-- kitchen login reads no costs, sales, purchases, pending changes or audit log; an LP table follows its parent.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000002'''

create temp table cls (tbl text primary key, cls text not null, loc_col text, perm text, eff_perm text);
insert into cls
select c.relname,
       substring(obj_description(c.oid, 'pg_class') from 'rls_class=([A-Z]+)'),
       substring(obj_description(c.oid, 'pg_class') from 'loc_col=([a-z_]+)'),
       substring(obj_description(c.oid, 'pg_class') from 'perm=([a-z_.]+)')
from pg_class c
where c.relnamespace = 'public'::regnamespace and c.relkind = 'r';
-- the permission a reader needs: the table's own, or for import_issue (class LP) its batch's,
-- because its policy reads import_batch through that table's policy
update cls set eff_perm = coalesce(perm, case when cls = 'LP' then (select p.perm from cls p where p.tbl = 'import_batch') end);
-- TM-659: the generated alert is a margin breach, which carries money: it asks for costing.read
-- besides alerts.read (every holder of alerts.read by account holds costing.read). A low-stock
-- alert needs alerts.read alone (99_pin_session_count_alert_costs).
update cls set eff_perm = 'costing.read' where tbl = 'alert';
-- TM-1753: the generated shift is open, and the generated cash movement names no shift the server
-- holds: both ask for pos.reopen besides reports.read (every holder of pos.reopen holds
-- reports.read), so support reads neither (99_pos_open_shift_float_rls has the counted ones).
update cls set eff_perm = 'pos.reopen' where tbl in ('pos_shift', 'pos_cash_movement');

-- columns whose check constraint refuses the type-based dummy (replica mode keeps the checks on)
create temp table pins (tbl text primary key, pins jsonb not null);
insert into pins values
  ('recipe', '{"menu_item_id": "gen_random_uuid()"}'),
  ('recipe_line', '{"ingredient_id": "gen_random_uuid()"}'),
  ('alert', '{"kind": "''margin_breach''", "menu_item_id": "gen_random_uuid()", "as_of": "current_date", "value": "40", "threshold": "35", "confidence": "''confirmed''"}'),
  ('dining_table', '{"label": "''12''"}'),
  ('pos_device', '{"folio_prefix": "''A''", "token_hash": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')"}'),
  ('device_pairing_code', '{"code_hash": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')"}'),
  ('pos_order', '{"folio": "''A-0001''"}'),
  ('pos_cash_movement', '{"reason_code": "''ok''"}'),
  -- #1904: the text columns are short (an RFC is at most 20 characters)
  ('pos_factura_request', '{"rfc": "''TACO900101AB1''", "email": "''a@b.mx''"}'),
  ('pos_pin_session', '{"proof": "repeat(''A'', 43) || ''=''"}'),
  ('pos_session_token', '{"token_hash": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')", "expires_at": "now() + interval ''10 minutes''"}'),
  ('pos_push_key', '{"key_hash": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')", "fingerprint": "repeat(''0'', 64)"}'),
  ('api_idempotency_key', '{"key_hash": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')", "fingerprint": "repeat(''0'', 64)", "status": "201"}'),
  ('device_pairing_failure', '{"address": "encode(sha256(gen_random_uuid()::text::bytea), ''hex'')"}'),
  -- TM-122
  ('purchase_doc', '{"supplier_id": "gen_random_uuid()"}'),
  ('stock_movement', '{"source_type": "''adjustment''"}'),
  ('waste_entry', '{"ingredient_id": "gen_random_uuid()", "reason_code": "''ok''", "unit": "''g''"}'),
  ('capture_usage', '{"period": "''2026-12''", "kind": "''photo''"}'),
  -- TM-161
  ('sync_change', '{"entity_type": "''table''"}'),
  -- TM-291
  ('pos_sales_gap', '{"reason": "''refused''"}'),
  -- TM-202
  ('ingredient_alias', '{"ingredient_id": "gen_random_uuid()"}');

-- one generic row generator: required columns get type-based dummies, a few columns are pinned
create function pg_temp.dummy_row(rel regclass, tenant uuid, loc uuid, row_id uuid, pins jsonb default '{}')
returns void language plpgsql as $$
declare
  cols text; vals text; lc text;
begin
  select loc_col into lc from pg_temp.cls where tbl = (select relname from pg_class where oid = rel);
  select string_agg(quote_ident(a.attname), ', ' order by a.attnum),
         string_agg(case
           when pins ? a.attname then pins ->> a.attname
           when a.attname = 'id' and (select relname from pg_class where oid = rel) = 'location' then quote_literal(loc) || '::uuid'
           when a.attname = 'id' then quote_literal(row_id) || '::uuid'
           when a.attname = 'tenant_id' then quote_literal(tenant) || '::uuid'
           when a.attname = lc then quote_literal(loc) || '::uuid'
           when a.attname = 'sha256' then quote_literal(repeat('a', 64))
           when a.attname = 'parser' then quote_literal('sr.test@v1')
           when a.attname = 'code' then quote_literal('ok')
           when a.attname = 'timezone' then quote_literal('America/Mexico_City')
           when a.attname = 'currency' then quote_literal('MXN')
           when t.typtype = 'e' then quote_literal((select enumlabel from pg_enum where enumtypid = t.oid order by enumsortorder limit 1)) || '::' || format_type(a.atttypid, a.atttypmod)
           when t.typcategory = 'A' then quote_literal('{}') || '::' || format_type(a.atttypid, a.atttypmod)
           when t.typname = 'uuid' then 'gen_random_uuid()'
           when t.typname in ('text', 'varchar') then quote_literal('x') || ' || gen_random_uuid()::text'
           when t.typname in ('int2', 'int4', 'int8', 'numeric') then '1'
           when t.typname = 'bool' then 'false'
           when t.typname = 'date' then 'current_date'
           when t.typname = 'timestamptz' then 'now()'
           when t.typname = 'jsonb' then quote_literal('{}') || '::jsonb'
           when t.typname = 'bytea' then quote_literal('\x00') || '::bytea'
           else 'null' end, ', ' order by a.attnum)
    into cols, vals
  from pg_attribute a join pg_type t on t.oid = a.atttypid
  where a.attrelid = rel and a.attnum > 0 and not a.attisdropped
    and (a.attnotnull and not a.atthasdef
         or a.attname in ('id', 'tenant_id')
         or a.attname = lc
         or pins ? a.attname);
  execute format('insert into %s (%s) values (%s)', rel, cols, vals);
end $$;

-- fixtures: tenant A has locations A1 and A2, tenant B has B1
set local session_replication_role = replica;
do $$
declare
  r record;
  ta constant uuid := 'aaaaaaaa-0000-7000-8000-000000000001';
  tb constant uuid := 'bbbbbbbb-0000-7000-8000-000000000002';
  a1 constant uuid := 'a1a1a1a1-0000-7000-8000-000000000001';
  a2 constant uuid := 'a2a2a2a2-0000-7000-8000-000000000002';
  b1 constant uuid := 'b1b1b1b1-0000-7000-8000-000000000001';
  p jsonb;
begin
  for r in select * from pg_temp.cls order by tbl loop
    p := coalesce((select pins from pg_temp.pins where tbl = r.tbl), '{}'::jsonb);
    if r.tbl = 'tenant' then
      perform pg_temp.dummy_row('public.tenant', ta, null, ta);
      perform pg_temp.dummy_row('public.tenant', tb, null, tb);
    elsif r.cls = 'X' and r.tbl in ('app_user', 'channel_identity', 'consent_log', 'device_pairing_failure') then
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, null, null, gen_random_uuid(), p);
    elsif r.cls = 'L' then
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, ta, a1, case r.tbl when 'import_batch' then 'ba000000-0000-7000-8000-0000000000a1' else gen_random_uuid() end::uuid, p);
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, ta, a2, case r.tbl when 'import_batch' then 'ba000000-0000-7000-8000-0000000000a2' else gen_random_uuid() end::uuid, p);
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, tb, b1, case r.tbl when 'import_batch' then 'ba000000-0000-7000-8000-0000000000b1' else gen_random_uuid() end::uuid, p);
    elsif r.cls = 'LP' then
      perform pg_temp.dummy_row('public.import_issue', ta, null, gen_random_uuid(), jsonb_build_object('batch_id', quote_literal('ba000000-0000-7000-8000-0000000000a1') || '::uuid'));
      perform pg_temp.dummy_row('public.import_issue', ta, null, gen_random_uuid(), jsonb_build_object('batch_id', quote_literal('ba000000-0000-7000-8000-0000000000a2') || '::uuid'));
      perform pg_temp.dummy_row('public.import_issue', tb, null, gen_random_uuid(), jsonb_build_object('batch_id', quote_literal('ba000000-0000-7000-8000-0000000000b1') || '::uuid'));
    else
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, ta, null, gen_random_uuid(), p);
      perform pg_temp.dummy_row(('public.' || r.tbl)::regclass, tb, null, gen_random_uuid(), p);
    end if;
  end loop;
end $$;
set local session_replication_role = origin;

-- how many rows does a role see in a table under a given claim set?
create function pg_temp.seen(r text, claims text, tbl text) returns text language plpgsql as $$
declare n bigint;
begin
  execute format('set local role %I', r);
  perform set_config('request.jwt.claims', claims, true);
  begin
    execute format('select count(*) from public.%I', tbl) into n;
    reset role;
    return n::text;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- counts only the two test tenants' rows, so data already in the database (the seed) is ignored
create function pg_temp.seen_test_tenants(r text, tbl text) returns text language plpgsql as $$
declare n bigint;
begin
  execute format('set local role %I', r);
  begin
    execute format('select count(*) from public.%I where tenant_id in (%L, %L)', tbl,
                   'aaaaaaaa-0000-7000-8000-000000000001', 'bbbbbbbb-0000-7000-8000-000000000002') into n;
    reset role;
    return n::text;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- scenarios: name, claims. Each one runs without an app_role and once per app_role below.
create temp table base_scenario (name text primary key, claims text not null);
insert into base_scenario values
  ('A all',       '{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null}'),
  ('A centro',    '{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"]}'),
  ('A empty',     '{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":[]}'),
  ('A absent',    '{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000001"}'),
  ('A bad type',  '{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":"all"}'),
  ('B all',       '{"role":"authenticated","tenant_id":"bbbbbbbb-0000-7000-8000-000000000002","location_ids":null}'),
  ('no tenant',   '{"role":"authenticated","location_ids":null}'),
  ('bad tenant',  '{"role":"authenticated","tenant_id":"not-a-uuid","location_ids":null}'),
  ('no claims',   '');

-- the application roles (tamal_contracts.permissions.Role), plus two values that are not roles
create temp table app_role (app_role text, session text);
insert into app_role values (null, null),
  ('owner', 'account'), ('admin', 'account'), ('manager', 'account'), ('cashier', 'account'), ('waiter', 'account'),
  ('kitchen', 'account'), ('support', 'account'),
  -- TM-265: the same people in by PIN, a claim that does not say, and one that says it wrong
  ('owner', 'pin'), ('manager', 'pin'), ('support', 'pin'), ('owner', null), ('manager', 'ACCOUNT'),
  ('OWNER', 'account'), ('service_role', 'account');
-- the permissions a PIN session never holds, among the ones the policies name (written out, not read from the function)
create temp table needs_account (perm text primary key);
insert into needs_account values ('devices.manage'), ('finance.read'), ('costing.read'), ('purchasing.read');
-- who holds the permissions the policies name, written out here on purpose (not read from app.role_permissions)
create temp table perm_role (perm text, app_role text, primary key (perm, app_role));
insert into perm_role values
  ('reports.read', 'owner'), ('reports.read', 'admin'), ('reports.read', 'manager'), ('reports.read', 'support'),
  ('costing.read', 'owner'), ('costing.read', 'admin'), ('costing.read', 'manager'), ('costing.read', 'support'),
  ('purchasing.read', 'owner'), ('purchasing.read', 'admin'), ('purchasing.read', 'manager'), ('purchasing.read', 'support'),
  ('alerts.read', 'owner'), ('alerts.read', 'admin'), ('alerts.read', 'manager'), ('alerts.read', 'support'),
  ('inventory.read', 'owner'), ('inventory.read', 'admin'), ('inventory.read', 'manager'), ('inventory.read', 'kitchen'),
  ('inventory.read', 'support'),
  ('devices.manage', 'owner'), ('devices.manage', 'admin'), ('devices.manage', 'manager'),
  -- TM-1753: an open shift and its cash (who may reopen; a PIN session keeps it)
  ('pos.reopen', 'owner'), ('pos.reopen', 'admin'), ('pos.reopen', 'manager'),
  -- TM-122: the finance tables (a count's expected quantities ask for costing.read since TM-659)
  ('finance.read', 'owner'), ('finance.read', 'admin');

create temp table scenario (name text, app_role text, session text, claims text not null);
insert into scenario
select b.name, r.app_role, r.session,
       case when r.app_role is null then b.claims
            else (b.claims::jsonb || jsonb_build_object('app_role', r.app_role)
                  || case when r.session is null then '{}'::jsonb else jsonb_build_object('session', r.session) end)::text end
from base_scenario b cross join app_role r
where b.claims <> '' or r.app_role is null;

-- expected counts per class and scenario (T: 1 row per tenant; L: A has 2, B has 1; LP like L; F: 1 per tenant)
create temp table expected (cls text, name text, n text, primary key (cls, name));
insert into expected values
  ('T','A all','1'),('T','A centro','1'),('T','A empty','1'),('T','A absent','1'),('T','A bad type','1'),('T','B all','1'),('T','no tenant','0'),('T','bad tenant','0'),('T','no claims','0'),
  ('L','A all','2'),('L','A centro','1'),('L','A empty','0'),('L','A absent','0'),('L','A bad type','0'),('L','B all','1'),('L','no tenant','0'),('L','bad tenant','0'),('L','no claims','0'),
  ('LP','A all','2'),('LP','A centro','1'),('LP','A empty','0'),('LP','A absent','0'),('LP','A bad type','0'),('LP','B all','1'),('LP','no tenant','0'),('LP','bad tenant','0'),('LP','no claims','0'),
  ('F','A all','1'),('F','A centro','0'),('F','A empty','0'),('F','A absent','0'),('F','A bad type','0'),('F','B all','1'),('F','no tenant','0'),('F','bad tenant','0'),('F','no claims','0'),
  ('X','A all','ERR 42501'),('X','A centro','ERR 42501'),('X','A empty','ERR 42501'),('X','A absent','ERR 42501'),('X','A bad type','ERR 42501'),('X','B all','ERR 42501'),('X','no tenant','ERR 42501'),('X','bad tenant','ERR 42501'),('X','no claims','ERR 42501');

-- a table that names a permission shows nothing to a role without it; a table that names none ignores the role
create temp table result as
select c.tbl, c.cls, c.eff_perm as perm, s.name || coalesce(' as ' || s.app_role, '') || coalesce(' by ' || s.session, '') as scenario,
       case when c.cls <> 'X' and c.eff_perm is not null
                 and (not exists (select 1 from perm_role pr where pr.perm = c.eff_perm and pr.app_role = s.app_role)
                      or (c.eff_perm in (select perm from needs_account) and s.session is distinct from 'account'))
            then '0' else e.n end as expected,
       pg_temp.seen('authenticated', s.claims, c.tbl) as actual
from cls c join scenario s on true join expected e on e.cls = c.cls and e.name = s.name;

-- the tenant table is its own root: its class is T but a location claim is irrelevant (already in T)
select diag(format('MISMATCH %s [%s] under "%s": expected %s, got %s', tbl, cls, scenario, expected, actual))
from result where expected is distinct from actual;
select is((select count(*) from result where expected is distinct from actual), 0::bigint,
          'authenticated sees exactly the rows its claims allow, in every table and scenario');
select is((select count(*) from result), (select count(*) from cls) * (select count(*) from scenario),
          'the matrix covers every table and every scenario');
select is((select count(*) from cls), 96::bigint, 'the matrix has all 96 tables');
select is((select count(*) from scenario), 121::bigint,
          'the matrix has 9 claim shapes without an app_role and 8 of them under each of 14 pairs of app_role and session');
select is((select string_agg(tbl || '=' || perm, ',' order by tbl) from cls where perm is not null),
          'alert=alerts.read,audit_log=reports.read,card_terminal=finance.read,daily_location_metrics=reports.read,daily_sales_agg=reports.read,'
          'dish_cost_snapshot=costing.read,expense=finance.read,import_batch=reports.read,ingredient=inventory.read,'
          'ingredient_alias=purchasing.read,ingredient_import=inventory.read,ingredient_location=inventory.read,ingredient_price=costing.read,'
          'item_sales_agg=reports.read,modifier_option_effect=costing.read,payment=reports.read,'
          'payroll_entry=finance.read,pending_change=reports.read,'
          'pos_cash_movement=reports.read,pos_check=reports.read,pos_device=devices.manage,pos_factura_request=pos.reopen,pos_order=reports.read,'
          'pos_order_event=reports.read,pos_order_line=reports.read,pos_payment=reports.read,pos_shift=reports.read,'
          'price_suggestion=costing.read,production_batch=inventory.read,production_batch_cost=costing.read,'
          'purchase_doc=purchasing.read,'
          'purchase_line=purchasing.read,purchase_order=purchasing.read,purchase_order_line=purchasing.read,recipe=costing.read,recipe_line=costing.read,recurring_expense=finance.read,'
          'sale_line=reports.read,sale_ticket=reports.read,sales_goal=finance.read,source=reports.read,stock_count=inventory.read,'
          'stock_count_expected=costing.read,stock_count_line=inventory.read,stock_level=inventory.read,'
          'stock_movement=costing.read,storage_area=inventory.read,supplier=purchasing.read,'
          'unit_conversion=inventory.read,waste_entry=inventory.read,waste_entry_cost=costing.read',
          'the tables that check a permission: the POS orders, shifts, cash and devices, main''s sales, costs, purchases, alerts, imports, pending changes and audit log, and the ERP''s stock, counts, waste, production and finance; '
          'the stock ledger and what waste and production cost are costing data (TM-562)');
select is((select string_agg(tbl, ',' order by tbl) from cls where perm is null and cls not in ('X')),
          'dining_area,dining_table,expense_category,import_issue,location,menu_category,menu_item,menu_item_location,'
          'menu_item_modifier_group,menu_item_price,modifier_group,modifier_link,modifier_option,'
          'prep_station,staff,staff_location,tenant',
          'the readable tables without a permission of their own: the tenant, its locations, the menu, the floor and staff (the POS reads them), expense categories (a cash out picks one), and import_issue, which follows its batch; '
          'a modifier''s ingredient effects are costing data (TM-555)');
-- Pairs of app_role and session that hold a permission: 9 for reports (4 roles by
-- account, 3 by PIN, 2 with a session that does not say), 4 for costing (by account only, #643)
-- and purchasing (#648), 10 for inventory.read (kitchen as well), 3 for devices.manage (by
-- account only).
-- Readable claim shapes: 3 for a class L or LP table (A all, A centro, B all), 6 for class T
-- (every shape with a valid tenant), 2 for F.
--   L/LP reports: 13 + 1 tables, 9 pairs, 3 shapes                           = 378
--   L open shift and its cash (TM-1753, pos.reopen): 2 tables, 7 pairs (the 9 of reports
--     less support by account and by PIN), 3 shapes                         =  42
--   L factura requests (#1904, pos.reopen): 1 table, 7 pairs, 3 shapes      =  21
--   L costing: 7 tables, 4 pairs, 3 shapes                                   =  84
--     (TM-562: stock_movement, waste_entry_cost and production_batch_cost are L costing tables;
--     TM-659: so are stock_count_expected and, for its margin breach, alert)
--   L devices.manage: 1 table, 3 pairs, 3 shapes                             =   9
--   T purchasing: 4 tables, 4 pairs, 6 shapes                                =  96
--   L purchasing (TM-2069): 2 tables, 4 pairs, 3 shapes                      =  24
--   T costing: 4 tables, 4 pairs, 6 shapes                                   =  96
--     (TM-555: modifier_option_effect is the fourth costing table)
--   T inventory.read: 3 tables, 10 pairs, 6 shapes                           = 180
--   F reports.read: 2 tables, 9 pairs, 2 shapes                              =  36
-- TM-122: 2 pairs hold finance.read (owner, admin, by account only):
--   L inventory.read: 7 tables, 10 pairs, 3 shapes                           = 210
--     (TM-562: stock_movement left for costing.read)
--   L finance.read: 5 tables, 2 pairs, 3 shapes                              =  30
select is((select count(*) from result where perm is not null and expected <> '0'), 1206::bigint,
          'a permission table is readable only in the claim shapes of its class and by the roles that hold the permission');
select is((select count(*) from result where perm is not null and actual <> '0'), 1206::bigint,
          'and in no other combination of claims, role and session');
select is((select count(*) from result r join cls c on c.tbl = r.tbl
           where c.eff_perm in ('reports.read', 'costing.read', 'purchasing.read', 'alerts.read', 'pos.reopen')
             and (r.scenario like '% as cashier%' or r.scenario like '% as waiter%' or r.scenario like '% as kitchen%')
             and r.actual <> '0'), 0::bigint,
          'a cashier, a waiter or a kitchen login reads no sales, costs, purchases, alerts, imports, pending changes or audit log');
select is((select count(*) from result r join cls c on c.tbl = r.tbl
           where c.eff_perm = 'inventory.read' and (r.scenario like '% as cashier%' or r.scenario like '% as waiter%')
             and r.actual <> '0'), 0::bigint,
          'nor, as a cashier or a waiter, the ingredients and their unit conversions');
select is((select count(*) from result where tbl = 'pos_device' and scenario like '% by pin' and actual <> '0'), 0::bigint,
          'no PIN session reads the devices, whatever its role');

-- anon is denied at the privilege layer everywhere
select is((select count(*) from cls where pg_temp.seen('anon', '', tbl) is distinct from 'ERR 42501'), 0::bigint,
          'anon is denied on every table');

-- privileged roles see every row (3 rows in L tables and LP, 2 elsewhere; app_user-like tables have 1)
select is((select count(*) from cls where cls in ('T','F') and tbl not in ('tenant') and pg_temp.seen_test_tenants('service_role', tbl) is distinct from '2'), 0::bigint,
          'service_role sees both tenants in tenant-wide and full-scope tables');
select is((select count(*) from cls where cls in ('L','LP') and pg_temp.seen_test_tenants('service_role', tbl) is distinct from '3'), 0::bigint,
          'service_role sees all three location rows in location-scoped tables');
select is(pg_temp.seen_test_tenants('postgres', 'sale_ticket'), '3', 'postgres bypasses RLS');

select * from finish();
rollback;
