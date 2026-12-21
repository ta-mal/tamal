-- TM-1201. Layer: integrity. What a location tells its POS devices to offer
-- (20261220120000_location_pos_options.sql): quick notes (a JSON list of at most 12) and seats,
-- empty and off until set; app.insert_location carries both.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

select is((select quick_notes from public.location where id = :A1), '[]'::jsonb, 'no notes of its own to begin with');
select is((select seats_enabled from public.location where id = :A1), false, 'seats are off to begin with');

create temp table seen as select count(*) as n from public.sync_change where entity_type = 'location' and entity_id = :A1;
update public.location set quick_notes = '["Sin cebolla","Bien dorado"]' where id = :A1;
select is((select count(*) from public.sync_change where entity_type = 'location' and entity_id = :A1) - (select n from seen),
          1::bigint, 'new notes are a change the devices pull');
update public.location set seats_enabled = true where id = :A1;
select is((select count(*) from public.sync_change where entity_type = 'location' and entity_id = :A1) - (select n from seen),
          2::bigint, 'and so is turning seats on');
select is((select quick_notes ->> 1 from public.location where id = :A1), 'Bien dorado', 'notes are kept in order');

select throws_ok($$update public.location set quick_notes = '{"a": 1}' where id = 'a1a1a1a1-0000-7000-8000-000000000001'$$,
                 '23514', null, 'an object is not a list of notes');
select throws_ok($$update public.location set quick_notes = (select jsonb_agg('n' || g) from generate_series(1, 13) g)
                   where id = 'a1a1a1a1-0000-7000-8000-000000000001'$$,
                 '23514', null, 'thirteen notes are refused');

select app.insert_location(:TA,
  '{"name":"Norte","timezone":"America/Mexico_City","quick_notes":["Sin sal"],"seats_enabled":true}') as norte \gset
select is((select quick_notes from public.location where id = :'norte'), '["Sin sal"]'::jsonb,
          'insert_location carries the notes');
select is((select seats_enabled from public.location where id = :'norte'), true, 'and the seats');

select * from finish();
rollback;
