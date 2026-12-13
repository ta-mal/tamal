-- TM-624: a new pairing QR ends the earlier unused one of the same account, location and device
-- name ("Nuevo QR"). The earlier one answers 'expired' (never counted as a wrong code); a code a
-- device used, one of another name, location or account, and one already expired stay as they were.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-0000000000e9'''
\set A1 '''a1a1a1a1-0000-7000-8000-0000000000e9'''
\set A2 '''a2a2a2a2-0000-7000-8000-0000000000e9'''
\set OWN '''11111111-1111-4111-8111-1111111111e9'''
\set ADM '''22222222-2222-4222-8222-2222222222e9'''
\set D1 '''de71ce00-0000-7000-8000-0000000000e1'''

insert into public.tenant (id, name, settings) values (:TA, 'Taquería QR', app.starter_settings());
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:ADM, 'Admin');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :ADM, 'admin', null, true);

create function pg_temp.h(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;

create function pg_temp.make(who uuid, app_role text, loc uuid, code text, device_name text default 'Caja 2')
returns text language plpgsql as $$
declare
  r record;
  hashed constant text := pg_temp.h(code);
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-0000000000e9','app_user_id', who,
    'app_role', app_role, 'session', 'account', 'location_ids', 'null'::jsonb)::text, true);
  set local role authenticated;
  select * into r from app.create_pairing_code(loc, hashed, device_name);
  reset role;
  return case when r.code_id is null then 'COLLISION' else 'OK' end;
end $$;

create function pg_temp.look(code text) returns text language plpgsql as $$
declare
  r record;
  code_hash constant text := pg_temp.h(code);
  address constant text := pg_temp.h('here');
begin
  set local role service_role;
  select * into r from app.pairing_code_lookup(code_hash, address);
  reset role;
  return r.outcome;
end $$;

select is(pg_temp.make(:OWN, 'owner', :A1, 'first'), 'OK', 'the first QR');
select is(pg_temp.make(:OWN, 'owner', :A1, 'other-name', 'Barra'), 'OK', 'one for another device name');
select is(pg_temp.make(:OWN, 'owner', :A2, 'other-place'), 'OK', 'one for another location');
select is(pg_temp.make(:ADM, 'admin', :A1, 'other-account'), 'OK', 'one by another account');
select is(pg_temp.make(:OWN, 'owner', :A1, 'spent'), 'OK', 'one that a device will use');
-- the earlier ones above are the same account, place and name: 'spent' ended 'first'
select is(pg_temp.look('first'), 'expired', 'a newer QR for the same place and name ended the first');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :TA, :A1, 'Caja 2', 'android', '1.2.0', 'C', pg_temp.h('tok'), :OWN);
update public.device_pairing_code set used_at = now(), device_id = :D1 where code_hash = pg_temp.h('spent');
update public.device_pairing_code set expires_at = now() - interval '1 hour' where code_hash = pg_temp.h('first');

select is(pg_temp.make(:OWN, 'owner', :A1, 'second'), 'OK', 'a new QR for the same place and name');
select is(pg_temp.look('spent'), 'used', 'a QR a device used stays used, not expired');
select is((select used_at is not null from public.device_pairing_code where code_hash = pg_temp.h('spent')), true,
          'and stays used');
select is(pg_temp.look('first'), 'expired', 'an expired one stays expired');
select is((select expires_at < now() - interval '30 minutes' from public.device_pairing_code
           where code_hash = pg_temp.h('first')), true, 'with its own time, not moved to now');
select is(pg_temp.look('other-name'), 'ok', 'another device name keeps its QR');
select is(pg_temp.look('other-place'), 'ok', 'another location keeps its QR');
select is(pg_temp.look('other-account'), 'ok', 'another account keeps its QR');
select is(pg_temp.look('second'), 'ok', 'the new QR works');

select is(pg_temp.make(:OWN, 'owner', :A1, 'third'), 'OK', 'and again');
select is(pg_temp.look('second'), 'expired', 'the one before it stops working');
select is(pg_temp.look('third'), 'ok', 'the newest works');
select is((select count(*) from public.device_pairing_failure where address = pg_temp.h('here')), 0::bigint,
          'an ended QR is never a wrong code');
select is(pg_temp.make(:OWN, 'owner', :A1, 'third'), 'COLLISION', 'a token already stored answers a collision');
select is(pg_temp.look('third'), 'ok', 'and a collision ends nothing');

select * from finish();
rollback;
