-- #462. Layer: integrity, access and push reads (supabase/migrations/20261210235900_menu_item_marks.sql).
-- A menu item can be marked sold by weight, and the push reads the mark. app.set_menu_item_marks: an
-- account with catalog.write (its membership, not only its claims), never a PIN session, changes the
-- price-check marks of a menu item of its tenant in its scope; an item of every location needs a scope
-- over every location. A stale version changes nothing; the same values change nothing and say so; a
-- change bumps the item's version. Rows are written as postgres unless a test runs as a role.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000462'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000462'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000462'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000462'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000462'''
\set OWN '''11111111-1111-4111-8111-111111110462'''
\set MGR '''22222222-2222-4222-8222-222222220462'''
\set WAIT '''33333333-3333-4333-8333-333333330462'''
\set BOWN '''44444444-4444-4444-8444-444444440462'''
\set MALL '''55555555-5555-4555-8555-555555550462'''
\set FISH '''17000000-0000-7000-8000-000000000462'''
\set CENTRO_ONLY '''17000000-0000-7000-8000-000000001462'''
\set POLANCO_ONLY '''17000000-0000-7000-8000-000000002462'''
\set MODIFIER '''17000000-0000-7000-8000-000000003462'''
\set THEIRS '''17000000-0000-7000-8000-000000004462'''
\set D1 '''d1d1d1d1-0000-7000-8000-000000000462'''

insert into public.tenant (id, name) values (:TA, 'Taquería marcas'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'Lejos', 'America/Mexico_City');
insert into public.app_user (id, name) values
  (:OWN, 'Dueña'), (:MGR, 'Gerente'), (:WAIT, 'Mesero'), (:BOWN, 'Otro dueño'), (:MALL, 'Gerente general');
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations) values
  (:TA, :OWN, 'owner', null, true), (:TA, :MGR, 'manager', array[:A1]::uuid[], false),
  (:TA, :WAIT, 'waiter', null, true), (:TB, :BOWN, 'owner', null, true),
  (:TA, :MALL, 'manager', array[:A1, :A2]::uuid[], false);
insert into public.menu_item (tenant_id, id, location_id, name, kind) values
  (:TA, :FISH, null, 'Pescado del día', 'dish'),
  (:TA, :CENTRO_ONLY, :A1, 'Arrachera por kilo', 'dish'),
  (:TA, :POLANCO_ONLY, :A2, 'Especial Polanco', 'dish'),
  (:TA, :MODIFIER, null, 'Extra queso', 'modifier'),
  (:TB, :THEIRS, null, 'Ajeno', 'dish');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :TA, :A1, 'Caja', 'ios', '1.0.0', 'P', encode(sha256('462'::bytea), 'hex'), :OWN);

-- app.set_menu_item_marks as an account with these claims: the outcome and the version after the
-- call ('changed 2'), or 'ERR <sqlstate>'
create function pg_temp.mark(who uuid, tenant uuid, app_role text, locs jsonb, sess text, item uuid,
                             open boolean, weight boolean default null, ver int default null)
returns text language plpgsql as $$
declare
  r record;
begin
  perform set_config('request.jwt.claims', jsonb_build_object(
    'sub', gen_random_uuid(), 'role', 'authenticated', 'tenant_id', tenant, 'app_user_id', who,
    'app_role', app_role, 'session', sess, 'location_ids', locs)::text, true);
  set local role authenticated;
  begin
    select * into r from app.set_menu_item_marks(item, open, weight, ver);
    reset role;
    return r.outcome || ' ' || r.version;
  exception when others then
    reset role;
    return 'ERR ' || sqlstate;
  end;
end $$;

create function pg_temp.marks(item uuid) returns boolean[] language sql as $$
  select array[open_price, sold_by_weight] from public.menu_item where id = item $$;

-- 1. The mark ------------------------------------------------------------------------------------------
select col_not_null('public', 'menu_item', 'sold_by_weight', 'sold_by_weight is never null');
select col_default_is('public', 'menu_item', 'sold_by_weight', 'false', 'an item is not sold by weight unless marked');

