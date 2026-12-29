-- TM-2105: US dollar payments (migrations/20261230100000_pos_dollar_payments.sql). A cash payment
-- may carry the dollars received and the rate the device used (both or neither, fixed once
-- written); the push stores them and the order's document gives them back as `usd`. Each dollar
-- rate a manager sets is a new row of pos_dollar_rate (append-only, read with reports.read, a
-- settings change for its location). A shift's close keeps the dollars counted and expected. The
-- flag dollar_rate_mismatch is one the database takes. Rolled back.
begin;
select * from no_plan();

\set T '''f2105000-0000-7000-8000-000000000000'''
\set TB '''f2105000-0000-7000-8000-0000000000bb'''
\set L1 '''f2105000-0000-7000-8000-0000000000a1'''
\set L2 '''f2105000-0000-7000-8000-0000000000a2'''
\set D1 '''f2105000-0000-7000-8000-0000000000d1'''
\set U1 '''f2105000-0000-7000-8000-00000000000e'''
\set O1 '''f2105000-0000-7000-8000-00000000a001'''
\set C1 '''f2105000-0000-7000-8000-20000000a001'''

insert into public.tenant (id, name) values (:T, 'Dólares'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Uno', 'America/Mexico_City'), (:T, :L2, 'Dos', 'America/Mexico_City'),
  (:TB, 'f2105000-0000-7000-8000-0000000000b1', 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('d2105'::bytea), 'hex'), :U1);

create function pg_temp.attempt(stmt text) returns text language plpgsql as $$
begin
  execute stmt;
  return 'OK';
exception when others then
  return 'ERR ' || sqlstate;
end $$;

-- A paid order as the merge returns it: one line, one check, a payment in dollars and one by card.
create function pg_temp.doc(usd jsonb) returns jsonb language sql as $$
  select jsonb_build_object(
    'id', 'f2105000-0000-7000-8000-00000000a001', 'location_id', 'f2105000-0000-7000-8000-0000000000a1',
    'business_date', '2026-12-30', 'folio', 'A-1', 'channel', 'takeout',
    'table_id', null, 'table_label', null, 'guests', null, 'status', 'open', 'split_mode', 'none', 'reopen_count', 0,
    'opened_at', '2026-12-30T14:00:00-06:00', 'opened_by', 'f2105000-0000-7000-8000-0000000000b1',
    'assigned_to', 'f2105000-0000-7000-8000-0000000000b1', 'device_id', 'f2105000-0000-7000-8000-0000000000d1',
    'closed_at', null, 'cancelled_at', null, 'merged_into_order_id', null, 'note', null, 'name', null, 'discount', null,
    'pickup_at', null, 'pickup_due_at', null,
    'changed_at', jsonb_build_object('table', null, 'guests', null, 'assigned_to', null, 'note', null,
                                     'name', null, 'channel', null, 'discount', null, 'split', null, 'pickup', null),
    'lines', jsonb_build_array(jsonb_build_object(
      'id', 'f2105000-0000-7000-8000-00000000e001', 'menu_item_id', 'f2105000-0000-7000-8000-000000000101',
      'name', 'Taco', 'short_name', null, 'qty', '1.000000', 'price', 44000, 'tax_rate', '0.1600',
      'modifiers', '[]'::jsonb, 'note', null, 'seat', null, 'check_id', 'f2105000-0000-7000-8000-20000000a001',
      'station_id', null, 'created_at', '2026-12-30T20:00:00+00:00', 'created_by', 'f2105000-0000-7000-8000-0000000000b1',
      'device_id', 'f2105000-0000-7000-8000-0000000000d1', 'sent_at', null, 'void', null, 'replaces_line_id', null,
      'superseded_by', null, 'discount', null, 'changed_at', jsonb_build_object('check', null, 'discount', null),
      'amounts', jsonb_build_object('gross', 44000, 'discount', 0, 'net', 44000, 'tax', 6069))),
    'checks', jsonb_build_array(jsonb_build_object(
      'id', 'f2105000-0000-7000-8000-20000000a001', 'seq', 1, 'label', null, 'equal_part', null,
      'in_split', true, 'status', 'open', 'fiscal_status', 'none',
      'totals', jsonb_build_object('gross', 44000, 'subtotal', 37931, 'discount', 0, 'tax', 6069, 'total', 44000,
                                   'tip', 0, 'paid', 44000, 'due', 0))),
    'payments', jsonb_build_array(
      jsonb_build_object(
        'id', 'f2105000-0000-7000-8000-0000000000f1', 'check_id', 'f2105000-0000-7000-8000-20000000a001',
        'shift_id', 'f2105000-0000-7000-8000-00000000c001', 'method', 'cash', 'amount', 34000, 'tip', 0,
        'tendered', 34500, 'change', 500, 'reference', null, 'usd', usd,
        'created_at', '2026-12-30T20:10:00+00:00', 'created_by', 'f2105000-0000-7000-8000-0000000000b1',
        'device_id', 'f2105000-0000-7000-8000-0000000000d1', 'reversal', null),
      jsonb_build_object(
        'id', 'f2105000-0000-7000-8000-0000000000f2', 'check_id', 'f2105000-0000-7000-8000-20000000a001',
        'shift_id', 'f2105000-0000-7000-8000-00000000c001', 'method', 'card', 'amount', 10000, 'tip', 0,
        'tendered', null, 'change', null, 'reference', null,
        'created_at', '2026-12-30T20:11:00+00:00', 'created_by', 'f2105000-0000-7000-8000-0000000000b1',
        'device_id', 'f2105000-0000-7000-8000-0000000000d1', 'reversal', null)),
    'events', jsonb_build_array(jsonb_build_object(
      'id', 'f2105000-0000-7000-8000-10000000a001', 'kind', 'opened', 'at', '2026-12-30T20:00:00+00:00',
      'by', 'f2105000-0000-7000-8000-0000000000b1', 'authorized_by', null, 'authorization_proof', null,
      'device_id', 'f2105000-0000-7000-8000-0000000000d1', 'reason_code', null, 'note', null, 'data', '{}'::jsonb)),
    'totals', jsonb_build_object('gross', 44000, 'subtotal', 37931, 'discount', 0, 'tax', 6069, 'total', 44000,
                                 'tip', 0, 'paid', 44000, 'due', 0),
    'updated_at', '2026-12-30T20:11:00+00:00', 'flags', '["dollar_rate_mismatch"]'::jsonb) $$;

