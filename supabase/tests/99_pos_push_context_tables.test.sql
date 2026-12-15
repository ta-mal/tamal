-- TM-850: the push context names the tables of the device's location (archived ones too), never
-- another location's or another tenant's, so an order moved to a foreign table can be held.
begin;
select plan(4);

insert into public.tenant (id, name) values
  ('f8500000-0000-7000-8000-000000000000', 'Mesas'), ('f8600000-0000-7000-8000-000000000000', 'Otro');
insert into public.location (tenant_id, id, name, timezone) values
  ('f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a1', 'Uno', 'America/Mexico_City'),
  ('f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a2', 'Dos', 'America/Mexico_City'),
  ('f8600000-0000-7000-8000-000000000000', 'f8600000-0000-7000-8000-0000000000a1', 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values ('f8500000-0000-7000-8000-00000000000e', 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by) values
  ('f8500000-0000-7000-8000-0000000000d1', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a1',
   'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('t850'::bytea), 'hex'), 'f8500000-0000-7000-8000-00000000000e');
insert into public.dining_area (id, tenant_id, location_id, name) values
  ('f8500000-0000-7000-8000-0000000000c1', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a1', 'Salon'),
  ('f8500000-0000-7000-8000-0000000000c2', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a2', 'Patio'),
  ('f8600000-0000-7000-8000-0000000000c1', 'f8600000-0000-7000-8000-000000000000', 'f8600000-0000-7000-8000-0000000000a1', 'Ajeno');
insert into public.dining_table (id, tenant_id, location_id, area_id, label, is_active) values
  ('f8500000-0000-7000-8000-0000000000b1', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a1',
   'f8500000-0000-7000-8000-0000000000c1', '1', true),
  ('f8500000-0000-7000-8000-0000000000b2', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a1',
   'f8500000-0000-7000-8000-0000000000c1', '2', false),
  ('f8500000-0000-7000-8000-0000000000b3', 'f8500000-0000-7000-8000-000000000000', 'f8500000-0000-7000-8000-0000000000a2',
   'f8500000-0000-7000-8000-0000000000c2', 'P1', true),
  ('f8600000-0000-7000-8000-0000000000b1', 'f8600000-0000-7000-8000-000000000000', 'f8600000-0000-7000-8000-0000000000a1',
   'f8600000-0000-7000-8000-0000000000c1', 'X', true);

select results_eq(
  $$select id from app.pos_push_context('f8500000-0000-7000-8000-0000000000d1', '{}'::uuid[], null, null)
    where kind = 'table' order by id$$,
  $$values ('f8500000-0000-7000-8000-0000000000b1'::uuid), ('f8500000-0000-7000-8000-0000000000b2'::uuid)$$,
  'the tables of the location, the archived one too'
);
select is(
  (select count(*)::int from app.pos_push_context('f8500000-0000-7000-8000-0000000000d1', '{}'::uuid[], null, null)
    where kind = 'table' and id in ('f8500000-0000-7000-8000-0000000000b3', 'f8600000-0000-7000-8000-0000000000b1')),
  0, 'not another location''s table, nor another tenant''s'
);
select ok(
  has_function_privilege('service_role', 'app.pos_push_context(uuid, uuid[], timestamptz, timestamptz)', 'execute')
  and not has_function_privilege('authenticated', 'app.pos_push_context(uuid, uuid[], timestamptz, timestamptz)', 'execute')
  and not has_function_privilege('anon', 'app.pos_push_context(uuid, uuid[], timestamptz, timestamptz)', 'execute'),
  'only the backend asks'
);
select is(
  (select count(*)::int from app.pos_push_context('f8500000-0000-7000-8000-0000000000d1', '{}'::uuid[], null, null)
    where kind not in ('table', 'menu_item', 'staff', 'pin', 'pin_session')),
  0, 'no other kind appears'
);

select * from finish();
rollback;
