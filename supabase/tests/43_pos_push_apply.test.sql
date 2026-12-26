-- TM-162. Layer: push apply. The functions POST /v1/pos/sync/push writes through
-- (supabase/migrations/20261205090000_pos_push_apply.sql): the device decides the tenant and the
-- location, a write of another place is refused, an id of another document is a clash, each write
-- leaves its audit row, duplicate folios are flagged on both orders, and a push key keeps its answer.
-- The merge and the whole push are Python's (apps/api/tests/pos/test_push_apply_db.py).
begin;
select * from no_plan();

insert into public.tenant (id, name) values
  ('f3000000-0000-7000-8000-000000000000', 'Empuje'), ('f4000000-0000-7000-8000-000000000000', 'Otro');
insert into public.location (tenant_id, id, name, timezone) values
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City'),
  ('f4000000-0000-7000-8000-000000000000', 'f4000000-0000-7000-8000-0000000000a1', 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f3000000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f3000000-0000-7000-8000-0000000000d1', 'f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d1'::bytea), 'hex'), 'f3000000-0000-7000-8000-00000000000e'),
  ('f3000000-0000-7000-8000-0000000000d2', 'f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a2',
   'Caja 2', 'ios', '1.0.0', 'B', encode(sha256('d2'::bytea), 'hex'), 'f3000000-0000-7000-8000-00000000000e'),
  ('f3000000-0000-7000-8000-0000000000d3', 'f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1',
   'Caja vieja', 'ios', '1.0.0', 'C', encode(sha256('d3'::bytea), 'hex'), 'f3000000-0000-7000-8000-00000000000e');
update public.pos_device set revoked_at = now() where id = 'f3000000-0000-7000-8000-0000000000d3';

-- An order as the merge returns it: a check, one line, one event.
create function pg_temp.doc(id text, folio text, loc text default 'f3000000-0000-7000-8000-0000000000a1',
                            line text default 'f3000000-0000-7000-8000-00000000e001') returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', loc, 'business_date', '2026-12-03', 'folio', folio, 'channel', 'dine_in',
    'table_id', null, 'table_label', null, 'guests', null, 'status', 'open', 'split_mode', 'none', 'reopen_count', 0,
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f3000000-0000-7000-8000-0000000000b1',
    'assigned_to', 'f3000000-0000-7000-8000-0000000000b1', 'device_id', 'f3000000-0000-7000-8000-0000000000d1',
    'closed_at', null, 'cancelled_at', null, 'merged_into_order_id', null, 'note', null, 'name', null, 'discount', null,
    'pickup_at', null, 'pickup_due_at', null,
    'changed_at', jsonb_build_object('table', null, 'guests', null, 'assigned_to', null, 'note', null,
                                     'name', null, 'channel', null, 'discount', null, 'split', null,
                                     'pickup', null),
    'lines', jsonb_build_array(jsonb_build_object(
      'id', line, 'menu_item_id', 'f3000000-0000-7000-8000-000000000101', 'name', 'Taco', 'short_name', null,
      'qty', '1.000000', 'price', 2800, 'tax_rate', '0.1600', 'modifiers', '[]'::jsonb, 'note', null, 'seat', null,
      'check_id', 'f3000000-0000-7000-8000-2000' || right(id, 8), 'station_id', null,
      'created_at', '2026-12-03T20:00:00+00:00', 'created_by', 'f3000000-0000-7000-8000-0000000000b1',
      'device_id', 'f3000000-0000-7000-8000-0000000000d1', 'sent_at', null, 'void', null, 'replaces_line_id', null,
      'superseded_by', null, 'discount', null, 'changed_at', jsonb_build_object('check', null, 'discount', null),
      'amounts', jsonb_build_object('gross', 2800, 'discount', 0, 'net', 2800, 'tax', 386))),
    'checks', jsonb_build_array(jsonb_build_object(
      'id', 'f3000000-0000-7000-8000-2000' || right(id, 8), 'seq', 1, 'label', null, 'equal_part', null,
      'in_split', true, 'status', 'open', 'fiscal_status', 'none',
      'totals', jsonb_build_object('gross', 2800, 'subtotal', 2414, 'discount', 0, 'tax', 386, 'total', 2800,
                                   'tip', 0, 'paid', 0, 'due', 2800))),
    'payments', '[]'::jsonb,
    'events', jsonb_build_array(jsonb_build_object(
      'id', 'f3000000-0000-7000-8000-1000' || right(id, 8), 'kind', 'opened', 'at', '2026-12-03T20:00:00+00:00',
      'by', 'f3000000-0000-7000-8000-0000000000b1', 'authorized_by', null, 'authorization_proof', null,
      'device_id', 'f3000000-0000-7000-8000-0000000000d1', 'reason_code', null, 'note', null, 'data', '{}'::jsonb)),
    'totals', jsonb_build_object('gross', 2800, 'subtotal', 2414, 'discount', 0, 'tax', 386, 'total', 2800,
                                 'tip', 0, 'paid', 0, 'due', 2800),
    'updated_at', '2026-12-03T20:00:00+00:00', 'flags', '[]'::jsonb) $$;
