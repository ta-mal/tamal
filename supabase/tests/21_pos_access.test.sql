-- TM-121. Layers: privilege + policy. Who reads the POS tables from a person's session: tenant,
-- location and the role's permission (tamal_contracts.permissions), and which columns stay hidden.
-- 10_isolation runs the same rule over every table with generated rows; this file states it for
-- real orders, so "tenant A cannot read an order of tenant B" is written out.
begin;
select * from no_plan();

-- app.role_permissions: the table of tamal_contracts.permissions -------------------------------
select is(cardinality(app.role_permissions('owner')), 26, 'owner holds the 26 permissions');
select is((select array_agg(r::text order by r::text) from unnest(enum_range(null::app.member_role)) r where 'pos.kitchen' = any (app.role_permissions(r::text))),
          array['admin', 'cashier', 'kitchen', 'manager', 'owner', 'waiter'], 'pos.kitchen (TM-1441): the Cocina screen is for everyone but support');
select is((select array_agg(r::text order by r::text) from unnest(enum_range(null::app.member_role)) r where 'pos.sold_out' = any (app.role_permissions(r::text))),
          array['admin', 'kitchen', 'manager', 'owner'], 'pos.sold_out (#1664): the kitchen marks a dish agotado; waiters and cashiers still need a manager');
select is((select array_agg(r::text order by r::text) from unnest(enum_range(null::app.member_role)) r where 'sales.review' = any (app.role_permissions(r::text))),
          array['admin', 'manager', 'owner'], 'sales.review (#344): owner, admin and manager hold it, support does not');
select is(app.role_permissions('admin'), app.role_permissions('owner'), 'admin holds what the owner holds');
select is((select array_agg(p order by p) from unnest(app.role_permissions('owner')) p where p <> all (app.role_permissions('manager'))),
          array['finance.read', 'finance.write', 'settings.manage'], 'a manager lacks profit and settings, nothing else');
select is((select array_agg(p order by p) from unnest(app.role_permissions('cashier')) p),
          array['catalog.read', 'inventory.waste', 'pos.cash_movement', 'pos.kitchen', 'pos.pay', 'pos.sell', 'pos.shift'], 'cashier');
select is((select array_agg(p order by p) from unnest(app.role_permissions('waiter')) p),
          array['catalog.read', 'pos.kitchen', 'pos.sell'], 'waiter');
select is((select array_agg(p order by p) from unnest(app.role_permissions('kitchen')) p),
          array['catalog.read', 'inventory.count', 'inventory.read', 'inventory.waste', 'pos.kitchen', 'pos.sold_out'], 'kitchen');
select is((select array_agg(p order by p) from unnest(app.role_permissions('support')) p),
          array['alerts.read', 'catalog.read', 'costing.read', 'inventory.read', 'purchasing.read', 'reports.read'], 'support reads, never sells or approves');
select is(app.role_permissions('chef'), '{}'::text[], 'an unknown role holds nothing');
select is(app.role_permissions(null), '{}'::text[], 'no role holds nothing');
select is((select count(*) from unnest(enum_range(null::app.member_role)) r where cardinality(app.role_permissions(r::text)) = 0),
          0::bigint, 'every member_role has permissions');

-- app.has_permission: reads the app_role claim, fail-closed ----------------------------------------
create function pg_temp.eval(claims text, expr text) returns text language plpgsql as $$
declare r text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  begin
    execute 'select (' || expr || ')::text' into r;
  exception when others then
    r := 'ERR ' || sqlstate;
  end;
  reset role;
  return r;
end $$;

select is(pg_temp.eval('{"app_role":"owner"}', $q$app.has_permission('reports.read')$q$), 'true', 'an owner holds reports.read');
select is(pg_temp.eval('{"app_role":"support"}', $q$app.has_permission('reports.read')$q$), 'true', 'support holds reports.read');
select is(pg_temp.eval('{"app_role":"support"}', $q$app.has_permission('devices.manage')$q$), 'false', 'support does not manage devices');
select is(pg_temp.eval('{"app_role":"kitchen","session":"pin"}', $q$app.has_permission('pos.kitchen')$q$), 'true', 'a cook in by PIN holds pos.kitchen (TM-1441)');
select is(pg_temp.eval('{"app_role":"kitchen","session":"pin"}', $q$app.has_permission('pos.sell')$q$), 'false', 'and not pos.sell: a cook takes no order');
select is(pg_temp.eval('{"app_role":"support"}', $q$app.has_permission('pos.kitchen')$q$), 'false', 'support has no Cocina');
-- TM-265: a PIN session holds its role's permissions less the eight that need an account
select is(app.pin_session_excluded_permissions(), array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write', 'sales.review', 'costing.read', 'purchasing.read'],
          'what a PIN never opens: people, devices, settings, the money of the business, approving held sales, what dishes cost and what purchases cost');