-- pos_payment.usd_amount and usd_rate ---------------------------------------------------------------
select has_column('public', 'pos_payment', 'usd_amount', 'a payment keeps the US cents received');
select col_type_is('public', 'pos_payment', 'usd_amount', 'bigint', 'as an integer');
select is(col_description('public.pos_payment'::regclass,
                          (select attnum from pg_attribute where attrelid = 'public.pos_payment'::regclass and attname = 'usd_amount')),
          'unit=us_cents', 'tagged as US cents, never centavos');
select has_column('public', 'pos_payment', 'usd_rate', 'and the rate the device used');
select col_type_is('public', 'pos_payment', 'usd_rate', 'numeric(8,4)', 'as a decimal of up to 4 places, below 10000');
select is(col_description('public.pos_payment'::regclass,
                          (select attnum from pg_attribute where attrelid = 'public.pos_payment'::regclass and attname = 'usd_rate')),
          'unit=pesos_per_usd', 'tagged as pesos per US dollar');

select lives_ok($$select app.pos_push_write_order('f2105000-0000-7000-8000-0000000000d1',
                    pg_temp.doc('{"amount": 2000, "rate": "17.25"}'))$$,
                'a push with a dollar payment and its flag is written');
select is((select usd_amount || ' ' || usd_rate from public.pos_payment where id = 'f2105000-0000-7000-8000-0000000000f1'),
          '2000 17.2500', 'the dollars and the rate are stored with the payment');
select is((select num_nonnulls(usd_amount, usd_rate) from public.pos_payment where id = 'f2105000-0000-7000-8000-0000000000f2'),
          0, 'a card payment has neither');
select is(app.pos_order_document(:T, :O1) -> 'payments' -> 0 -> 'usd', '{"amount": 2000, "rate": "17.25"}'::jsonb,
          'the document gives them back as usd, the rate as a decimal string');
select is(app.pos_order_document(:T, :O1) -> 'payments' -> 1 -> 'usd', 'null'::jsonb,
          'and usd null for a payment that is not in dollars');
