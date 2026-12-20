-- TM-1116: public.raw_file.purpose and the two functions behind `POST /v1/files` and `GET /v1/files/{id}`
-- (migrations/20261219160000_raw_file_purpose.sql). Tenants of this test's own; the whole file is rolled back.
-- The Storage bucket is local config (supabase/config.toml) and CI starts without storage: the bytes are not tested here.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001116'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001116'''
\set OWN '''11111111-1111-4111-8111-111111111116'''
\set MGR '''22222222-2222-4222-8222-222222222116'''
\set BOWN '''44444444-4444-4444-8444-444444444116'''
\set SUP '''55555555-5555-4555-8555-555555555116'''

insert into public.tenant (id, name) values (:TA, 'Taquería de los tickets'), (:TB, 'Otra');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:BOWN, 'Otro dueño'), (:SUP, 'Soporte');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', null, true), (:TB, :BOWN, 'owner', null, true), (:TA, :SUP, 'support', null, true);

-- the column and its check
select has_column('public', 'raw_file', 'purpose', 'raw_file has a purpose');
select col_is_null('public', 'raw_file', 'purpose', 'a file that came by WhatsApp has none');
select lives_ok($$insert into public.raw_file (tenant_id, storage_path, sha256, purpose) values
                  ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p1', repeat('1', 64), 'purchase_photo'),
                  ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p2', repeat('2', 64), 'purchase_cfdi'),
                  ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p3', repeat('3', 64), 'expense_receipt'),
                  ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p4', repeat('4', 64), 'waste_photo'),
                  ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p5', repeat('5', 64), null)$$,
                'the four purposes and none are accepted');
select throws_ok($$insert into public.raw_file (tenant_id, storage_path, sha256, purpose) values
                    ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p6', repeat('6', 64), 'selfie')$$,
                 '23514', null, 'any other purpose is refused');
select throws_ok($$insert into public.raw_file (tenant_id, storage_path, sha256, purpose) values
                    ('aaaaaaaa-0000-7000-8000-000000001116', 'a/p7', repeat('7', 64), ' ')$$,
                 '23514', null, 'a blank one too');

-- 'OK:<id>/<purpose>' or 'ERR <sqlstate>' for the caller `who`
create function pg_temp.store(who uuid, tenant uuid, app_role text, sess text, sha text, purpose text)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess)::text, true);
  set local role authenticated;
  begin
    select * into r from app.store_file(sha, 'image/jpeg', 200000, purpose);
    reset role;
    return 'OK:' || r.id || '/' || r.purpose;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;
create function pg_temp.read(who uuid, tenant uuid, app_role text, sess text, file uuid)
returns text language plpgsql as $$
declare
  n int;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess)::text, true);
  set local role authenticated;
  begin
    select count(*) into n from app.read_file(file);
    reset role;
    return n::text;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

select set_config('t.a', pg_temp.store(:OWN, :TA, 'owner', 'account', repeat('a', 64), 'expense_receipt'), false);
select alike(current_setting('t.a'), 'OK:%/expense_receipt', 'an owner stores a receipt');
select set_config('t.id', substring(current_setting('t.a') from 4 for 36), false);
select is(pg_temp.store(:OWN, :TA, 'owner', 'account', repeat('a', 64), 'expense_receipt'), current_setting('t.a'),
          'the same bytes again are the same row');
select is((select count(*) from public.raw_file where tenant_id = :TA and sha256 = repeat('a', 64)), 1::bigint, 'and no duplicate');
select is((select received_via || '/' || (sender_user_id = :OWN) from public.raw_file where id = current_setting('t.id')::uuid),
          'api/true', 'it says it came by the API, from this person');
select is(pg_temp.store(:MGR, :TA, 'manager', 'account', repeat('b', 64), 'expense_receipt'), 'ERR 42501',
          'a manager has no finance.write');
select is(pg_temp.store(:OWN, :TA, 'owner', 'pin', repeat('b', 64), 'expense_receipt'), 'ERR 42501',
          'a PIN session stores nothing');
