-- TM-1753 (#1753, follow-up of #1743, proposed "fondo-solo-reabre"): row-level security keeps an
-- open shift's money for who may reopen (`pos.reopen`), as the API does since #1743. A session
-- with `reports.read` but not `pos.reopen` (support) reads no open shift (its opening_float,
-- received and resolution) and no cash movement of one; a counted shift and its movements read as
-- before. Nor their audit rows (a pushed shift's whole document, a movement's amount). Cashier,
-- waiter and kitchen hold no `reports.read` and read none of them. The device's
-- snapshot and pull run as the backend (service_role) and still carry the open shift.
begin;
select * from no_plan();

\set T '''d1753000-0000-7000-8000-000000000001'''
\set L '''d1753000-0000-7000-8000-0000000000a1'''
\set L2 '''d1753000-0000-7000-8000-0000000000a2'''
\set TB '''d1753000-0000-7000-8000-000000000002'''
\set LB '''d1753000-0000-7000-8000-0000000000b1'''
\set OPEN '''d1753000-0000-7000-8000-00000000005a'''
\set CLOSED '''d1753000-0000-7000-8000-00000000005b'''
\set CLOSED2 '''d1753000-0000-7000-8000-00000000005c'''
\set CLOSEDB '''d1753000-0000-7000-8000-00000000005d'''
\set WHO '''d1753000-0000-7000-8000-0000000000ee'''
\set DEV '''d1753000-0000-7000-8000-0000000000dd'''

insert into public.tenant (id, name) values (:T, 'Tenant 1753'), (:TB, 'Tenant 1753 B');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Polanco', 'America/Mexico_City'),
  (:TB, :LB, 'B uno', 'America/Mexico_City');

-- an open shift (float $500.00), a counted one (float $700.00) at Centro, a counted one at
-- Polanco and one of tenant B
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
  values (:OPEN, :T, :L, :DEV, '2026-12-27', now(), :WHO, 50000, now(), 1);
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, status,
                              closed_at, closed_by, counted_cash, device_expected_cash, client_updated_at, change_seq)
  values (:CLOSED, :T, :L, :DEV, '2026-12-26', now() - interval '1 day', :WHO, 70000, 'closed',
          now() - interval '20 hours', :WHO, 70000, 70000, now(), 2),
         (:CLOSED2, :T, :L2, :DEV, '2026-12-26', now() - interval '1 day', :WHO, 80000, 'closed',
          now() - interval '20 hours', :WHO, 80000, 80000, now(), 3),
         (:CLOSEDB, :TB, :LB, :DEV, '2026-12-26', now() - interval '1 day', :WHO, 90000, 'closed',
          now() - interval '20 hours', :WHO, 90000, 90000, now(), 4);

-- a cash movement in each, one naming no shift the server holds yet, and two that name a counted
-- shift of another location or another tenant (a shift id is stored as sent)
insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, note, created_at_device, created_by, device_id, change_seq) values
  (:T, :L, :OPEN, 'cash_out', 1000, 'supplies', 'open-shift', now(), :WHO, :DEV, 10),
  (:T, :L, :CLOSED, 'cash_out', 2000, 'supplies', 'closed-shift', now(), :WHO, :DEV, 11),
  (:T, :L, 'd1753000-0000-7000-8000-0000000000ff', 'cash_out', 3000, 'supplies', 'no-shift', now(), :WHO, :DEV, 12),
  (:T, :L, :CLOSED2, 'cash_out', 4000, 'supplies', 'other-location-shift', now(), :WHO, :DEV, 13),
  (:T, :L, :CLOSEDB, 'cash_out', 5000, 'supplies', 'other-tenant-shift', now(), :WHO, :DEV, 14);

-- a person's claims as the API sends them (mermia_api.v1.session): an account with every
-- location, or a PIN session at the tablet's location alone
create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', 'd1753000-0000-7000-8000-000000000001', 'app_role', app_role,
                            'session', session,
                            'location_ids', case when session = 'pin' then jsonb_build_array('d1753000-0000-7000-8000-0000000000a1') end)::text
$$;