select is(pg_temp.eval('{"app_role":"manager","session":"pin"}', $q$app.has_permission('purchasing.read')$q$), 'false', 'a manager in by PIN reads no purchase price (#648)');
select is(pg_temp.eval('{"app_role":"manager","session":"account"}', $q$app.has_permission('purchasing.read')$q$), 'true', 'the same manager with their account does');
select is(pg_temp.eval('{"app_role":"manager","session":"pin"}', $q$app.has_permission('costing.read')$q$), 'false', 'a manager in by PIN reads no dish cost or margin (#643)');
select is(pg_temp.eval('{"app_role":"manager","session":"account"}', $q$app.has_permission('costing.read')$q$), 'true', 'the same manager with their account does');
select is(pg_temp.eval('{"app_role":"manager","session":"pin"}', $q$app.has_permission('sales.review')$q$), 'false', 'a manager in by PIN may not review sales (#344)');
select is(pg_temp.eval('{"app_role":"manager","session":"account"}', $q$app.has_permission('sales.review')$q$), 'true', 'a manager in with their account may');
select is((select count(*) from unnest(app.pin_session_excluded_permissions()) p where p <> all (app.role_permissions('owner'))), 0::bigint, 'each of them is a permission');
select is(pg_temp.eval('{"app_role":"owner","session":"account"}', $q$app.has_permission('devices.manage')$q$), 'true', 'an owner in with their account manages devices');
select is(pg_temp.eval('{"app_role":"owner","session":"pin"}', $q$app.has_permission('devices.manage')$q$), 'false', 'the same owner in by PIN does not');
select is(pg_temp.eval('{"app_role":"owner","session":"pin"}', $q$app.has_permission('finance.read')$q$), 'false', 'nor sees the money of the business');
select is(pg_temp.eval('{"app_role":"owner","session":"account"}', $q$app.has_permission('finance.read')$q$), 'true', 'which the account does');
select is(pg_temp.eval('{"app_role":"owner"}', $q$app.has_permission('devices.manage')$q$), 'false', 'a claim that does not say how the person came in holds none of the eight');
select is(pg_temp.eval('{"app_role":"owner","session":"ACCOUNT"}', $q$app.has_permission('settings.manage')$q$), 'false', 'the session is matched exactly');
select is(pg_temp.eval('{"app_role":"owner","session":null}', $q$app.has_permission('staff.manage')$q$), 'false', 'a null session is not an account');
select is(pg_temp.eval('{"app_role":"manager","session":"pin"}', $q$app.has_permission('reports.read')$q$), 'true', 'a manager in by PIN still reads the reports');
select is(pg_temp.eval('{"app_role":"waiter","session":"pin"}', $q$app.has_permission('reports.read')$q$), 'false', 'a PIN adds nothing to a role');
select is((select count(*) from unnest(enum_range(null::app.member_role)) r, unnest(app.pin_session_excluded_permissions()) p
           where pg_temp.eval(format('{"app_role":"%s","session":"pin"}', r), format('app.has_permission(%L)', p)) <> 'false'), 0::bigint,
          'no role holds any of the eight by PIN');
select is(pg_temp.eval('{"app_role":"waiter"}', $q$app.has_permission('reports.read')$q$), 'false', 'a waiter does not hold reports.read');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null}', $q$app.has_permission('reports.read')$q$), 'false', 'an absent app_role holds nothing');
select is(pg_temp.eval('', $q$app.has_permission('reports.read')$q$), 'false', 'no claims hold nothing');
select is(pg_temp.eval('{"app_role":"OWNER"}', $q$app.has_permission('reports.read')$q$), 'false', 'the role is matched exactly');
select is(pg_temp.eval('{"app_role":["owner"]}', $q$app.has_permission('reports.read')$q$), 'false', 'a list is not a role');
select is(pg_temp.eval('{"app_role":null}', $q$app.has_permission('reports.read')$q$), 'false', 'a null role holds nothing');
select is(pg_temp.eval('{"role":"owner"}', $q$app.has_permission('reports.read')$q$), 'false', 'the Postgres `role` claim is not the application role');
select is(pg_temp.eval('{"app_role":"owner"}', $q$app.has_permission('reports.everything')$q$), 'false', 'an unknown permission is false');
select is(pg_temp.eval('{"app_role":"owner"}', $q$app.has_permission(null)$q$), 'false', 'a null permission is false');