select is(app.pos_order_document(:T, :O1) -> 'flags', '["dollar_rate_mismatch"]'::jsonb,
          'the order keeps the flag dollar_rate_mismatch');

select lives_ok($$select app.pos_push_write_order('f2105000-0000-7000-8000-0000000000d1',
                    pg_temp.doc('{"amount": 3000, "rate": "18"}'))$$,
                'the order pushed again with other dollars is written');
select is((select usd_amount || ' ' || usd_rate from public.pos_payment where id = 'f2105000-0000-7000-8000-0000000000f1'),
          '2000 17.2500', 'and the payment keeps the dollars it came with');
select is(pg_temp.attempt($$update public.pos_payment set usd_amount = 1 where id = 'f2105000-0000-7000-8000-0000000000f1'$$),
          'ERR 42501', 'the dollars cannot change once written');
select is(pg_temp.attempt($$update public.pos_payment set usd_rate = 1 where id = 'f2105000-0000-7000-8000-0000000000f1'$$),
          'ERR 42501', 'nor the rate');

create function pg_temp.pay(method text, tendered text, change text, usd_amount text, usd_rate text) returns text
language sql as $$
  select pg_temp.attempt(format(
    'insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                                     tendered, change, usd_amount, usd_rate, created_at_device, created_by, device_id)
     values (%L, %L, %L, %L, gen_random_uuid(), %L, 1000, 0, %s, %s, %s, %s, now(), gen_random_uuid(), %L)',
    'f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
    'f2105000-0000-7000-8000-00000000a001', 'f2105000-0000-7000-8000-20000000a001', method,
    tendered, change, usd_amount, usd_rate, 'f2105000-0000-7000-8000-0000000000d1'))
$$;
select is(pg_temp.pay('cash', '1725', '725', '100', '17.25'), 'OK', 'cash with dollars, a tendered and its change');
select is(pg_temp.pay('cash', '1725', '725', '100', 'null'), 'ERR 23514', 'dollars without a rate are refused');
select is(pg_temp.pay('cash', '1725', '725', 'null', '17.25'), 'ERR 23514', 'a rate without dollars too');
select is(pg_temp.pay('card', 'null', 'null', '100', '17.25'), 'ERR 23514', 'dollars only with cash');
select is(pg_temp.pay('cash', 'null', 'null', '100', '17.25'), 'ERR 23514', 'and only with a tendered');
select is(pg_temp.pay('cash', '1725', '725', '0', '17.25'), 'ERR 23514', 'the dollars are above 0');
select is(pg_temp.pay('cash', '1725', '725', '100', '0'), 'ERR 23514', 'the rate is above 0');
select is(pg_temp.pay('cash', '1725', '725', '100', '10000'), 'ERR 22003', 'and below 10000');

-- the flag ------------------------------------------------------------------------------------------
select ok('dollar_rate_mismatch' = any (app.sync_flags()), 'dollar_rate_mismatch is a flag the database accepts');
select is((app.sync_flags())[array_length(app.sync_flags(), 1)], 'dollar_rate_mismatch', 'added last');
select ok(array['totals_mismatch', 'sold_out_sent'] <@ app.sync_flags(), 'and the flags before it stay');
select is(app.is_sync_flags(array['dollar_rate_mismatch']), true, 'the check takes it');

-- pos_dollar_rate -----------------------------------------------------------------------------------
select has_table('public', 'pos_dollar_rate', 'each dollar rate set is kept');
select col_type_is('public', 'pos_dollar_rate', 'rate', 'numeric(8,4)', 'the rate as pesos per US dollar');
select col_is_null('public', 'pos_dollar_rate', 'rate', 'null: dollars turned off for the rest of the day');
select col_not_null('public', 'pos_dollar_rate', 'business_date', 'kept per business day');
select col_not_null('public', 'pos_dollar_rate', 'set_at', 'with when it was set');
select col_not_null('public', 'pos_dollar_rate', 'set_by', 'and by whom');
select is(col_description('public.pos_dollar_rate'::regclass,
                          (select attnum from pg_attribute where attrelid = 'public.pos_dollar_rate'::regclass and attname = 'rate')),
          'unit=pesos_per_usd', 'tagged as pesos per US dollar');