-- A shift of location Dos that names device d1 in its body, and a cash movement into it.
create function pg_temp.shift_doc() returns jsonb language sql as $$
  select jsonb_build_object(
    'id', 'f3000000-0000-7000-8000-00000000c001', 'location_id', 'f3000000-0000-7000-8000-0000000000a2',
    'device_id', 'f3000000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-03',
    'opened_at', '2026-12-03T14:00:00-06:00', 'opened_by', 'f3000000-0000-7000-8000-0000000000b1',
    'opening_float', 0, 'status', 'open', 'close', null, 'updated_at', '2026-12-03T14:00:00-06:00',
    'flags', '[]'::jsonb) $$;
create function pg_temp.cash_doc() returns jsonb language sql as $$
  select jsonb_build_object(
    'id', 'f3000000-0000-7000-8000-00000000c101', 'shift_id', 'f3000000-0000-7000-8000-00000000c001',
    'kind', 'cash_in', 'amount', 100, 'reason_code', 'cambio', 'note', null, 'expense_category_id', null,
    'corrects_id', null, 'created_at', '2026-12-03T14:10:00-06:00',
    'created_by', 'f3000000-0000-7000-8000-0000000000b1', 'authorized_by', null, 'authorization_proof', null,
    'device_id', 'f3000000-0000-7000-8000-0000000000d1', 'flags', '[]'::jsonb) $$;
-- The SQLSTATE and the constraint a statement raises: how the push tells refusals apart.
create function pg_temp.refusal(stmt text) returns text language plpgsql as $$
declare
  c text;
begin
  execute stmt;
  return 'OK';
exception when others then
  get stacked diagnostics c = constraint_name;
  return sqlstate || ' ' || coalesce(nullif(c, ''), '-');
end $$;
create function pg_temp.attempt(r text, stmt text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  begin
    execute stmt;
    reset role;
    return 'OK';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

-- the device decides where -------------------------------------------------------------------------
select is((select row(b.tenant_id, b.location_id)::text
           from app.pos_push_begin('f3000000-0000-7000-8000-0000000000d1', encode(sha256('d1'::bytea), 'hex')) b),
          row('f3000000-0000-7000-8000-000000000000'::uuid, 'f3000000-0000-7000-8000-0000000000a1'::uuid)::text,
          'a push begins at its device''s tenant and location');
select throws_ok($$select * from app.pos_push_begin('f3000000-0000-7000-8000-0000000000ff', encode(sha256('d1'::bytea), 'hex'))$$,
                 'P0002', null, 'an unknown device pushes nothing');
select throws_ok($$select * from app.pos_push_begin('f3000000-0000-7000-8000-0000000000d3', encode(sha256('d3'::bytea), 'hex'))$$,
                 '28000', null, 'nor does an un-paired one');
select throws_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d3', pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1'))$$,
                 'P0002', null, 'and it writes nothing');
select throws_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1', pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1', 'f3000000-0000-7000-8000-0000000000a2'))$$,
                 '42501', null, 'a device writes no document of another location');

-- a write, read back, and its audit -----------------------------------------------------------------
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1', pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1'))$$,
                'an order is written');
select is(app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a001')
            - array['opened_at', 'updated_at', 'lines', 'events'],
          pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1') - array['opened_at', 'updated_at', 'lines', 'events'],
          'and read back as the same document');