-- who may run what -----------------------------------------------------------------------------
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p
           where p.pronamespace = 'app'::regnamespace
             and p.proname in ('next_sync_seq', 'record_sync_change', 'require_permission', 'guard_fact_update', 'block_delete',
                               'guard_fixed_columns', 'is_sync_flags', 'sync_flags', 'sync_head', 'lock_sync', 'touch_sync', 'touch_sync_order',
                               'touch_sync_change', 'guard_sync_counter', 'sync_location_changed', 'sync_settings_changed',
                               'pairing_wait', 'pairing_failed', 'pairing_succeeded',
                               'staff_location_mirror_active', 'staff_push_active', 'sync_tax_default_changed')
             and has_function_privilege('authenticated', p.oid, 'execute')),
          null, 'a session runs none of the sync, guard and policy-writing functions');
select ok(has_function_privilege('service_role', 'app.next_sync_seq(uuid, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.record_sync_change(uuid, uuid, text, uuid, boolean)', 'execute')
          and has_function_privilege('service_role', 'app.sync_head(uuid, uuid)', 'execute')
          and has_function_privilege('service_role', 'app.lock_sync(uuid, uuid)', 'execute'),
          'the backend runs the sync functions');
select ok(not has_function_privilege('service_role', 'app.require_permission(regclass, text)', 'execute'),
          'only a migration changes a policy');

-- app.require_permission refuses what it cannot express -------------------------------------------
select throws_ok($$select app.require_permission('public.dining_area', 'reports.everything')$$, 'P0001', 'unknown permission reports.everything', 'an unknown permission is refused');
select throws_ok($$select app.require_permission('public.sync_change', 'reports.read')$$, 'P0001', null, 'a backend-only table takes no permission');
select throws_ok($$select app.require_permission('public.pos_order', 'reports.read')$$, 'P0001', null, 'a table takes one permission, once');

-- fixtures: tenant A (Centro, Polanco) and tenant B, one order each with its whole document ---------
\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000002'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000002'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000001'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'B uno', 'America/Mexico_City');
insert into public.app_user (id, name) values ('11111111-1111-4111-8111-111111111111', 'Laura');

create function pg_temp.sell(tenant uuid, loc uuid, tag text) returns void language plpgsql as $$
declare
  o constant uuid := app.uuid_v7(); c constant uuid := app.uuid_v7(); s constant uuid := app.uuid_v7();
  who constant uuid := app.uuid_v7(); dev constant uuid := app.uuid_v7();
begin
  insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
    values (o, tenant, loc, '2026-12-01', tag, 'dine_in', 'open', now(), who, who, dev, now(), 1);
  insert into public.pos_check (id, tenant_id, location_id, order_id, seq, label) values (c, tenant, loc, o, 1, tag);
  insert into public.pos_order_line (tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax)
    values (tenant, loc, o, c, app.uuid_v7(), tag, 1, 2800, 0.16, now(), who, dev, 2800, 0, 2800, 386);
  insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, reference, created_at_device, created_by, device_id)
    values (tenant, loc, o, c, s, 'cash', 2800, tag, now(), who, dev);
  insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id, note)
    values (tenant, loc, o, 'opened', now(), who, dev, tag);
  insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, close_note, client_updated_at, change_seq)
    values (s, tenant, loc, dev, '2026-12-01', now(), who, 50000, null, now(), 2);
  insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, note, created_at_device, created_by, device_id, change_seq)
    values (tenant, loc, s, 'cash_out', 1000, 'supplies', tag, now(), who, dev, 3);
  insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
    values (dev, tenant, loc, tag, 'ios', '1.0.0', 'A', encode(sha256(tag::bytea), 'hex'), '11111111-1111-4111-8111-111111111111');
end $$;
select pg_temp.sell(:TA, :A1, 'A1');
select pg_temp.sell(:TA, :A2, 'A2');
select pg_temp.sell(:TB, :B1, 'B1');

-- the tag column of each table, to list what a session sees
create temp table tagged (tbl text primary key, col text not null);
insert into tagged values ('pos_order', 'folio'), ('pos_check', 'label'), ('pos_order_line', 'name'), ('pos_payment', 'reference'),
  ('pos_order_event', 'note'), ('pos_cash_movement', 'note'), ('pos_device', 'name');

