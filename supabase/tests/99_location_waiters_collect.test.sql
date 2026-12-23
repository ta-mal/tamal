-- TM-1250. Layer: integrity. "Los meseros pueden cobrar" (20261223120000_location_waiters_collect.sql):
-- off until set, a change devices pull, and app.insert_location carries it.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');

select is((select waiters_collect from public.location where id = :A1), false, 'waiters do not collect to begin with');

create temp table seen as select count(*) as n from public.sync_change where entity_type = 'location' and entity_id = :A1;
update public.location set waiters_collect = true where id = :A1;
select is((select count(*) from public.sync_change where entity_type = 'location' and entity_id = :A1) - (select n from seen),
          1::bigint, 'turning it on is a change the devices pull');
update public.location set waiters_collect = false where id = :A1;
select is((select count(*) from public.sync_change where entity_type = 'location' and entity_id = :A1) - (select n from seen),
          2::bigint, 'and so is turning it off');

select throws_ok($$update public.location set waiters_collect = null where id = 'a1a1a1a1-0000-7000-8000-000000000001'$$,
                 '23502', null, 'it is on or off, never unknown');

select app.insert_location(:TA,
  '{"name":"Norte","timezone":"America/Mexico_City","waiters_collect":true}') as norte \gset
select is((select waiters_collect from public.location where id = :'norte'), true, 'insert_location carries it');
select app.insert_location(:TA, '{"name":"Sur","timezone":"America/Mexico_City"}') as sur \gset
select is((select waiters_collect from public.location where id = :'sur'), false, 'and defaults it off');

select * from finish();
rollback;