select is((select count(*) from public.pos_order_line where order_id = 'f3000000-0000-7000-8000-00000000a001'), 1::bigint, 'with its line');
-- TM-760: the weight flag of a line is written with it and read back; a line without it reads null
select is(app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a001') -> 'lines' -> 0 -> 'sold_by_weight',
          'null'::jsonb, 'a pushed line without the flag reads back with a null one');
select ok((select change_seq from public.pos_order where id = 'f3000000-0000-7000-8000-00000000a001')
            = app.sync_head('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1'),
          'it took the location''s newest sync number');
select is((select a.action || ' ' || (a.before is null) || ' ' || (a.after ->> '_pushed_by_device') from public.audit_log a
           where a.entity_id = 'f3000000-0000-7000-8000-00000000a001'),
          'pos_order.push_applied true f3000000-0000-7000-8000-0000000000d1', 'and left an audit row with the device');

select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
                    jsonb_set(pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1'), '{note}', '"sin cebolla"'))$$,
                'a merged order is written again');
select is((select a.before::text || ' ' || (a.after - '_pushed_by_device')::text from public.audit_log a
           where a.entity_id = 'f3000000-0000-7000-8000-00000000a001' and a.action = 'pos_order.push_merged'),
          '{"note": null} {"note": "sin cebolla"}', 'its audit row holds only what changed');
select is((select count(*) from public.pos_order_event where order_id = 'f3000000-0000-7000-8000-00000000a001'), 1::bigint,
          'an event is written once');

-- TM-760: a line sold by weight is written with the fact and read back with it
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
  jsonb_set(pg_temp.doc('f3000000-0000-7000-8000-00000000a077', 'A-77', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-00000000e077'),
            '{lines,0,sold_by_weight}', 'true'))$$, 'a line sold by weight is written');
select is(app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a077') -> 'lines' -> 0 -> 'sold_by_weight',
          'true'::jsonb, 'and read back as sold by weight');

-- ids that are another document's ------------------------------------------------------------------
select throws_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
                     pg_temp.doc('f3000000-0000-7000-8000-00000000a002', 'A-2', line => 'f3000000-0000-7000-8000-00000000e001'))$$,
                 '23505', null, 'a line of another order is a clash');
select is(pg_temp.refusal($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
            pg_temp.doc('f3000000-0000-7000-8000-00000000a002', 'A-2', line => 'f3000000-0000-7000-8000-00000000e001'))$$),
          '23505 pos_push_id_taken', 'named so the push answers it as a clash, not as any integrity error');
select is((select count(*) from public.pos_order where id = 'f3000000-0000-7000-8000-00000000a002'), 0::bigint, 'and nothing of it is written');
select is(pg_temp.refusal($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d2',
            pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1', 'f3000000-0000-7000-8000-0000000000a2'))$$),
          '23505 pos_push_id_elsewhere', 'an order id of another location is named apart: wrong_location');

-- what a device brings for the first time is its own -----------------------------------------------
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
                    replace(pg_temp.doc('f3000000-0000-7000-8000-00000000a005', 'A-5', line => 'f3000000-0000-7000-8000-00000000e005')::text,
                            'f3000000-0000-7000-8000-0000000000d1', 'f3000000-0000-7000-8000-0000000000d2')::jsonb)$$,
                'an order whose body names another device is written');
select is((select array_agg(distinct x.device_id) from (
             select device_id from public.pos_order where id = 'f3000000-0000-7000-8000-00000000a005'
             union all select device_id from public.pos_order_line where order_id = 'f3000000-0000-7000-8000-00000000a005'
             union all select device_id from public.pos_order_event where order_id = 'f3000000-0000-7000-8000-00000000a005') x),
          array['f3000000-0000-7000-8000-0000000000d1'::uuid], 'as the pushing device''s: the order, its line and its event');
select lives_ok($$select app.pos_push_write_shift('f3000000-0000-7000-8000-0000000000d2', pg_temp.shift_doc())$$,
                'a shift of the other location is written by its device');
select is((select device_id from public.pos_shift where id = 'f3000000-0000-7000-8000-00000000c001'),
          'f3000000-0000-7000-8000-0000000000d2'::uuid, 'as that device''s, not the body''s');
select is(pg_temp.refusal($$select app.pos_push_write_cash_movement('f3000000-0000-7000-8000-0000000000d1', pg_temp.cash_doc())$$),
          '23505 pos_push_id_elsewhere', 'a cash movement into another location''s shift is refused in the database too');
