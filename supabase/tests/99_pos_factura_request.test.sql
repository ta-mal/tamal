-- #1904 (migration 20261229170000, proposed, "nota-factura"): a guest asks for a factura at the
-- table. Only who may reopen (`pos.reopen`: owner, admin, manager, by account or PIN session) reads
-- the requests of a location; waiter, cashier, kitchen and support read none; another location's
-- and another tenant's are not read. `anon` and `authenticated` write nothing and run neither
-- function (only the backend, `service_role`, does). A request is added once (the first write
-- wins), marked done once, and the audit row of "done" carries no RFC and no email.
begin;
select * from no_plan();

\set T '''f1904000-0000-7000-8000-000000000001'''
\set L1 '''f1904000-0000-7000-8000-0000000000a1'''
\set L2 '''f1904000-0000-7000-8000-0000000000a2'''
\set TB '''f1904000-0000-7000-8000-000000000002'''
\set LB '''f1904000-0000-7000-8000-0000000000b1'''
\set D1 '''f1904000-0000-7000-8000-0000000000d1'''
\set D2 '''f1904000-0000-7000-8000-0000000000d2'''
\set DB '''f1904000-0000-7000-8000-0000000000d3'''
\set U '''f1904000-0000-7000-8000-00000000000e'''
\set GERENTE '''f1904000-0000-7000-8000-0000000000f1'''
\set MESERA '''f1904000-0000-7000-8000-0000000000f2'''
\set SOPORTE '''f1904000-0000-7000-8000-0000000000f3'''
\set GERENTE2 '''f1904000-0000-7000-8000-0000000000f4'''
\set BAJA '''f1904000-0000-7000-8000-0000000000f5'''
\set ORDER '''f1904000-0000-7000-8000-0000000000c1'''
\set R1 '''f1904000-0000-7000-8000-0000000000e1'''
\set R2 '''f1904000-0000-7000-8000-0000000000e2'''
\set R3 '''f1904000-0000-7000-8000-0000000000e3'''
\set R4 '''f1904000-0000-7000-8000-0000000000e4'''

insert into public.tenant (id, name) values (:T, 'Factura 1904'), (:TB, 'Factura 1904 B');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Polanco', 'America/Mexico_City'),
  (:TB, :LB, 'B uno', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  (:D1, :T, :L1, 'Caja', 'android', '1.0.0', 'A', encode(sha256('t1904a'::bytea), 'hex'), :U),
  (:D2, :T, :L2, 'Caja', 'android', '1.0.0', 'B', encode(sha256('t1904b'::bytea), 'hex'), :U),
  (:DB, :TB, :LB, 'Caja', 'android', '1.0.0', 'C', encode(sha256('t1904c'::bytea), 'hex'), :U);
insert into public.staff (id, tenant_id, display_name, pos_role, is_active) values
  (:GERENTE, :T, 'Ana', 'manager', true), (:MESERA, :T, 'Beto', 'waiter', true),
  (:SOPORTE, :T, 'Chuy', 'support', true), (:GERENTE2, :T, 'Dora', 'manager', true),
  (:BAJA, :T, 'Eva', 'manager', false);
insert into public.staff_location (tenant_id, staff_id, location_id) values
  (:T, :GERENTE, :L1), (:T, :MESERA, :L1), (:T, :SOPORTE, :L1), (:T, :GERENTE2, :L2), (:T, :BAJA, :L1);
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by, assigned_to, device_id, client_updated_at, change_seq)
  values (:ORDER, :T, :L1, '2026-12-28', 'A-0012', 'dine_in', now(), :MESERA, :MESERA, :D1, now(), 1);

-- the backend adds requests as a tablet does -------------------------------------------------------
select is((select applied from app.pos_add_factura_request(:D1, :R1, :ORDER, null, 'TACO900101AB1', 'ana@example.com',
             'Taquería Ejemplo', '06600', '601', '{}', now(), :MESERA)), true,
          'a new request is applied');