select is(pg_temp.store(:OWN, :TA, 'owner', 'account', repeat('b', 64), 'selfie'), 'ERR 42501', 'a made-up purpose has no permission, so it is refused');
-- the permission comes from the purpose, not from the caller
select alike(pg_temp.store(:MGR, :TA, 'manager', 'account', repeat('d', 64), 'waste_photo'), 'OK:%/waste_photo',
            'a manager holds inventory.waste: a waste photo is stored');
select is(pg_temp.store(:SUP, :TA, 'support', 'account', repeat('e', 64), 'waste_photo'), 'ERR 42501', 'support has no inventory.waste');
select is(pg_temp.store(:SUP, :TA, 'support', 'account', repeat('e', 64), 'purchase_cfdi'), 'ERR 42501', 'nor purchasing.write');
select alike(pg_temp.store(:MGR, :TA, 'manager', 'account', repeat('f', 64), 'purchase_photo'), 'OK:%/purchase_photo', 'a manager may store a purchase photo');
select is((select count(*) from public.raw_file where sha256 in (repeat('e', 64), repeat('b', 64))), 0::bigint, 'and a refusal stores nothing');
select is((select storage_path from public.raw_file where sha256 = repeat('d', 64)), :TA::text || '/' || repeat('d', 64), 'the path is the tenant and the hash, made in SQL');
-- the same bytes for ANOTHER purpose: 409 by the API (23505), and no row changes
select is(pg_temp.store(:OWN, :TA, 'owner', 'account', repeat('a', 64), 'waste_photo'), 'ERR 23505', 'the same bytes for another purpose are refused');
select is((select purpose from public.raw_file where id = current_setting('t.id')::uuid), 'expense_receipt', 'and the first purpose stays');
select is(pg_temp.store(:OWN, :TA, 'owner', 'account', 'not-a-hash', 'expense_receipt'), 'ERR 23514', 'and a bad hash');

-- the other tenant: the same bytes are its own row
select set_config('t.b', pg_temp.store(:BOWN, :TB, 'owner', 'account', repeat('a', 64), 'expense_receipt'), false);
select isnt(substring(current_setting('t.b') from 4 for 36), current_setting('t.id'), 'another tenant with the same bytes has its own row');
select is((select count(*) from public.raw_file where sha256 = repeat('a', 64)), 2::bigint, 'two rows, one per tenant');

-- reading: own tenant yes, the other's id no, no purpose no
select is(pg_temp.read(:OWN, :TA, 'owner', 'account', current_setting('t.id')::uuid), '1', 'the tenant reads its file');
select is(pg_temp.read(:BOWN, :TB, 'owner', 'account', current_setting('t.id')::uuid), '0', 'another tenant does not find it');
select is(pg_temp.read(:OWN, :TA, 'owner', 'account', (select id from public.raw_file where storage_path = 'a/p5')), '0',
          'a file with no purpose is not the API''s');
select is(pg_temp.read(:OWN, :TA, 'owner', 'account', gen_random_uuid()), '0', 'a made-up id finds nothing');

-- a file that came with no purpose takes the one asked for
select is(pg_temp.store(:OWN, :TA, 'owner', 'account', repeat('5', 64), 'waste_photo') like 'OK:%/waste_photo', true,
          'a file with no purpose takes the purpose it is used for');
select is((select purpose || '/' || storage_path from public.raw_file where sha256 = repeat('5', 64)), 'waste_photo/' || :TA::text || '/' || repeat('5', 64),
          'and the path of the bucket');
select is((select mime || '/' || size from public.raw_file where sha256 = repeat('5', 64)), 'image/jpeg/200000', 'and the type and size of these bytes');

-- nobody but the two functions reaches the table
select ok(not has_table_privilege('authenticated', 'public.raw_file', 'select')
          and not has_function_privilege('authenticated', 'app.file_actor(text)', 'execute')
          and has_function_privilege('authenticated', 'app.store_file(text, text, bigint, text)', 'execute')
          and not has_function_privilege('service_role', 'app.store_file(text, text, bigint, text)', 'execute'),
          'a client reads no row of raw_file and runs only the two functions');

select * from finish();
rollback;
