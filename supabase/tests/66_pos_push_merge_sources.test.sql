-- #481. Layer: push read. app.pos_push_merge_sources
-- (supabase/migrations/20261211210000_pos_push_merge_sources.sql) gives a push the stored orders of
-- its device's location merged into the orders it names, with no end: never another location's
-- or tenant's, never to a revoked device, and only to the backend.
begin;
select * from no_plan();

\set TA '''f6000000-0000-7000-8000-000000000000'''
\set TB '''f7000000-0000-7000-8000-000000000000'''
\set A1 '''f6000000-0000-7000-8000-0000000000a1'''
\set A2 '''f6000000-0000-7000-8000-0000000000a2'''
\set B1 '''f7000000-0000-7000-8000-0000000000a1'''
\set D1 '''f6000000-0000-7000-8000-0000000000d1'''
\set D3 '''f6000000-0000-7000-8000-0000000000d3'''
\set T '''f6000000-0000-7000-8000-00000000b000'''
\set S1 '''f6000000-0000-7000-8000-00000000b001'''
\set S2 '''f6000000-0000-7000-8000-00000000b002'''
\set S3 '''f6000000-0000-7000-8000-00000000b003'''
\set S4 '''f6000000-0000-7000-8000-00000000b004'''
\set S5 '''f7000000-0000-7000-8000-00000000b005'''
\set S6 '''f6000000-0000-7000-8000-00000000b006'''

insert into public.tenant (id, name) values (:TA, 'Mesas'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Uno', 'America/Mexico_City'), (:TA, :A2, 'Dos', 'America/Mexico_City'),
  (:TB, :B1, 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f6000000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  (:D1, :TA, :A1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('m1'::bytea), 'hex'), 'f6000000-0000-7000-8000-00000000000e'),
  (:D3, :TA, :A1, 'Caja vieja', 'ios', '1.0.0', 'C', encode(sha256('m3'::bytea), 'hex'), 'f6000000-0000-7000-8000-00000000000e');
update public.pos_device set revoked_at = now() where id = :D3;

-- T is table 2's order; S1..S6 point at it: S1 open (a source), S2 closed, S3 cancelled,
-- S4 at the other location, S5 another tenant's, S6 open but merged into another order.
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, merged_into_order_id, status, closed_at,
                              cancelled_at)
values
  (:T, :TA, :A1, '2026-12-01', 'A-1', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   null, 'open', null, null),
  (:S1, :TA, :A1, '2026-12-01', 'A-2', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :T, 'open', null, null),
  (:S2, :TA, :A1, '2026-12-01', 'A-3', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :T, 'closed', now(), null),
  (:S3, :TA, :A1, '2026-12-01', 'A-4', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :T, 'cancelled', null, now()),
  (:S4, :TA, :A2, '2026-12-01', 'A-5', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :T, 'open', null, null),
  (:S5, :TB, :B1, '2026-12-01', 'A-6', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :T, 'open', null, null),
  (:S6, :TA, :A1, '2026-12-01', 'A-7', 'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(),
   :S1, 'open', null, null);

select is((select array_agg(s.id) from app.pos_push_merge_sources(:D1, array[:T::uuid]) s),
          array[:S1::uuid],
          'only the open order of this location and tenant merged into the one named');
select is((select s.document::jsonb ->> 'merged_into_order_id' from app.pos_push_merge_sources(:D1, array[:T::uuid]) s),
          :T, 'as its whole document');
select is((select count(*) from app.pos_push_merge_sources(:D1, array[gen_random_uuid()])), 0::bigint,
          'nothing for an order nobody merged into');
select throws_ok(format('select * from app.pos_push_merge_sources(%L, array[%L::uuid])', :D3, :T),
                 null, null, 'a revoked device reads nothing');

select is(has_function_privilege('anon', 'app.pos_push_merge_sources(uuid, uuid[])', 'execute'), false,
          'anon cannot call it');
select is(has_function_privilege('authenticated', 'app.pos_push_merge_sources(uuid, uuid[])', 'execute'), false,
          'a signed-in user cannot call it');
select is(has_function_privilege('service_role', 'app.pos_push_merge_sources(uuid, uuid[])', 'execute'), true,
          'the backend can');

-- 201 open orders merged into T: the read stops at 200, the lowest ids
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, merged_into_order_id)
select ('f6000000-0000-7000-8000-' || lpad(to_hex(4096 + n), 12, '0'))::uuid, :TA, :A1, '2026-12-01', 'M-' || n,
       'dine_in', now(), gen_random_uuid(), gen_random_uuid(), :D1, now(), :T
from generate_series(1, 201) n;
select is((select count(*) from app.pos_push_merge_sources(:D1, array[:T::uuid])), 200::bigint,
          'at most 200 orders are read');

select * from finish();
rollback;