-- what a session reads of a table: the sorted list of one column, at Centro
create function pg_temp.seen(claims text, tbl text, col text) returns text language plpgsql as $$
declare s text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select coalesce(string_agg(%I::text, '','' order by %I::text), '''') from public.%I where location_id = %L',
                 col, col, tbl, 'd1753000-0000-7000-8000-0000000000a1') into s;
  reset role;
  return s;
end $$;

-- who may not reopen reads no open shift ----------------------------------------------------------
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'pos_shift', 'opening_float'), '70000',
          'support reads the counted shift''s float, never the open one''s');
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'pos_cash_movement', 'note'), 'closed-shift',
          'support reads the cash movements of a counted shift only: none of an open one, of a shift not yet received, or of another location''s or tenant''s');
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'pos_shift', 'status'), 'closed',
          'the open shift''s row is left out whole, so its received floats and resolution with it');
select is(pg_temp.seen(pg_temp.claims('cashier', 'account'), 'pos_shift', 'opening_float'), '',
          'a cashier reads no shift float');
select is(pg_temp.seen(pg_temp.claims('cashier', 'pin'), 'pos_shift', 'opening_float'), '',
          'nor by PIN');
select is(pg_temp.seen(pg_temp.claims('waiter', 'account'), 'pos_shift', 'opening_float'), '',
          'a waiter reads no shift float');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'account'), 'pos_shift', 'opening_float'), '',
          'the kitchen reads no shift float');
select is(pg_temp.seen(pg_temp.claims('cashier', 'account'), 'pos_cash_movement', 'note'), '',
          'a cashier reads no cash movement');
select is(pg_temp.seen(pg_temp.claims('waiter', 'account'), 'pos_cash_movement', 'note'), '',
          'nor a waiter');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'account'), 'pos_cash_movement', 'note'), '',
          'nor the kitchen');

-- who may reopen reads both, as before --------------------------------------------------------------
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'pos_shift', 'opening_float'), '50000,70000',
          'a manager reads the open shift''s float and the counted one''s');
select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'pos_shift', 'opening_float'), '50000,70000',
          'by PIN too (pos.reopen is not held back from a PIN session)');
select is(pg_temp.seen(pg_temp.claims('owner', 'account'), 'pos_shift', 'opening_float'), '50000,70000',
          'an owner reads both');
select is(pg_temp.seen(pg_temp.claims('admin', 'account'), 'pos_shift', 'opening_float'), '50000,70000',
          'an admin reads both');
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'pos_cash_movement', 'note'),
          'closed-shift,no-shift,open-shift,other-location-shift,other-tenant-shift',
          'a manager reads every cash movement of the location, whatever shift it names');
select is(pg_temp.seen(pg_temp.claims('manager', 'pin'), 'pos_cash_movement', 'note'),
          'closed-shift,no-shift,open-shift,other-location-shift,other-tenant-shift',
          'by PIN too');
select is(pg_temp.seen(pg_temp.claims('owner', 'account'), 'pos_cash_movement', 'note'),
          'closed-shift,no-shift,open-shift,other-location-shift,other-tenant-shift',
          'and an owner');

-- the rest of the policy holds: tenant, location, reports.read --------------------------------------
select is(pg_temp.seen(jsonb_build_object('tenant_id', :T, 'location_ids', jsonb_build_array(:L2), 'session', 'account', 'app_role', 'manager')::text,
                       'pos_shift', 'opening_float'), '',
          'a manager of Polanco reads no Centro shift');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :TB, 'location_ids', null, 'session', 'account', 'app_role', 'owner')::text,
                       'pos_shift', 'opening_float'), '',
          'nor does tenant B''s owner');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :T, 'location_ids', null)::text, 'pos_shift', 'opening_float'), '',
          'a claim without app_role reads no shift');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :TB, 'location_ids', null, 'session', 'account', 'app_role', 'owner')::text,
                       'pos_cash_movement', 'note'), '',
          'tenant B''s owner reads no cash movement of tenant A, not even the one naming B''s counted shift');
select is(pg_temp.seen(jsonb_build_object('tenant_id', :T, 'location_ids', null)::text, 'pos_cash_movement', 'note'), '',
          'a claim without app_role reads no cash movement');

-- the audit log: a push of a shift carries its whole document, a cash movement its amount ---------
insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, after)
select :T, 'system', 'pos', a.action, a.entity_type, a.entity_id, a.after
from (values
  ('open-shift', 'pos_shift', :OPEN::uuid, '{"opening_float": 50000}'::jsonb),
  ('closed-shift', 'pos_shift', :CLOSED::uuid, '{"opening_float": 70000}'::jsonb),
  ('open-cash', 'pos_cash_movement', (select id from public.pos_cash_movement where note = 'open-shift'), '{"amount": 1000}'::jsonb),
  ('closed-cash', 'pos_cash_movement', (select id from public.pos_cash_movement where note = 'closed-shift'), '{"amount": 2000}'::jsonb),
  ('stray-cash', 'pos_cash_movement', (select id from public.pos_cash_movement where note = 'other-location-shift'), '{"amount": 4000}'::jsonb),
  ('unknown-shift', 'pos_shift', 'd1753000-0000-7000-8000-0000000000ff'::uuid, '{"opening_float": 1}'::jsonb),
  ('location', 'location', :L::uuid, '{"name": "Centro"}'::jsonb),
  ('no-entity', null, null, null)) a(action, entity_type, entity_id, after);

create function pg_temp.audit_seen(claims text) returns text language plpgsql as $$
declare s text;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  -- the cash outs above also wrote expense.from_cash_out rows, left aside here
  -- TODO: #1766 an expense's audit rows ask for finance.read too
  select coalesce(string_agg(action, ',' order by action), '') into s from public.audit_log
  where tenant_id = 'd1753000-0000-7000-8000-000000000001' and entity_type is distinct from 'expense';
  reset role;
  return s;
end $$;
select is(pg_temp.audit_seen(pg_temp.claims('support', 'account')), 'closed-cash,closed-shift,location,no-entity',
          'support reads the audit of a counted shift and its cash, and every other row, but not an open shift''s, its cash, a stray movement or an unknown shift');
select is(pg_temp.audit_seen(pg_temp.claims('manager', 'account')),
          'closed-cash,closed-shift,location,no-entity,open-cash,open-shift,stray-cash,unknown-shift',
          'a manager with every location reads the whole audit log');
select is(pg_temp.audit_seen(pg_temp.claims('owner', 'account')),
          'closed-cash,closed-shift,location,no-entity,open-cash,open-shift,stray-cash,unknown-shift',
          'and an owner');
select is(pg_temp.audit_seen(pg_temp.claims('cashier', 'account')), '', 'a cashier reads no audit row');

-- the shift is counted: support reads it and its movements ------------------------------------------
update public.pos_shift set status = 'closed', closed_at = now(), closed_by = :WHO, counted_cash = 49000,
                            device_expected_cash = 49000
  where id = :OPEN;
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'pos_shift', 'opening_float'), '50000,70000',
          'once counted, support reads the shift''s float');
select is(pg_temp.seen(pg_temp.claims('support', 'account'), 'pos_cash_movement', 'note'), 'closed-shift,open-shift',
          'and its cash movements');
select is(pg_temp.audit_seen(pg_temp.claims('support', 'account')), 'closed-cash,closed-shift,location,no-entity,open-cash,open-shift',
          'and their audit rows');

-- the policy: reports.read first (00_catalog reads the first permission), then pos.reopen -------------
select ok((select pg_get_expr(p.polqual, p.polrelid) from pg_policy p where p.polrelid = 'public.pos_shift'::regclass)
            ~ $re$has_permission\('reports\.read'::text\).*has_permission\('pos\.reopen'::text\)$re$,
          'pos_shift''s policy asks reports.read, then pos.reopen for an open shift');
select ok((select pg_get_expr(p.polqual, p.polrelid) from pg_policy p where p.polrelid = 'public.pos_cash_movement'::regclass)
            ~ $re$has_permission\('reports\.read'::text\).*has_permission\('pos\.reopen'::text\)$re$,
          'pos_cash_movement''s policy asks reports.read, then pos.reopen unless its shift is counted');
select ok((select pg_get_expr(p.polqual, p.polrelid) from pg_policy p where p.polrelid = 'public.audit_log'::regclass)
            ~ $re$has_permission\('reports\.read'::text\).*has_permission\('pos\.reopen'::text\)$re$,
          'audit_log''s policy asks reports.read, then pos.reopen for a shift''s or a cash movement''s row');

-- the backend's device reads (snapshot, pull) are not a person's: they still carry the open shift ----
-- (a close is set once, so a second open shift stands in for the one counted above)
insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, client_updated_at, change_seq)
  values ('d1753000-0000-7000-8000-00000000005e', :T, :L, :DEV, '2026-12-27', now(), :WHO, 60000, now(), 20);
insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, note, created_at_device, created_by, device_id, change_seq)
  values (:T, :L, 'd1753000-0000-7000-8000-00000000005e', 'cash_in', 1500, 'change', 'second-open-shift', now(), :WHO, :DEV, 21);
set local role service_role;
select is((select string_agg(part, ',' order by part) from app.pos_snapshot_documents(:T, :L) d
           where d.entity_id = 'd1753000-0000-7000-8000-00000000005e'
              or d.entity_id in (select m.id from public.pos_cash_movement m where m.note = 'second-open-shift')),
          'cash_movements,open_shifts', 'the snapshot still lists the open shift and its cash movement');
select is((app.pos_shift_document(:T, 'd1753000-0000-7000-8000-00000000005e') ->> 'opening_float'), '60000',
          'and the shift''s document carries its float to the paired tablet');
select is((select string_agg(p.entity_type || ':' || p.present, ',' order by p.entity_type desc)
           from app.pos_sync_page(:T, :L, 0, app.sync_head(:T, :L), 1001) p
           where p.entity_id = 'd1753000-0000-7000-8000-00000000005e'
              or p.entity_id in (select m.id from public.pos_cash_movement m where m.note = 'second-open-shift')),
          'shift:true,cash_movement:true', 'a pull''s page carries the open shift and its cash movement');
reset role;

select * from finish();
rollback;