create function pg_temp.sees(claims text, tbl text, col text) returns text language plpgsql as $$
declare r text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  begin
    execute format('select coalesce(string_agg(%I, '','' order by %I), ''<none>'') from public.%I', col, col, tbl) into r;
  exception when others then
    r := 'ERR ' || sqlstate;
  end;
  reset role;
  return r;
end $$;

-- every (session, table) pair against what it must see
create temp table session (name text primary key, claims text not null, orders text not null, devices text not null);
insert into session values
  ('A owner, all locations',    '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"account","app_role":"owner"}', 'A1,A2', 'A1,A2'),
  ('A admin, all locations',    '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"account","app_role":"admin"}', 'A1,A2', 'A1,A2'),
  ('A manager, Centro',         '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"],"session":"account","app_role":"manager"}', 'A1', 'A1'),
  ('A manager, Polanco',        '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a2a2a2a2-0000-7000-8000-000000000002"],"session":"account","app_role":"manager"}', 'A2', 'A2'),
  ('A support, all locations',  '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"account","app_role":"support"}', 'A1,A2', '<none>'),
  ('A cashier, all locations',  '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"account","app_role":"cashier"}', '<none>', '<none>'),
  ('A waiter, Centro',          '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"],"session":"account","app_role":"waiter"}', '<none>', '<none>'),
  ('A kitchen, all locations',  '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"account","app_role":"kitchen"}', '<none>', '<none>'),
  ('A owner, no location',      '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":[],"session":"account","app_role":"owner"}', '<none>', '<none>'),
  ('A owner, a B location',     '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["b1b1b1b1-0000-7000-8000-000000000001"],"session":"account","app_role":"owner"}', '<none>', '<none>'),
  ('A, no app_role',            '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null}', '<none>', '<none>'),
  ('B owner, all locations',    '{"tenant_id":"bbbbbbbb-0000-7000-8000-000000000002","location_ids":null,"session":"account","app_role":"owner"}', 'B1', 'B1'),
  -- TM-265: in by PIN, and a claim that does not say how
  ('A manager by PIN, Centro',  '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"],"session":"pin","app_role":"manager"}', 'A1', '<none>'),
  ('A owner by PIN',            '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"session":"pin","app_role":"owner"}', 'A1,A2', '<none>'),
  ('A owner, session not said', '{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"owner"}', 'A1,A2', '<none>'),
  ('owner of no tenant',        '{"location_ids":null,"session":"account","app_role":"owner"}', '<none>', '<none>');

create temp table seen as
-- TM-1753: the cash movements here are of open shifts, which ask for pos.reopen too: support,
-- which holds reports.read without it, reads none (99_pos_open_shift_float_rls.test.sql)
select s.name, t.tbl, case when t.tbl = 'pos_device' then s.devices
                           when t.tbl = 'pos_cash_movement' and s.name like '% support,%' then '<none>'
                           else s.orders end as expected,
       pg_temp.sees(s.claims, t.tbl, t.col) as actual
from session s cross join tagged t;
select diag(format('MISMATCH %s reading %s: expected %s, got %s', name, tbl, expected, actual)) from seen where expected is distinct from actual;
select is((select count(*) from seen), 112::bigint, '16 sessions x 7 tables were read');
select is((select count(*) from seen where expected is distinct from actual), 0::bigint,
          'each session reads the orders, payments, trail, cash and devices of its tenant, its locations and its permission, and nothing else');

-- the acceptance criterion, in one line each
select is((select actual from seen where name = 'A owner, all locations' and tbl = 'pos_order'), 'A1,A2', 'an owner of tenant A reads the orders of tenant A');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"owner"}',
                       $q$(select count(*) from public.pos_order where tenant_id = 'bbbbbbbb-0000-7000-8000-000000000002')$q$),
          '0', 'a user of tenant A cannot read an order of tenant B, even by asking for that tenant');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"owner"}',
                       $q$(select count(*) from public.pos_order_line l join public.pos_order o on o.id = l.order_id where o.folio = 'B1')$q$),
          '0', 'nor its lines through a join');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"owner"}',
                       $q$(select coalesce(sum(opening_float), 0) from public.pos_shift)$q$),
          '100000', 'the owner of A adds up the two shifts of A only');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"cashier"}',
                       $q$(select count(*) from public.pos_shift)$q$),
          '0', 'a cashier login reads no shift from a session (the POS device talks to the backend instead)');