select is((select string_agg(d.kind, ',' order by d.kind) from app.pos_push_documents('f3000000-0000-7000-8000-0000000000d2',
             array['f3000000-0000-7000-8000-00000000a001'::uuid], '{}', '{}', '{}') d),
          'elsewhere', 'another location''s device reads no document of here, only that the id is taken');
select is((select string_agg(d.kind, ',') from app.pos_push_documents('f3000000-0000-7000-8000-0000000000d1',
             array['f3000000-0000-7000-8000-00000000a001'::uuid], '{}', '{}', '{}') d),
          'order', 'the device of here reads it');

-- duplicate folios -----------------------------------------------------------------------------------
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
                    pg_temp.doc('f3000000-0000-7000-8000-00000000a003', 'A-1', line => 'f3000000-0000-7000-8000-00000000e003'))$$,
                'another order with the same folio is written');
select is((select array_agg(t order by t) from app.pos_push_folio_twins('f3000000-0000-7000-8000-0000000000d1',
             array['f3000000-0000-7000-8000-00000000a003'::uuid]) t),
          array['f3000000-0000-7000-8000-00000000a001'::uuid, 'f3000000-0000-7000-8000-00000000a003'::uuid],
          'both orders of the folio get duplicate_folio');
select is((select app.pos_push_folio_twins('f3000000-0000-7000-8000-0000000000d1', array['f3000000-0000-7000-8000-00000000a003'::uuid])),
          null, 'once');
select is(app.in_flag_order(array['sync_conflict', 'totals_mismatch', 'duplicate_folio', 'totals_mismatch']),
          array['totals_mismatch', 'duplicate_folio', 'sync_conflict'], 'flags are kept in the contract''s order, once');

-- push keys ---------------------------------------------------------------------------------------------
select lives_ok($$select app.pos_push_key_keep('f3000000-0000-7000-8000-0000000000d1', repeat('a', 64), repeat('b', 64), '{"results": []}')$$,
                'a key is kept with its answer');
select is((select k.fingerprint || ' ' || k.response from app.pos_push_key_find('f3000000-0000-7000-8000-0000000000d1', repeat('a', 64)) k),
          repeat('b', 64) || ' {"results": []}', 'and found by its device');
select is((select count(*) from app.pos_push_key_find('f3000000-0000-7000-8000-0000000000d2', repeat('a', 64))), 0::bigint,
          'not by another device');
update public.pos_push_key set expires_at = now() - interval '1 second' where device_id = 'f3000000-0000-7000-8000-0000000000d1';
select is((select count(*) from app.pos_push_key_find('f3000000-0000-7000-8000-0000000000d1', repeat('a', 64))), 0::bigint,
          'an expired key is forgotten');
select lives_ok($$select app.pos_push_key_keep('f3000000-0000-7000-8000-0000000000d1', repeat('a', 64), repeat('c', 64), '{"results": []}')$$,
                'and the same key can stand for new documents');

-- who may run what ---------------------------------------------------------------------------------------
select is((select count(*) from pg_proc p
           where p.pronamespace = 'app'::regnamespace and p.proname like 'pos\_push\_%'
             and p.proname not in ('pos_push_device', 'pos_push_audit', 'pos_push_refuse_elsewhere', 'pos_push_order_ids_free',
                                   'pos_push_write_all')
             and not (p.prosecdef and p.proconfig @> array['search_path=""'])), 0::bigint,
          'every pos_push function a caller runs is a definer with an empty search_path');
-- TM-523: the one call that writes a push's documents runs the definers above as its caller, so a
-- grant revoked from one of them still fails the push; it adds no right of its own.
select is((select not p.prosecdef and p.proconfig @> array['search_path=""'] from pg_proc p
           where p.oid = 'app.pos_push_write_all(uuid, uuid, text[], text[], text[])'::regprocedure), true,
          'pos_push_write_all is an invoker with an empty search_path');
select ok(has_function_privilege('service_role', 'app.pos_push_write_all(uuid, uuid, text[], text[], text[])', 'execute'),
          'the backend runs pos_push_write_all');
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p
           where p.pronamespace = 'app'::regnamespace
             and (p.proname like 'pos\_push\_%' or p.proname like 'pos\_%\_document' or p.proname in ('pos_document_diff', 'in_flag_order'))
             and (has_function_privilege('authenticated', p.oid, 'execute') or has_function_privilege('anon', p.oid, 'execute'))),
          null, 'a session runs none of them');