select is(obj_description('public.pos_dollar_rate'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=reports.read', 'class L, read with reports.read');

select lives_ok($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                  values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                          '2026-12-30', 17.25, 'f2105000-0000-7000-8000-00000000000e')$$, 'a rate is set');
select lives_ok($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                  values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                          '2026-12-30', null, 'f2105000-0000-7000-8000-00000000000e')$$, 'and turned off the same day');
select lives_ok($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                  values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a2',
                          '2026-12-30', 17.5, 'f2105000-0000-7000-8000-00000000000e')$$, 'another branch has its own');
select is((select count(*) from public.pos_dollar_rate where location_id = :L1 and set_at = now()), 2::bigint,
          'set_at is the server''s clock');
select is(pg_temp.attempt($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                            values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                                    '2026-12-30', 0, 'f2105000-0000-7000-8000-00000000000e')$$),
          'ERR 23514', 'a rate is above 0');
select is(pg_temp.attempt($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                            values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000b1',
                                    '2026-12-30', 17, 'f2105000-0000-7000-8000-00000000000e')$$),
          'ERR 23503', 'a location of another tenant is refused');
select is(pg_temp.attempt($$update public.pos_dollar_rate set rate = 1 where location_id = 'f2105000-0000-7000-8000-0000000000a1'$$),
          'ERR 42501', 'a rate set is never edited');
select is(pg_temp.attempt($$delete from public.pos_dollar_rate where location_id = 'f2105000-0000-7000-8000-0000000000a1'$$),
          'ERR 42501', 'nor deleted');

select ok(has_table_privilege('service_role', 'public.pos_dollar_rate', 'select')
          and has_table_privilege('service_role', 'public.pos_dollar_rate', 'insert')
          and not has_table_privilege('service_role', 'public.pos_dollar_rate', 'update')
          and not has_table_privilege('service_role', 'public.pos_dollar_rate', 'delete'),
          'the backend reads and appends, nothing else');

set constraints all immediate;
select ok(exists (select 1 from public.sync_change c where c.tenant_id = :T and c.location_id = :L1 and c.entity_type = 'settings'),
          'a rate set is a settings change for its location');
select ok(exists (select 1 from public.sync_change c where c.tenant_id = :T and c.location_id = :L2 and c.entity_type = 'settings'),
          'for each location');

-- who reads it
create temp table who (k text primary key, tenant uuid, uid uuid, role text, locs uuid[], alls boolean);
grant select on who to authenticated;
insert into who values ('owner', :T, gen_random_uuid(), 'owner', null, true),
                       ('l1', :T, gen_random_uuid(), 'admin', array[:L1]::uuid[], false),
                       ('other', :TB, gen_random_uuid(), 'owner', null, true);
insert into public.app_user (id, name) select uid, k from who;
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
select tenant, uid, role::app.member_role, locs, alls from who;
create function pg_temp.be(p_k text) returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('tenant_id', w.tenant, 'app_user_id', w.uid, 'app_role', w.role,
                                                            'session', 'account', 'location_ids', w.locs)::text, true)
  from who w where w.k = p_k
