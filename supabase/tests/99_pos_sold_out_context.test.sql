-- #1626 (migration 20261226130000): the push context answers the dishes of the push that the
-- device's location holds agotado, each with the instant of its mark, so a dish sent while it was
-- agotado is flagged sold_out_sent. Never a dish still on the menu, another location's mark, or a
-- dish the push does not name; and the flag is one the database accepts.
begin;
select plan(5);
set constraints all immediate;

\set T '''f1626000-0000-7000-8000-000000000000'''
\set L1 '''f1626000-0000-7000-8000-0000000000a1'''
\set L2 '''f1626000-0000-7000-8000-0000000000a2'''
\set D1 '''f1626000-0000-7000-8000-0000000000d1'''
\set U '''f1626000-0000-7000-8000-00000000000e'''
\set CAT '''f1626000-0000-7000-8000-0000000000c1'''
\set GRINGA '''f1626000-0000-7000-8000-0000000000b1'''
\set TACO '''f1626000-0000-7000-8000-0000000000b2'''
\set SOPA '''f1626000-0000-7000-8000-0000000000b3'''
\set VIEJO '''f1626000-0000-7000-8000-0000000000b4'''

insert into public.tenant (id, name) values (:T, 'Agotados al enviar');
insert into public.location (tenant_id, id, name, timezone) values
  (:T, :L1, 'Centro', 'America/Mexico_City'), (:T, :L2, 'Norte', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U, 'Dueño');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :T, :L1, 'Caja 1', 'ios', '1.0.0', 'A', encode(sha256('t1626'::bytea), 'hex'), :U);
insert into public.menu_category (tenant_id, id, name) values (:T, :CAT, 'Platos');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind) values
  (:T, :GRINGA, null, 'Gringa', :CAT, 'dish'),
  (:T, :TACO, null, 'Taco', :CAT, 'dish'),
  (:T, :SOPA, null, 'Sopa', :CAT, 'dish'),
  (:T, :VIEJO, null, 'Pozole', :CAT, 'dish');
-- The Gringa ran out at Centro at 14:30; the Taco is on the menu; the Sopa ran out only at Norte;
-- the Pozole ran out at Centro before the instant was kept (no trigger, as before the column).
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available, availability_changed_at) values
  (:T, :L1, :GRINGA, false, '2026-12-03 14:30:00-06'),
  (:T, :L1, :TACO, true, null),
  (:T, :L2, :SOPA, false, '2026-12-03 14:30:00-06');
set session_replication_role = replica;
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available, availability_changed_at)
values (:T, :L1, :VIEJO, false, null);
set session_replication_role = origin;

select results_eq(
  format($$select id, value::timestamptz from app.pos_push_context(%L, array[%L, %L, %L]::uuid[], null, null)
           where kind = 'sold_out'$$, :D1, :GRINGA, :TACO, :SOPA),
  $$values ('f1626000-0000-7000-8000-0000000000b1'::uuid, '2026-12-03 14:30:00-06'::timestamptz)$$,
  'the dish agotado at the device''s location, with its mark; not one on the menu, not another location''s'
);
set local time zone 'America/Mexico_City';
select is(
  (select value from app.pos_push_context(:D1, array[:GRINGA]::uuid[], null, null) where kind = 'sold_out'),
  '2026-12-03T14:30:00-06:00',
  'the instant is written as ISO 8601 with its offset, whatever the session''s time zone'
);
reset time zone;
select is(
  (select count(*)::int from app.pos_push_context(:D1, array[:TACO]::uuid[], null, null) where kind = 'sold_out'),
  0, 'a dish the push does not name is not answered'
);
select results_eq(
  format($$select id, value from app.pos_push_context(%L, array[%L]::uuid[], null, null) where kind = 'sold_out'$$,
         :D1, :VIEJO),
  $$values ('f1626000-0000-7000-8000-0000000000b4'::uuid, null::text)$$,
  'a dish marked before the instant was kept comes with no instant'
);
select ok('sold_out_sent' = any (app.sync_flags()), 'sold_out_sent is a flag the database accepts');

select * from finish();
rollback;
