-- #477 (proposed): a minimum weight per item sold by weight (supabase/migrations/20261211190000_menu_min_weight.sql)
-- and #488 item 2: a category of one location only for that location's own items.
-- app.update_menu_item and app.create_menu_item set `min_weight_kg` (a JSON string from 0.001 to 1000, a
-- null clears it); the same value again changes nothing and writes no audit row; a waiter never sets it.
-- Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000477'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000477'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000477'''
\set OWN '''11111111-1111-4111-8111-111111110477'''
\set WAIT '''33333333-3333-4333-8333-333333330477'''
\set CAT '''c0000000-0000-7000-8000-000000000477'''
\set CAT2 '''c2000000-0000-7000-8000-000000000477'''
\set ARR '''17000000-0000-7000-8000-000000000477'''
\set ITEM1 '''17010000-0000-7000-8000-000000000477'''
\set ITEM2 '''17020000-0000-7000-8000-000000000477'''

insert into public.tenant (id, name) values (:TA, 'Taquería del peso');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City');
insert into public.app_user (id, name) values (:OWN, 'Dueña'), (:WAIT, 'Mesero');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :WAIT, 'waiter', null, true);
insert into public.menu_category (tenant_id, id, location_id, name) values
  (:TA, :CAT, null, 'Platos'), (:TA, :CAT2, :A2, 'Solo Polanco');
insert into public.menu_item (tenant_id, id, location_id, name, category_id, kind, sold_by_weight) values
  (:TA, :ARR, null, 'Arrachera por kilo', :CAT, 'dish', true),
  (:TA, :ITEM1, :A1, 'Especial Centro', :CAT, 'dish', false),
  (:TA, :ITEM2, :A2, 'Especial Polanco', :CAT, 'dish', false);

create function pg_temp.as_caller(who uuid, app_role text, sess text, sql text)
returns text language plpgsql as $$
declare
  r text;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', 'aaaaaaaa-0000-7000-8000-000000000477',
    'app_user_id', who, 'app_role', app_role, 'session', sess, 'location_ids', null)::text, true);
  set local role authenticated;
  begin
    execute sql into r;
    reset role;
    return r;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.audits(act text) returns bigint language sql as $$
  select count(*) from public.audit_log
  where tenant_id = 'aaaaaaaa-0000-7000-8000-000000000477' and action = act $$;

-- The column: 1 g to 1000 kg, null for none ------------------------------------------------------------
select is((select min_weight_kg from public.menu_item where id = :ARR), null, 'an item has no minimum until one is set');
select throws_ok($$update public.menu_item set min_weight_kg = 0.0005 where id = '17000000-0000-7000-8000-000000000477'$$,
  '23514', null, 'under 1 g is refused by the table');
select throws_ok($$update public.menu_item set min_weight_kg = 1000.5 where id = '17000000-0000-7000-8000-000000000477'$$,
  '23514', null, 'over 1000 kg too');
select lives_ok($$update public.menu_item set min_weight_kg = 0.001 where id = '17000000-0000-7000-8000-000000000477'$$,
  '1 g itself is fine');
update public.menu_item set min_weight_kg = null where id = :ARR;

-- Setting it ---------------------------------------------------------------------------------------------
\set SET_MIN '$$select outcome from app.update_menu_item(''17000000-0000-7000-8000-000000000477'', ''{"min_weight_kg": "0.10"}'', null, null, ''req-477'')$$'
select is(pg_temp.as_caller(:WAIT, 'waiter', 'account', :SET_MIN), 'ERR 42501', 'a waiter is refused');
select is(pg_temp.as_caller(:OWN, 'owner', 'pin', :SET_MIN), 'ERR 42501', 'a PIN session never sets it, the owner''s neither');
select is(pg_temp.audits('menu_item.updated'), 0::bigint, 'a refusal writes no audit row');
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :SET_MIN), 'changed', 'the owner sets 0.10');
select is((select min_weight_kg from public.menu_item where id = :ARR), 0.1, 'it is stored as 0.1');
select is((select after -> 'min_weight_kg' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :ARR),
          '"0.1"'::jsonb, 'the audit row holds the minimum after, trimmed');
select is((select before -> 'min_weight_kg' from public.audit_log
           where tenant_id = :TA and action = 'menu_item.updated' and entity_id = :ARR),
          'null'::jsonb, 'and before: none');
select is(pg_temp.as_caller(:OWN, 'owner', 'account', :SET_MIN), 'same', 'the same value again changes nothing');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": "0.1"}', null, null)$$),
  'same', 'in any spelling');
select is(pg_temp.audits('menu_item.updated'), 1::bigint, 'and writes no second audit row');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": null}', null, null)$$),
  'changed', 'a null clears it');
select is((select min_weight_kg from public.menu_item where id = :ARR), null, 'it is none again');

-- A value the catalog refuses is 22023, with nothing written ---------------------------------------------
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": "0.0005"}', null, null)$$),
  'ERR 22023', 'under 1 g');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": "1000.5"}', null, null)$$),
  'ERR 22023', 'over 1000 kg');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": 0.1}', null, null)$$),
  'ERR 22023', 'a JSON number (decimals are strings)');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select outcome from app.update_menu_item('17000000-0000-7000-8000-000000000477', '{"min_weight_kg": "abc"}', null, null)$$),
  'ERR 22023', 'not a number');
select is((select min_weight_kg from public.menu_item where id = :ARR), null, 'nothing was written');

-- A new item -------------------------------------------------------------------------------------------------
create temp table made as select pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select id::text from app.create_menu_item('{"name": "Tortillas", "category_id": "c0000000-0000-7000-8000-000000000477", "price": 3000, "sold_by_weight": true, "min_weight_kg": "0.25"}', null)$$)::uuid as id;
select is((select min_weight_kg from public.menu_item where id = (select id from made)),
  0.25, 'an item is created with one');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  $$select id::text from app.create_menu_item('{"name": "Pozole", "category_id": "c0000000-0000-7000-8000-000000000477", "price": 3000, "min_weight_kg": "0"}', null)$$),
  'ERR 22023', 'a new item with no weight is refused');

-- #488 item 2: a category of one location only for that location's own items -------------------------------
\set TO_CAT2 '''{"category_id": "c2000000-0000-7000-8000-000000000477"}'''
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  'select outcome from app.update_menu_item(''17010000-0000-7000-8000-000000000477'', ' || quote_literal(:TO_CAT2) || ', null, null)'),
  'ERR 22023', 'Polanco''s category is not for Centro''s own item');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  'select outcome from app.update_menu_item(''17000000-0000-7000-8000-000000000477'', ' || quote_literal(:TO_CAT2) || ', null, null)'),
  'ERR 22023', 'nor for an item every location sells');
select is(pg_temp.as_caller(:OWN, 'owner', 'account',
  'select outcome from app.update_menu_item(''17020000-0000-7000-8000-000000000477'', ' || quote_literal(:TO_CAT2) || ', null, null)'),
  'changed', 'but it is for Polanco''s own item');
select is((select category_id from public.menu_item where id = :ITEM1), :CAT::uuid, 'Centro''s item kept its category');

select * from finish();
rollback;