$$;
grant execute on function pg_temp.be(text) to authenticated;
grant execute on function pg_temp.attempt(text) to authenticated;
set local role authenticated;
select pg_temp.be('owner');
select is((select count(*) from public.pos_dollar_rate), 3::bigint, 'the owner reads every branch''s rates');
select is(pg_temp.attempt($$insert into public.pos_dollar_rate (tenant_id, location_id, business_date, rate, set_by)
                            values ('f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                                    '2026-12-30', 17, 'f2105000-0000-7000-8000-00000000000e')$$),
          'ERR 42501', 'a session never writes the table itself');
select pg_temp.be('l1');
select is((select count(*) from public.pos_dollar_rate), 2::bigint, 'a member of one branch reads its own only');
select pg_temp.be('other');
select is((select count(*) from public.pos_dollar_rate), 0::bigint, 'another tenant reads none');
reset role;

-- the shift's close ---------------------------------------------------------------------------------
create function pg_temp.closed(id text, counted_usd int, expected_usd int, at_ text default '2026-12-30T22:00:00-06:00')
returns jsonb language sql as $$
  select jsonb_build_object(
    'id', id, 'location_id', 'f2105000-0000-7000-8000-0000000000a1',
    'device_id', 'f2105000-0000-7000-8000-0000000000d1', 'business_date', '2026-12-30',
    'opened_at', '2026-12-30T14:00:00-06:00', 'opened_by', 'f2105000-0000-7000-8000-0000000000b1',
    'opening_float', 150000, 'status', 'closed', 'updated_at', '2026-12-30T22:00:00-06:00',
    'flags', '[]'::jsonb,
    'close', jsonb_strip_nulls(jsonb_build_object(
      'at', at_, 'by', 'f2105000-0000-7000-8000-0000000000b1',
      'counted', jsonb_build_array(jsonb_build_object('denomination', 100000, 'count', 1)),
      'counted_cash', 100000, 'expected_cash', 100000, 'difference', 0,
      'counted_usd', counted_usd, 'expected_usd', expected_usd))) $$;

select has_column('public', 'pos_shift', 'close_counted_usd', 'a close keeps the US cents counted');
select has_column('public', 'pos_shift', 'close_expected_usd', 'and those the device expected');
select is(col_description('public.pos_shift'::regclass,
                          (select attnum from pg_attribute where attrelid = 'public.pos_shift'::regclass and attname = 'close_counted_usd')),
          'unit=us_cents', 'in US cents');
select lives_ok($$select app.pos_push_write_shift('f2105000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f2105000-0000-7000-8000-00000000c001', 2500, 2000))$$,
                'a close that counted dollars is written');
select is((select close_counted_usd || ' ' || close_expected_usd from public.pos_shift where id = 'f2105000-0000-7000-8000-00000000c001'),
          '2500 2000', 'and stored with the close');
select is(app.pos_shift_document(:T, 'f2105000-0000-7000-8000-00000000c001') -> 'close' -> 'counted_usd', '2500'::jsonb,
          'the document gives back the dollars counted');
select is(app.pos_shift_document(:T, 'f2105000-0000-7000-8000-00000000c001') -> 'close' -> 'expected_usd', '2000'::jsonb,
          'and those expected');
select is(pg_temp.attempt($$update public.pos_shift set closed_at = '2026-12-30T23:00:00-06:00', close_counted_usd = 0
                            where id = 'f2105000-0000-7000-8000-00000000c001'$$),
          'ERR 42501', 'a later close changes nothing');
select lives_ok($$select app.pos_push_write_shift('f2105000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f2105000-0000-7000-8000-00000000c001', 2000, 2000, '2026-12-30T21:00:00-06:00'))$$,
                'an earlier close is written');
select is((select close_counted_usd from public.pos_shift where id = 'f2105000-0000-7000-8000-00000000c001'),
          2000::bigint, 'and its dollars replace the kept ones');
select lives_ok($$select app.pos_push_write_shift('f2105000-0000-7000-8000-0000000000d1',
                  pg_temp.closed('f2105000-0000-7000-8000-00000000c002', null, null))$$,
                'a close from before TM-2105 is written');
select is(app.pos_shift_document(:T, 'f2105000-0000-7000-8000-00000000c002') -> 'close' -> 'counted_usd', 'null'::jsonb,
          'and reads as no dollars counted');
select is(app.pos_shift_document(:T, 'f2105000-0000-7000-8000-00000000c002') -> 'close' -> 'expected_usd', '0'::jsonb,
          'and none expected');
select is(pg_temp.attempt($$update public.pos_shift set close_counted_usd = -1 where id = 'f2105000-0000-7000-8000-00000000c002'$$),
          'ERR 23514', 'dollars counted are never below 0');
select throws_ok($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by,
                     opening_float, client_updated_at, change_seq, close_counted_usd)
                   values (gen_random_uuid(), 'f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                     gen_random_uuid(), '2026-12-30', now(), gen_random_uuid(), 0, now(), 1, 0)$$,
                 '23514', null, 'an open shift has counted no dollars');
select throws_ok($$insert into public.pos_shift (id, tenant_id, location_id, device_id, business_date, opened_at, opened_by,
                     opening_float, client_updated_at, change_seq, close_expected_usd)
                   values (gen_random_uuid(), 'f2105000-0000-7000-8000-000000000000', 'f2105000-0000-7000-8000-0000000000a1',
                     gen_random_uuid(), '2026-12-30', now(), gen_random_uuid(), 0, now(), 1, 0)$$,
                 '23514', null, 'nor expected any');

select * from finish();
rollback;