-- Who may set them ------------------------------------------------------------------------------------
select is(pg_temp.mark(:WAIT, :TA, 'waiter', 'null', 'account', :FISH, true), 'ERR 42501', 'a waiter cannot');
select is(pg_temp.mark(:WAIT, :TA, 'owner', 'null', 'account', :FISH, true), 'ERR 42501',
          'the membership decides the role, not a claim that says owner');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'pin', :FISH, true), 'ERR 42501', 'a PIN session never can');
select is(pg_temp.mark(:BOWN, :TA, 'owner', 'null', 'account', :FISH, true), 'ERR 42501',
          'an account is a member of the claimed tenant or it cannot');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :THEIRS, true), 'ERR P0002',
          'another tenant''s item is not found');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :MODIFIER, true), 'ERR P0002',
          'nor is an imported modifier, which is not a menu item');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :POLANCO_ONLY, true), 'ERR P0002',
          'a manager cannot reach an item of another location (404)');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :POLANCO_ONLY, true), 'ERR P0002',
          'the membership decides the scope, not claims that name more locations');
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :FISH, null, true), 'ERR 42501',
          'a manager of one location cannot change an item every location sells');
select is(pg_temp.marks(:FISH) || pg_temp.marks(:POLANCO_ONLY) || pg_temp.marks(:THEIRS),
          array[false, false, false, false, false, false], 'none of them changed');

-- Setting them ------------------------------------------------------------------------------------
select is(pg_temp.mark(:MGR, :TA, 'manager', jsonb_build_array(:A1), 'account', :CENTRO_ONLY, null, true), 'changed 2',
          'a manager marks an item of their location sold by weight, and its version goes up');
select is(pg_temp.marks(:CENTRO_ONLY), array[false, true], 'it is sold by weight, its price still checked');
select is(pg_temp.mark(:MALL, :TA, 'manager', jsonb_build_array(:A1, :A2), 'account', :FISH, true), 'changed 2',
          'a manager of every location marks an item every location sells');
select is(pg_temp.marks(:FISH), array[true, false], 'it is open price; a null mark stays as it was');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, true, false), 'same 2',
          'the same values again change nothing');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, null), 'same 2', 'no value changes nothing');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, false, null, 1), 'stale 2',
          'an old version changes nothing (409)');
select is(pg_temp.marks(:FISH), array[true, false], 'it is still open price');
select is(pg_temp.mark(:OWN, :TA, 'owner', 'null', 'account', :FISH, false, true, 2), 'changed 3',
          'the current version changes both at once');
select is(pg_temp.marks(:FISH), array[false, true], 'no longer open price, now sold by weight');

-- 2. What the push reads ------------------------------------------------------------------------------
select results_eq(
  $$select item_id::text, is_open, is_by_weight
    from app.pos_push_menu_prices('d1d1d1d1-0000-7000-8000-000000000462',
           array['17000000-0000-7000-8000-000000000462', '17000000-0000-7000-8000-000000001462']::uuid[],
           array['2027-01-01']::date[])
    order by 1$$,
  $$values ('17000000-0000-7000-8000-000000000462', false, true),
           ('17000000-0000-7000-8000-000000001462', false, true)$$,
  'the push reads whether each item is sold by weight');

-- Its tax rate that day, as the snapshot gives it: the price row's, else the tenant's default, else 0.16
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from, effective_to) values
  (:TA, :A1, :FISH, 30000, 0.08, '2027-01-01', '2027-01-31'),
  (:TA, :A1, :FISH, 31000, null, '2027-02-01', null);
select results_eq(
  $$select on_day::text, tax_rate
    from app.pos_push_menu_prices('d1d1d1d1-0000-7000-8000-000000000462',
           array['17000000-0000-7000-8000-000000000462']::uuid[], array['2027-01-15', '2027-02-15']::date[])
    order by 1$$,
  $$values ('2027-01-15', 0.08::numeric), ('2027-02-15', 0.16::numeric)$$,
  'the price row''s tax rate, else 0.16 when the tenant saved none');
create temp table before_rate as
  select entity_id, location_id, count(*) n from public.sync_change
  where tenant_id = :TA and entity_type = 'menu_item' group by 1, 2;
