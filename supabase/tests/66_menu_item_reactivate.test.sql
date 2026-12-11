-- #559: an archived menu item is turned back on only under an active category, active modifier groups and
-- active stations (supabase/migrations/20261212220000_menu_reactivate_checks.sql). Otherwise
-- app.update_menu_item answers 22023 (422) with the field to fix in DETAIL and changes nothing. The same
-- request may fix it: another category, the item's whole list of groups, or the location's station.
-- The two-connection cases are in apps/api/tests/pos/test_menu_reactivate_race_db.py.
-- Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000559'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000559'''
\set OWN '''11111111-1111-4111-8111-111111110559'''
\set CAT '''c0000000-0000-7000-8000-000000000559'''
\set CATX '''c1000000-0000-7000-8000-000000000559'''
\set GRP '''90000000-0000-7000-8000-000000000559'''
\set GRPX '''91000000-0000-7000-8000-000000000559'''
\set ST '''50000000-0000-7000-8000-000000000559'''
\set STX '''51000000-0000-7000-8000-000000000559'''
\set I_CAT '''17010000-0000-7000-8000-000000000559'''
\set I_GRP '''17020000-0000-7000-8000-000000000559'''
\set I_ST '''17030000-0000-7000-8000-000000000559'''
\set I_OK '''17040000-0000-7000-8000-000000000559'''

insert into public.tenant (id, name) values (:TA, 'Taquería del regreso');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true);
insert into public.menu_category (tenant_id, id, location_id, name, is_active) values
  (:TA, :CAT, null, 'Platos', true), (:TA, :CATX, null, 'Postres', false);
insert into public.modifier_group (tenant_id, id, name, is_active) values
  (:TA, :GRP, 'Salsas', true), (:TA, :GRPX, 'Promo verano', false);
insert into public.prep_station (tenant_id, id, location_id, name, is_active) values
  (:TA, :ST, :A1, 'Cocina', true), (:TA, :STX, :A1, 'Barra vieja', false);
-- Archived items, as an archive leaves them: their category, groups and stations stay as they were.
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind, is_active) values
  (:TA, :I_CAT, null, 'Flan', :CATX, 'dish', false),
  (:TA, :I_GRP, null, 'Tacos al pastor', :CAT, 'dish', false),
  (:TA, :I_ST, null, 'Michelada', :CAT, 'drink', false),
  (:TA, :I_OK, null, 'Quesadilla', :CAT, 'dish', false);
insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id, sort_order) values
  (:TA, :I_GRP, :GRP, 0), (:TA, :I_GRP, :GRPX, 1), (:TA, :I_OK, :GRP, 0);
insert into public.menu_item_location (tenant_id, location_id, menu_item_id, station_id) values
  (:TA, :A1, :I_ST, :STX), (:TA, :A1, :I_OK, :ST);

create function pg_temp.as_owner(sql text) returns text language plpgsql as $$
declare
  r text;
  d text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000559',
    'app_user_id', '11111111-1111-4111-8111-111111110559', 'app_role', 'owner', 'session', 'account',
    'location_ids', null)::text, true);
  set local role authenticated;
  begin
    execute sql into r;
    reset role;
    return r;
  exception when others then
    get stacked diagnostics d = pg_exception_detail;
    reset role;
    return 'ERR ' || sqlstate || coalesce(' ' || nullif(d, ''), '');
  end;
end $$;

create function pg_temp.patch(item uuid, changes text, place uuid default null) returns text language sql as $$
  select pg_temp.as_owner(format('select outcome from app.update_menu_item(%L, %L, %L, null, %L)',
                                 item, changes, place, 'req-559')) $$;

create function pg_temp.active(item uuid) returns boolean language sql as $$
  select is_active from public.menu_item where id = item $$;

create function pg_temp.audits(item uuid) returns bigint language sql as $$
  select count(*) from public.audit_log
  where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000559' and entity_id = item $$;

-- An archived category ------------------------------------------------------------------------------------
select is(pg_temp.patch(:I_CAT, '{"is_active": true}'), 'ERR 22023 category_id',
  'an item in an archived category is not turned back on: 422 on its category');
select is(pg_temp.active(:I_CAT), false, 'it stays archived');
select is(pg_temp.audits(:I_CAT), 0::bigint, 'and the refusal writes no audit row');
select is(pg_temp.patch(:I_CAT, '{"name": "Flan napolitano"}'), 'changed',
  'an archived item in an archived category is still edited');
select is(pg_temp.patch(:I_CAT, format('{"is_active": true, "category_id": "%s"}', :CAT)), 'changed',
  'moved to an active category in the same request, it is turned back on');
select is((select category_id from public.menu_item where id = :I_CAT), :CAT::uuid, 'in that category');
select is(pg_temp.active(:I_CAT), true, 'and active');

-- An archived modifier group --------------------------------------------------------------------------------
select is(pg_temp.patch(:I_GRP, '{"is_active": true}'), 'ERR 22023 modifier_group_ids',
  'an item linked to an archived group is not turned back on: 422 on its groups');
select is(pg_temp.active(:I_GRP), false, 'it stays archived');
select is((select count(*) from public.menu_item_modifier_group where menu_item_id = :I_GRP), 2::bigint,
  'with both links');
select is(pg_temp.patch(:I_GRP, format('{"is_active": true, "modifier_group_ids": ["%s"]}', :GRP)), 'changed',
  'with its whole list of groups in the same request, it is turned back on');
select is(pg_temp.active(:I_GRP), true, 'active');
select is((select array_agg(group_id) from public.menu_item_modifier_group where menu_item_id = :I_GRP),
  array[:GRP::uuid], 'the link to the archived group is gone, the list sent is what it has');
select is((select before -> 'modifier_group_ids' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :I_GRP),
  jsonb_build_array(:GRP, :GRPX), 'the audit row names the archived group the item had');
select is((select after -> 'modifier_group_ids' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :I_GRP),
  jsonb_build_array(:GRP), 'and the list it has now');

-- An archived station ---------------------------------------------------------------------------------------
select is(pg_temp.patch(:I_ST, '{"is_active": true}'), 'ERR 22023 station_id',
  'an item routed to an archived station is not turned back on: 422 on its station');
select is(pg_temp.active(:I_ST), false, 'it stays archived');
select is(pg_temp.patch(:I_ST, '{"is_active": true, "price": 5000}', :A1), 'ERR 22023 station_id',
  'also with a new price in the same request');
select is((select count(*) from public.menu_item_price where menu_item_id = :I_ST), 0::bigint,
  'whose price, written before the check, is rolled back with it');
select is(pg_temp.patch(:I_ST, format('{"is_active": true, "station_id": "%s"}', :ST), :A1), 'changed',
  'routed to an active station of the location in the same request, it is turned back on');
select is((select station_id from public.menu_item_location where menu_item_id = :I_ST), :ST::uuid,
  'at that station');
select is(pg_temp.active(:I_ST), true, 'and active');

-- Everything active -------------------------------------------------------------------------------------------
select is(pg_temp.patch(:I_OK, '{"is_active": true}'), 'changed',
  'an item whose category, groups and station are active is turned back on as before');
select is(pg_temp.patch(:I_OK, '{"is_active": true}'), 'same', 'again changes nothing');

-- An active item is not routed to an archived station (unchanged since #463) ----------------------------------
select is(pg_temp.patch(:I_OK, format('{"station_id": "%s"}', :STX), :A1), 'ERR 22023 station_id',
  'an archived station is refused');

select * from finish();
rollback;
