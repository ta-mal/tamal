-- TM-1830 (migration 20261228150000): the push context answers each table another open bill took
-- in (rows of kind 'joined_table': the table, `<holding bill> <instant of the join>`), so an order a
-- tablet that had not heard of the join opened on it is flagged sync_conflict. Followed through a
-- chain of joins; never a table of a bill that closed, of a fold of one table, of a loop that never
-- ends, or of another location.
begin;
select plan(7);
set constraints all immediate;

\set T '''f1830000-0000-7000-8000-000000000000'''
\set L1 '''f1830000-0000-7000-8000-0000000000a1'''
\set L2 '''f1830000-0000-7000-8000-0000000000a2'''
\set D1 '''f1830000-0000-7000-8000-0000000000d1'''
\set U '''f1830000-0000-7000-8000-00000000000e'''
\set X '''f1830000-0000-7000-8000-0000000000ff'''

insert into public.tenant (id, name) values (:T, 'Mesas unidas');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('t1830'::bytea), 'hex'), :U);

-- Tables 5 to 9 are ...b5 to ...b9. Bills: open host h5 on 5; s6 (table 6) joined into h5 at 14:10;
-- s7 (table 7) joined into s6 at 14:05 (a chain); fold f5 (table 5) joined into h5 (same table);
-- a closed host h9 on 9 with s8 (table 8) joined into it; a loop l1 and l2 (tables 3 and 4) that
-- never reaches an open bill; at Norte an open host n5 on 5 with n6 (table 6) joined into it.
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, table_id, status,
  opened_at, opened_by, assigned_to, device_id, client_updated_at, cancelled_at, closed_at, merged_into_order_id)
values
  ('f1830000-0000-7000-8000-00000000c005', :T, :L1, '2026-12-03', 'A-0005', 'dine_in', 'f1830000-0000-7000-8000-0000000000b5', 'open',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), null, null, null),
  ('f1830000-0000-7000-8000-00000000c006', :T, :L1, '2026-12-03', 'A-0006', 'dine_in', 'f1830000-0000-7000-8000-0000000000b6', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:10:00-06', null, 'f1830000-0000-7000-8000-00000000c005'),
  ('f1830000-0000-7000-8000-00000000c007', :T, :L1, '2026-12-03', 'A-0007', 'dine_in', 'f1830000-0000-7000-8000-0000000000b7', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:05:00-06', null, 'f1830000-0000-7000-8000-00000000c006'),
  ('f1830000-0000-7000-8000-00000000c015', :T, :L1, '2026-12-03', 'A-0015', 'dine_in', 'f1830000-0000-7000-8000-0000000000b5', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:03:00-06', null, 'f1830000-0000-7000-8000-00000000c005'),
  ('f1830000-0000-7000-8000-00000000c009', :T, :L1, '2026-12-03', 'A-0009', 'dine_in', 'f1830000-0000-7000-8000-0000000000b9', 'closed',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), null, '2026-12-03 15:00:00-06', null),
  ('f1830000-0000-7000-8000-00000000c008', :T, :L1, '2026-12-03', 'A-0008', 'dine_in', 'f1830000-0000-7000-8000-0000000000b8', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:20:00-06', null, 'f1830000-0000-7000-8000-00000000c009'),
  ('f1830000-0000-7000-8000-00000000c0a1', :T, :L1, '2026-12-03', 'A-00A1', 'dine_in', 'f1830000-0000-7000-8000-0000000000b3', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:21:00-06', null, 'f1830000-0000-7000-8000-00000000c0a2'),
  ('f1830000-0000-7000-8000-00000000c0a2', :T, :L1, '2026-12-03', 'A-00A2', 'dine_in', 'f1830000-0000-7000-8000-0000000000b4', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:22:00-06', null, 'f1830000-0000-7000-8000-00000000c0a1'),
  ('f1830000-0000-7000-8000-00000000d005', :T, :L2, '2026-12-03', 'B-0005', 'dine_in', 'f1830000-0000-7000-8000-0000000000c5', 'open',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), null, null, null),
  ('f1830000-0000-7000-8000-00000000d006', :T, :L2, '2026-12-03', 'B-0006', 'dine_in', 'f1830000-0000-7000-8000-0000000000c6', 'cancelled',
     '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:30:00-06', null, 'f1830000-0000-7000-8000-00000000d005');

select results_eq(
  format($$select id, split_part(value, ' ', 1)::uuid from app.pos_push_context(%L, '{}'::uuid[], null, null)
           where kind = 'joined_table' order by id$$, :D1),
  $$values ('f1830000-0000-7000-8000-0000000000b6'::uuid, 'f1830000-0000-7000-8000-00000000c005'::uuid),
           ('f1830000-0000-7000-8000-0000000000b7'::uuid, 'f1830000-0000-7000-8000-00000000c005'::uuid)$$,
  'tables 6 and 7 are held by the open bill on 5, table 7 through the chain'
);
select is(
  (select count(*)::int from app.pos_push_context(:D1, '{}'::uuid[], null, null) where kind = 'joined_table'),
  2, 'nothing else: not a fold of one table, not a closed bill, not a loop, not another location'
);
set local time zone 'America/Mexico_City';
select is(
  (select split_part(value, ' ', 2) from app.pos_push_context(:D1, '{}'::uuid[], null, null)
    where kind = 'joined_table' and id = 'f1830000-0000-7000-8000-0000000000b6'),
  '2026-12-03T14:10:00-06:00', 'the instant is the joined bill''s cancelled_at, ISO 8601 with its offset'
);
select is(
  (select split_part(value, ' ', 2) from app.pos_push_context(:D1, '{}'::uuid[], null, null)
    where kind = 'joined_table' and id = 'f1830000-0000-7000-8000-0000000000b7'),
  '2026-12-03T14:05:00-06:00', 'a table taken in through a chain has its own join''s instant'
);
reset time zone;

-- two bills took table 6: the earlier join is the one that stands
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, table_id, status,
  opened_at, opened_by, assigned_to, device_id, client_updated_at, cancelled_at, merged_into_order_id)
values ('f1830000-0000-7000-8000-00000000c016', :T, :L1, '2026-12-03', 'A-0016', 'dine_in', 'f1830000-0000-7000-8000-0000000000b6', 'cancelled',
  '2026-12-03 14:00:00-06', :X, :X, :X, now(), '2026-12-03 14:01:00-06', 'f1830000-0000-7000-8000-00000000c005');
select is(
  (select split_part(value, ' ', 2) from app.pos_push_context(:D1, '{}'::uuid[], null, null)
    where kind = 'joined_table' and id = 'f1830000-0000-7000-8000-0000000000b6')::timestamptz,
  '2026-12-03 14:01:00-06'::timestamptz, 'two bills took one table: the earlier join stands'
);
select is(
  (select count(*)::int from app.pos_push_context(:D1, '{}'::uuid[], null, null)
    where kind = 'joined_table' and id = 'f1830000-0000-7000-8000-0000000000b6'),
  1, 'and the table is answered once'
);

-- the bill on table 5 closes: its tables are plain again
update public.pos_order set status = 'closed', closed_at = '2026-12-03 15:30:00-06'
  where id = 'f1830000-0000-7000-8000-00000000c005';
select is(
  (select count(*)::int from app.pos_push_context(:D1, '{}'::uuid[], null, null) where kind = 'joined_table'),
  0, 'when the bill that took them in closes, no table is held'
);

select * from finish();
rollback;