update public.tenant set settings = coalesce(settings, '{}') || '{"default_tax_rate": "0.08"}' where id = :TA;
select set_eq(
  $$select c.entity_id, c.location_id from public.sync_change c
    where c.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000462' and c.entity_type = 'menu_item'
    group by 1, 2
    having count(*) > coalesce((select b.n from before_rate b
                                where b.entity_id = c.entity_id and b.location_id = c.location_id), 0)$$,
  $$select i.id as item_id, l.id as location_id from public.menu_item i
    join public.location l on l.tenant_id = i.tenant_id
    where i.tenant_id = 'aaaaaaaa-0000-7000-8000-000000000462' and i.kind <> 'modifier'$$,
  'a new default tax rate puts every menu item in every location''s next pull');
create temp table before_other as
  select count(*) n from public.sync_change where tenant_id = :TA and entity_type = 'menu_item';
update public.tenant set settings = settings || '{"receipt_footer": "Gracias"}' where id = :TA;
select is((select count(*) from public.sync_change where tenant_id = :TA and entity_type = 'menu_item'),
          (select n from before_other), 'another setting changes no menu item');
update public.tenant set settings = settings || '{"default_tax_rate": "0.080"}' where id = :TA;
select is((select count(*) from public.sync_change where tenant_id = :TA and entity_type = 'menu_item'),
          (select n from before_other), 'nor does the same rate written another way');
select is((select tax_rate from app.pos_push_menu_prices('d1d1d1d1-0000-7000-8000-000000000462',
             array['17000000-0000-7000-8000-000000000462']::uuid[], array['2099-02-15']::date[])),
          0.08::numeric, 'else the tenant''s default (a border-zone restaurant)');
-- (#473: a day after the change just made; a day before it reads the default of that day.)

-- Whether each option is archived (an expired promo): still read, with its price
insert into public.modifier_group (tenant_id, id, name) values (:TA, '0b000000-0000-7000-8000-000000000462', 'Promos');
insert into public.modifier_option (tenant_id, id, group_id, name, price_delta, is_active) values
  (:TA, '0c000000-0000-7000-8000-000000000462', '0b000000-0000-7000-8000-000000000462', 'Promo -50', -5000, false),
  (:TA, '0c000000-0000-7000-8000-000000001462', '0b000000-0000-7000-8000-000000000462', 'Queso', 1500, true);
select results_eq(
  $$select option_id::text, price_delta, is_active
    from app.pos_push_option_prices('d1d1d1d1-0000-7000-8000-000000000462',
      array['0c000000-0000-7000-8000-000000000462', '0c000000-0000-7000-8000-000000001462']::uuid[])
    order by 1$$,
  $$values ('0c000000-0000-7000-8000-000000000462', -5000::bigint, false),
           ('0c000000-0000-7000-8000-000000001462', 1500::bigint, true)$$,
  'an archived option is read with its price and says it is archived');

-- Who may run what -----------------------------------------------------------------------------------
select ok(has_function_privilege('authenticated', 'app.set_menu_item_marks(uuid, boolean, boolean, int, text)', 'execute')
          and not has_function_privilege('anon', 'app.set_menu_item_marks(uuid, boolean, boolean, int, text)', 'execute')
          and not has_function_privilege('service_role', 'app.set_menu_item_marks(uuid, boolean, boolean, int, text)', 'execute'),
          'only an account sets the marks, through its own function');
select ok(not has_column_privilege('authenticated', 'public.menu_item', 'open_price', 'update')
          and not has_column_privilege('authenticated', 'public.menu_item', 'sold_by_weight', 'update'),
          'an account cannot set a mark by itself');
select ok(has_function_privilege('service_role', 'app.pos_push_menu_prices(uuid, uuid[], date[])', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_push_menu_prices(uuid, uuid[], date[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_menu_prices(uuid, uuid[], date[])', 'execute'),
          'only the backend reads the menu prices');
select ok(has_function_privilege('service_role', 'app.pos_push_option_prices(uuid, uuid[])', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_push_option_prices(uuid, uuid[])', 'execute')
          and not has_function_privilege('anon', 'app.pos_push_option_prices(uuid, uuid[])', 'execute'),
          'only the backend reads the option prices');

select * from finish();
rollback;