select is((select flags from app.pos_add_factura_request(:D1, :R2, 'f1904000-0000-7000-8000-0000000000ff', null, 'x', 'y',
             null, null, null, array['rfc_invalid', 'email_invalid'], now(), :MESERA)),
          array['rfc_invalid', 'email_invalid', 'order_unknown'],
          'an order the server does not know is flagged next to what the backend flagged, not refused');
select is((select applied from app.pos_add_factura_request(:D1, :R1, :ORDER, null, 'OTRO900101AB1', 'otro@example.com',
             null, null, null, '{}', now(), :MESERA)), false,
          'the same id again is unchanged');
select is((select rfc from public.pos_factura_request where id = :R1), 'TACO900101AB1',
          'and nothing was rewritten');
select is((select requested_by from public.pos_factura_request where id = :R1), :MESERA::uuid,
          'it names the staff member of the tablet');
select throws_ok($$select * from app.pos_add_factura_request('f1904000-0000-7000-8000-0000000000d3',
    'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000c1', null, 'a', 'b',
    null, null, null, '{}', now(), null)$$, '23505', null,
  'another place''s id is taken, and says nothing about it');
select throws_ok($$select * from app.pos_add_factura_request('f1904000-0000-7000-8000-0000000000aa',
    'f1904000-0000-7000-8000-0000000000e9', 'f1904000-0000-7000-8000-0000000000c1', null, 'a', 'b',
    null, null, null, '{}', now(), null)$$, 'P0002', null, 'a device that is not paired adds nothing');

-- two more at Polanco and tenant B: one each
select is((select applied from app.pos_add_factura_request(:D2, :R3, 'f1904000-0000-7000-8000-0000000000fe', null, 'XAXX010101000', 'p@example.com',
             null, null, null, '{}', now(), null)), true, 'Polanco adds its own');
select is((select applied from app.pos_add_factura_request(:DB, :R4, 'f1904000-0000-7000-8000-0000000000fd', null, 'XAXX010101000', 'b@example.com',
             null, null, null, '{}', now(), null)), true, 'tenant B adds its own');

-- the claims as the API sends them, and what a session reads at Centro -------------------------------
create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', 'f1904000-0000-7000-8000-000000000001', 'app_role', app_role,
                            'session', session,
                            'location_ids', case when session = 'pin' then jsonb_build_array('f1904000-0000-7000-8000-0000000000a1') end)::text
$$;

create function pg_temp.seen(claims text) returns text language plpgsql as $$
declare s text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  select coalesce(string_agg(right(id::text, 2), ',' order by id), '') into s from public.pos_factura_request;
  reset role;
  return s;
end $$;

select is(pg_temp.seen(pg_temp.claims('owner', 'account')), 'e1,e2,e3', 'an owner reads every request of the tenant');
select is(pg_temp.seen(pg_temp.claims('admin', 'account')), 'e1,e2,e3', 'an admin too');
select is(pg_temp.seen(pg_temp.claims('manager', 'account')), 'e1,e2,e3', 'a manager with an account too');
select is(pg_temp.seen(pg_temp.claims('manager', 'pin')), 'e1,e2', 'a manager by PIN session reads the tablet''s location''s requests only (Centro''s)');
select is(pg_temp.seen(pg_temp.claims('waiter', 'account')), '', 'a waiter reads none');
select is(pg_temp.seen(pg_temp.claims('cashier', 'account')), '', 'a cashier reads none');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'account')), '', 'the kitchen reads none');
select is(pg_temp.seen(pg_temp.claims('support', 'account')), '', 'support reads none');
select is(pg_temp.seen(pg_temp.claims('owner', 'pin')), 'e1,e2', 'an owner by PIN session reads the tablet''s location''s requests');
select is(pg_temp.seen(pg_temp.claims('support', 'pin')), '', 'support by PIN session reads none');
select is(pg_temp.seen(pg_temp.claims('waiter', 'pin')), '', 'a waiter by PIN reads none');
select is(pg_temp.seen(pg_temp.claims('cashier', 'pin')), '', 'a cashier by PIN reads none');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'pin')), '', 'the kitchen by PIN reads none');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :TB, 'location_ids', null, 'session', 'account', 'app_role', 'owner')::text),
          'e4', 'tenant B''s owner reads only tenant B''s');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :T, 'location_ids', jsonb_build_array(:L2), 'session', 'account', 'app_role', 'manager')::text),
          'e3', 'a manager of Polanco reads only Polanco''s');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :T, 'location_ids', null)::text), '',
          'a claim without app_role reads none');