select is(pg_temp.eval('', $q$(select count(*) from public.pos_order)$q$), '0', 'a session without claims reads no order');

-- anon is stopped by privilege, before any policy
create function pg_temp.anon_reads(tbl text) returns text language plpgsql as $$
declare n bigint;
begin
  set local role anon;
  begin
    execute format('select count(*) from public.%I', tbl) into n;
    reset role;
    return n::text;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;
select is((select count(*) from tagged where pg_temp.anon_reads(tbl) is distinct from 'ERR 42501'), 0::bigint, 'anon reads none of them');

-- hidden columns ---------------------------------------------------------------------------------
\set OWNER '''{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":null,"app_role":"owner","session":"account"}'''
insert into public.staff (id, tenant_id, display_name, pos_role, pin_salt, pin_key_sealed, pin_iterations, pin_digits) values
  ('57aff000-0000-7000-8000-000000000001', :TA, 'Juan', 'waiter', decode(repeat('01', 16), 'hex'), decode(repeat('ab', 61), 'hex'), 210000, 4);
insert into public.staff_location (tenant_id, staff_id, location_id, pin_lookup) values
  (:TA, '57aff000-0000-7000-8000-000000000001', :A1, '\xaa');

select is(pg_temp.eval(:OWNER, $q$(select string_agg(name, ',' order by name) from public.pos_device)$q$), 'A1,A2', 'an owner lists the paired devices');
select is(pg_temp.eval(:OWNER, $q$(select count(token_hash) from public.pos_device)$q$), 'ERR 42501', 'not even an owner reads a device token hash');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from (select * from public.pos_device) d)$q$), 'ERR 42501', 'select * on pos_device is refused, so the hash cannot leak by accident');
select is(pg_temp.eval(:OWNER, $q$(select display_name || ':' || pos_role || ':' || is_active from public.staff)$q$), 'Juan:waiter:true', 'a session reads who a staff member is');
select is(pg_temp.eval(:OWNER, $q$(select count(pin_key_sealed) from public.staff)$q$), 'ERR 42501', 'staff.pin_key_sealed is not readable');
select is(pg_temp.eval(:OWNER, $q$(select count(pin_digits) from public.staff)$q$), 'ERR 42501', 'staff.pin_digits is not readable');
select is(pg_temp.eval(:OWNER, $q$(select count(verifier_key_salt) from public.pos_device)$q$), 'ERR 42501', 'the salt of a device''s verifier key is not readable');
select is(pg_temp.eval(:OWNER, $q$(select count(verifier_key_version) from public.pos_device)$q$), 'ERR 42501', 'nor the version of the secret it comes from');
select is(pg_temp.eval(:OWNER, $q$(select count(pin_salt) from public.staff)$q$), 'ERR 42501', 'staff.pin_salt is not readable');
select is(pg_temp.eval(:OWNER, $q$(select count(pin_iterations) from public.staff)$q$), 'ERR 42501', 'staff.pin_iterations is not readable');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.staff_location where staff_is_active)$q$), '1', 'a session reads where a staff member works');
select is(pg_temp.eval(:OWNER, $q$(select count(pin_lookup) from public.staff_location)$q$), 'ERR 42501', 'staff_location.pin_lookup is not readable');

-- backend-only tables ----------------------------------------------------------------------------
-- TM-265: PIN sessions, their tokens, push keys and wrong pairing codes are the backend's
insert into public.pos_pin_session (id, tenant_id, location_id, staff_id, device_id, started_at, proof)
  select '51e55000-0000-7000-8000-000000000001', d.tenant_id, d.location_id, '57aff000-0000-7000-8000-000000000001', d.id, now(), 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA='
  from public.pos_device d where d.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and d.name = 'A1';
insert into public.pos_session_token (tenant_id, location_id, pin_session_id, device_id, staff_id, token_hash, expires_at)
  select s.tenant_id, s.location_id, s.id, s.device_id, s.staff_id, encode(sha256('token'), 'hex'), now() + interval '10 minutes'
  from public.pos_pin_session s where s.id = '51e55000-0000-7000-8000-000000000001';
insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  select s.tenant_id, s.location_id, s.device_id, encode(sha256('key'), 'hex'), encode(sha256('documents'), 'hex'), '{"results":[]}'
  from public.pos_pin_session s where s.id = '51e55000-0000-7000-8000-000000000001';