select is((select string_agg(p.proname, ',' order by p.proname) from pg_proc p
           where p.pronamespace = 'app'::regnamespace
             and p.proname in ('pos_push_device', 'pos_push_audit', 'pos_push_refuse_elsewhere', 'pos_push_order_ids_free',
                               'pos_document_diff', 'in_flag_order')
             and has_function_privilege('service_role', p.oid, 'execute')),
          null, 'the backend reaches the helpers only through the definers');
select is(pg_temp.attempt('service_role', format($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1', %L::jsonb)$$,
            pg_temp.doc('f3000000-0000-7000-8000-00000000a004', 'A-4', line => 'f3000000-0000-7000-8000-00000000e004'))), 'OK',
          'the backend writes through them');
select is(pg_temp.attempt('service_role', $$insert into public.pos_order_event (tenant_id, location_id, order_id, kind, at, by, device_id)
            values ('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-00000000a004',
                    'sent', now(), gen_random_uuid(), gen_random_uuid())$$), 'OK',
          'TM-121''s grants are unchanged');

-- every refusal a document earns carries 42501 and the constraint name the push tells it apart by ---
select is(pg_temp.refusal($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
            pg_temp.doc('f3000000-0000-7000-8000-00000000a001', 'A-1', 'f3000000-0000-7000-8000-0000000000a2'))$$),
          '42501 pos_document_refused', 'a document of another location is refused by name');
select is(pg_temp.refusal($$select app.pos_push_write_pin_session('f3000000-0000-7000-8000-0000000000d1', jsonb_build_object(
            'id', 'f3000000-0000-7000-8000-00000000f001', 'device_id', 'f3000000-0000-7000-8000-0000000000d2'))$$),
          '42501 pos_document_refused', 'a PIN session of another device is refused by name');
select is(pg_temp.refusal($$update public.pos_order set folio = 'A-9999' where id = 'f3000000-0000-7000-8000-00000000a001'$$),
          '42501 pos_document_refused', 'a fixed column of an order (guard_fixed_columns) is refused by name');
select is(pg_temp.refusal($$update public.pos_order_line set name = 'Otro' where id = 'f3000000-0000-7000-8000-00000000e001'$$),
          '42501 pos_document_refused', 'a fact that cannot change (guard_fact_update) is refused by name');
update public.pos_order_line set sent_at = '2026-12-03T20:00:00Z' where id = 'f3000000-0000-7000-8000-00000000e001';
select is(pg_temp.refusal($$update public.pos_order_line set sent_at = '2026-12-03T20:05:00Z' where id = 'f3000000-0000-7000-8000-00000000e001'$$),
          '42501 pos_document_refused', 'a later send than the one kept (guard_fact_update) is refused by name');

-- TM-1246: the name of an order and its clock are written with it, then cleared, and read back
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
  jsonb_set(jsonb_set(pg_temp.doc('f3000000-0000-7000-8000-00000000a078', 'A-78', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-00000000e078'),
            '{name}', '"Barra 2"'), '{changed_at,name}', '"2026-12-03T14:05:00-06:00"'))$$, 'an order is written with a name');
select is(app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a078') ->> 'name',
          'Barra 2', 'the name is read back');
select is((app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a078')
            -> 'changed_at' ->> 'name')::timestamptz, '2026-12-03T14:05:00-06:00'::timestamptz, 'with its own clock');
select lives_ok($$select app.pos_push_write_order('f3000000-0000-7000-8000-0000000000d1',
  jsonb_set(pg_temp.doc('f3000000-0000-7000-8000-00000000a078', 'A-78', 'f3000000-0000-7000-8000-0000000000a1', 'f3000000-0000-7000-8000-00000000e078'),
            '{changed_at,name}', '"2026-12-03T14:09:00-06:00"'))$$, 'the name is cleared');
select is(app.pos_order_document('f3000000-0000-7000-8000-000000000000', 'f3000000-0000-7000-8000-00000000a078') -> 'name',
          'null'::jsonb, 'and reads null again');

select * from finish();
rollback;
