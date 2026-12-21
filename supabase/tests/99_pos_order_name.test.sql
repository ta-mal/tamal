-- TM-1246. Layer: integrity. The optional name of a table-less order
-- (20261220110000_pos_order_name.sql): up to 40 characters, never blank, read back by
-- app.pos_order_document with its own clock `changed_at.name`; an order without one reads null.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set O1 '''0e0e0e0e-0000-7000-8000-000000000001'''
\set O2 '''0e0e0e0e-0000-7000-8000-000000000002'''
\set U1 '''11111111-1111-4111-8111-111111111111'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq, name, name_changed_at)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'takeout', now(), :U1, :U1, :U1, now(), 0, 'Barra 2',
        '2027-01-01 12:00:00+00'),
       (:O2, :TA, :A1, '2027-01-01', 'A-2', 'takeout', now(), :U1, :U1, :U1, now(), 0, null, null);

select is(app.pos_order_document(:TA, :O1) ->> 'name', 'Barra 2', 'the document carries the name');
select is(app.pos_order_document(:TA, :O1) -> 'changed_at' ->> 'name', '2027-01-01T12:00:00+00:00',
          'and the name has its own clock');
select is(app.pos_order_document(:TA, :O2) -> 'name', 'null'::jsonb, 'an order without a name reads null');
select is(app.pos_order_document(:TA, :O2) -> 'changed_at' -> 'name', 'null'::jsonb, 'with no clock');

select throws_ok($$update public.pos_order set name = repeat('x', 41) where id = '0e0e0e0e-0000-7000-8000-000000000002'$$,
                 '23514', null, 'a name of 41 characters is refused');
select throws_ok($$update public.pos_order set name = '   ' where id = '0e0e0e0e-0000-7000-8000-000000000002'$$,
                 '23514', null, 'a blank name is refused');

select * from finish();
rollback;