select app.pairing_failed(encode(sha256('203.0.113.7'), 'hex'));
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.pos_pin_session)$q$), 'ERR 42501', 'no session reads PIN sessions');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.pos_session_token)$q$), 'ERR 42501', 'nor their tokens');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.pos_push_key)$q$), 'ERR 42501', 'nor push keys and the answers they stand for');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.device_pairing_failure)$q$), 'ERR 42501', 'nor who mistyped a pairing code');
select is(pg_temp.eval(:OWNER, $q$app.pairing_wait(encode(sha256('203.0.113.7'), 'hex'))$q$), 'ERR 42501', 'a session cannot ask about, or count, pairing tries');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"],"session":"pin","app_role":"manager"}', $q$(select count(*) from public.pos_session_token)$q$),
          'ERR 42501', 'a PIN session cannot read the tokens of PIN sessions either');
insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
  values (:TA, :A1, encode(sha256('123456'), 'hex'), now() + interval '10 minutes', '11111111-1111-4111-8111-111111111111', 'Caja');
select app.record_sync_change(:TA, :A1, 'menu_item', app.uuid_v7());
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.device_pairing_code)$q$), 'ERR 42501', 'pairing codes are backend-only');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.sync_change)$q$), 'ERR 42501', 'the change feed is backend-only');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.sync_counter)$q$), 'ERR 42501', 'the sync counters are backend-only');
select is(pg_temp.eval(:OWNER, $q$app.next_sync_seq('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001')$q$), 'ERR 42501', 'a session cannot take a sync number');

-- TM-257: a change of the location or of the settings is recorded for the devices; the record
-- is the backend's, and what a session reads is what it read before
update public.location set name = 'Centro Histórico', receipt = '{"trade_name":"El Centro"}' where id = 'a1a1a1a1-0000-7000-8000-000000000001';
update public.tenant set settings = '{"tip_presets_pct":["10","15"]}' where id = 'aaaaaaaa-0000-7000-8000-000000000001';
select is((select string_agg(entity_type, ',' order by entity_type) from public.sync_change where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000001' and entity_type in ('location', 'settings')),
          'location,settings,settings', 'one row for the location, and one per location of the tenant for the settings');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.sync_change)$q$), 'ERR 42501', 'no session reads those rows');
select is(pg_temp.eval(:OWNER, $q$(select count(*) from public.sync_counter)$q$), 'ERR 42501', 'nor the counters they moved');
select is(pg_temp.eval(:OWNER, $q$app.sync_head('aaaaaaaa-0000-7000-8000-000000000001', 'a1a1a1a1-0000-7000-8000-000000000001')$q$), 'ERR 42501', 'nor where a location stands');
select is(pg_temp.eval(:OWNER, $q$(select string_agg(name, ',' order by name) from public.location)$q$), 'Centro Histórico,Polanco', 'the owner of A reads the changed location, and only A''s');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a2a2a2a2-0000-7000-8000-000000000002"],"app_role":"manager"}', $q$(select string_agg(name, ',' order by name) from public.location)$q$),
          'Polanco', 'a manager of Polanco still does not read Centro');
select is(pg_temp.eval('{"tenant_id":"bbbbbbbb-0000-7000-8000-000000000002","location_ids":null,"app_role":"owner"}', $q$(select string_agg(name, ',' order by name) from public.location)$q$),
          'B uno', 'and tenant B reads its own location only');
select is(pg_temp.eval(:OWNER, $q$(select settings ->> 'tip_presets_pct' from public.tenant)$q$), '["10", "15"]', 'the owner of A reads the changed settings of A');

-- setup tables follow the plain classes: every role holds catalog.read ------------------------------
insert into public.prep_station (tenant_id, location_id, name) values (:TA, :A1, 'Cocina A1'), (:TA, :A2, 'Cocina A2'), (:TB, :B1, 'Cocina B1');
insert into public.modifier_group (tenant_id, name) values (:TA, 'Salsa A'), (:TB, 'Salsa B');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"],"app_role":"waiter"}',
                       $q$(select string_agg(name, ',' order by name) from public.prep_station)$q$), 'Cocina A1', 'a waiter login reads the stations of its location');
select is(pg_temp.eval('{"tenant_id":"aaaaaaaa-0000-7000-8000-000000000001","location_ids":["a1a1a1a1-0000-7000-8000-000000000001"]}',
                       $q$(select string_agg(name, ',' order by name) from public.modifier_group)$q$), 'Salsa A', 'modifier groups are tenant-level and ask for no role');

select * from finish();
rollback;
