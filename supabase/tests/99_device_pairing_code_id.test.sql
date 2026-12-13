-- TM-653: a device carries the id of the pairing code that spent for it (`pos_device.pairing_code_id`).
-- Spending a code (device_id set from null) copies its id to the device; a repeat of the same pairing
-- changes nothing; a device paired again takes the new code's id. (Another restaurant's device is
-- out of reach: the code's foreign key names the tenant, location and device together.)
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-0000000000f3'''
\set LA '''a1a1a1a1-0000-7000-8000-0000000000f3'''
\set OWN '''11111111-1111-4111-8111-1111111111f3'''
\set DEV '''de71ce00-0000-7000-8000-0000000000f3'''
\set C1 '''c0de0001-0000-7000-8000-0000000000f3'''
\set C2 '''c0de0002-0000-7000-8000-0000000000f3'''

insert into public.tenant (id, name, settings) values (:TA, 'Taquería A', app.starter_settings());
insert into public.location (tenant_id, id, name, timezone) values (:TA, :LA, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:DEV, :TA, :LA, 'Caja 1', 'android', '1.0.0', 'A', repeat('a', 64), :OWN);
insert into public.device_pairing_code (id, tenant_id, location_id, code_hash, expires_at, created_by, device_name) values
  (:C1, :TA, :LA, repeat('1', 64), now() + interval '5 minutes', :OWN, 'Caja 1'),
  (:C2, :TA, :LA, repeat('2', 64), now() + interval '5 minutes', :OWN, 'Caja 1');

select is((select pairing_code_id from public.pos_device where id = :DEV), null, 'a device has no QR until a code is spent for it');

update public.device_pairing_code set used_at = now(), device_id = :DEV where id = :C1;
select is((select pairing_code_id from public.pos_device where id = :DEV), :C1::uuid, 'the spent code''s id is the device''s');

-- a repeat of the same pairing (the code's other columns) changes nothing
update public.device_pairing_code set retry_hash = repeat('f', 64) where id = :C1;
select is((select pairing_code_id from public.pos_device where id = :DEV), :C1::uuid, 'a repeat leaves it');

-- paired again with a new code
update public.device_pairing_code set used_at = now(), device_id = :DEV where id = :C2;
select is((select pairing_code_id from public.pos_device where id = :DEV), :C2::uuid, 'paired again, it names the new code');

select is(has_column_privilege('authenticated', 'public.pos_device', 'pairing_code_id', 'select'), true,
          'a signed-in manager can read it (rows stay under the location policy)');

select * from finish();
rollback;