select is(obj_description('public.pos_factura_request'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=pos.reopen', 'the table comment names pos.reopen');

-- nobody writes it directly ---------------------------------------------------------------------------
select is(set_config('request.jwt.claims', pg_temp.claims('owner', 'account'), true), pg_temp.claims('owner', 'account'),
          'an owner signs in');
set local role authenticated;
select throws_ok($$insert into public.pos_factura_request (id, tenant_id, location_id, device_id, order_id, rfc, email, requested_at)
  values (gen_random_uuid(), 'f1904000-0000-7000-8000-000000000001', 'f1904000-0000-7000-8000-0000000000a1',
          'f1904000-0000-7000-8000-0000000000d1', gen_random_uuid(), 'a', 'b', now())$$,
  '42501', null, 'an owner cannot insert');
select throws_ok($$update public.pos_factura_request set done_at = now()$$, '42501', null, 'nor update');
select throws_ok($$delete from public.pos_factura_request$$, '42501', null, 'nor delete');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f1')$$,
  '42501', null, 'nor mark one done: only the backend runs the function');
select throws_ok($$select * from app.pos_add_factura_request('f1904000-0000-7000-8000-0000000000d1',
  gen_random_uuid(), 'f1904000-0000-7000-8000-0000000000c1', null, 'a', 'b', null, null, null, '{}', now(), null)$$,
  '42501', null, 'nor add one');
reset role;
set local role anon;
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f1')$$,
  '42501', null, 'anon neither');
reset role;

-- marking it done ---------------------------------------------------------------------------------------
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f2')$$,
  '42501', null, 'a waiter may not mark one done');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f3')$$,
  '42501', null, 'nor support');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f4')$$,
  '42501', null, 'nor a manager of another location');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e1', 'f1904000-0000-7000-8000-0000000000f5')$$,
  '42501', null, 'nor one who was let go');
select is((select done_at from public.pos_factura_request where id = :R1), null, 'nothing changed by those refusals');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e3', 'f1904000-0000-7000-8000-0000000000f1')$$,
  'P0002', null, 'another location''s request is not found');
select throws_ok($$select app.set_factura_request_done('f1904000-0000-7000-8000-0000000000d1',
  'f1904000-0000-7000-8000-0000000000e4', 'f1904000-0000-7000-8000-0000000000f1')$$,
  'P0002', null, 'nor another tenant''s');

select is(app.set_factura_request_done(:D1, :R1, :GERENTE), true, 'the manager marks it done');
select is((select done_by from public.pos_factura_request where id = :R1), :GERENTE::uuid, 'and it names them');
select is((select count(*)::int from public.pos_factura_request where id = :R1 and done_at is not null), 1, 'with the time');
select is(app.set_factura_request_done(:D1, :R1, :GERENTE), false, 'a second time changes nothing');
select is((select count(*)::int from public.audit_log where entity_id = :R1 and action = 'factura_request.done'), 1,
          'and writes no second audit row');
select is((select after from public.audit_log where entity_id = :R1 and action = 'factura_request.done'),
          jsonb_build_object('status', 'done', 'done_by', :GERENTE::uuid, 'device_id', :D1::uuid),
          'the audit row says who and on which tablet');
select is((select count(*)::int from public.audit_log where entity_id = :R1
             and (before::text || after::text) ~* '(TACO900101AB1|OTRO900101AB1|@|Taquer)'), 0,
          'and holds no RFC, no email and no name');
select is((select count(*)::int from public.audit_log where entity_id in (:R1, :R2, :R3, :R4)), 1,
          'adding a request writes no audit row of its own');

select * from finish();
rollback;
