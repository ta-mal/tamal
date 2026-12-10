-- #310. Layer: integrity and push reads (supabase/migrations/20261210200000_pos_price_changed_hold.sql).
-- A menu item can be marked open price; `price_changed` is a flag the database accepts, it holds an
-- order's sales facts and is a gap reason; the push reads the menu price per item and business date
-- with the snapshot's rule and the modifier groups each item offers, and each option's catalog
-- price_delta and group, only as the backend. The flag itself is raised by the push
-- (tamal_pos_core.prices; apps/api/tests/pos/test_price_changed_db.py). Rows are written as postgres.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000310'''
\set TB '''bbbbbbbb-0000-7000-8000-000000000310'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000310'''
\set A2 '''a2a2a2a2-0000-7000-8000-000000000310'''
\set B1 '''b1b1b1b1-0000-7000-8000-000000000310'''
\set D1 '''d1d1d1d1-0000-7000-8000-000000000310'''
\set TACOS '''17000000-0000-7000-8000-000000000001'''
\set FISH '''17000000-0000-7000-8000-000000000002'''
\set OLD '''17000000-0000-7000-8000-000000000003'''
\set THEIRS '''17000000-0000-7000-8000-000000000004'''
\set CHEESE '''0c000000-0000-7000-8000-000000000001'''
\set ALIEN '''0c000000-0000-7000-8000-000000000002'''
\set U1 '''11111111-1111-4111-8111-111111110310'''

insert into public.tenant (id, name) values (:TA, 'Tenant A'), (:TB, 'Tenant B');
insert into public.location (tenant_id, id, name, timezone) values
  (:TA, :A1, 'Centro', 'America/Mexico_City'), (:TA, :A2, 'Polanco', 'America/Mexico_City'),
  (:TB, :B1, 'Ajena', 'America/Mexico_City');
insert into public.app_user (id, name) values (:U1, 'Gerente');
insert into public.pos_device (id, tenant_id, location_id, name, platform, app_version, folio_prefix, token_hash, paired_by)
values (:D1, :TA, :A1, 'Caja', 'ios', '1.0.0', 'P', encode(sha256('310'::bytea), 'hex'), :U1);
insert into public.menu_item (tenant_id, id, name, kind, is_active) values
  (:TA, :TACOS, 'Tacos', 'dish', true), (:TA, :FISH, 'Pescado del día', 'dish', true),
  (:TA, :OLD, 'Archivado', 'dish', false), (:TB, :THEIRS, 'Ajeno', 'dish', true);
insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, effective_from, effective_to) values
  (:TA, :A1, :TACOS, 11000, '2027-01-01', '2027-01-31'),
  (:TA, :A1, :TACOS, 12000, '2027-02-01', null),
  (:TA, :A2, :TACOS, 99900, '2027-01-01', null),
  (:TA, :A1, :FISH, 30000, '2027-01-01', null),
  (:TA, :A1, :OLD, 5000, '2027-01-01', null),
  (:TB, :B1, :THEIRS, 100, '2027-01-01', null);
insert into public.modifier_group (tenant_id, id, name) values
  (:TA, '0b000000-0000-7000-8000-000000000001', 'Extras'), (:TB, '0b000000-0000-7000-8000-000000000002', 'Ajenos');
insert into public.modifier_group (tenant_id, id, name, is_active) values
  (:TA, '0b000000-0000-7000-8000-000000000003', 'Viejo', false);
insert into public.menu_item_modifier_group (tenant_id, menu_item_id, group_id) values
  (:TA, :TACOS, '0b000000-0000-7000-8000-000000000001'), (:TA, :TACOS, '0b000000-0000-7000-8000-000000000003');
insert into public.modifier_option (tenant_id, id, group_id, name, price_delta, is_active) values
  (:TA, :CHEESE, '0b000000-0000-7000-8000-000000000001', 'Queso', 1500, false),
  (:TB, :ALIEN, '0b000000-0000-7000-8000-000000000002', 'Ajeno', 9, true);

-- 1. The mark
select col_not_null('public', 'menu_item', 'open_price', 'open_price is never null');
select col_default_is('public', 'menu_item', 'open_price', 'false', 'an item is not open price unless marked');
update public.menu_item set open_price = true where id = :FISH;

-- 2. The flag, the hold and the gap reason
select ok('price_changed' = any (app.sync_flags()), 'price_changed is a flag the database knows');
select is(app.in_flag_order(array['price_changed', 'identity_unverified']), array['identity_unverified', 'price_changed'],
          'it comes after identity_unverified, as in the contract');
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, client_updated_at, change_seq, flags)
values ('0e000000-0000-7000-8000-000000000001', :TA, :A1, '2027-02-02', 'P-1', 'dine_in', now(), :U1, :U1, :D1, now(), 0,
        array['price_changed']),
       ('0e000000-0000-7000-8000-000000000002', :TA, :A1, '2027-02-02', 'P-2', 'dine_in', now(), :U1, :U1, :D1, now(), 0,
        array['identity_unverified', 'price_changed']),
       ('0e000000-0000-7000-8000-000000000003', :TA, :A1, '2027-02-02', 'P-3', 'dine_in', now(), :U1, :U1, :D1, now(), 0,
        array['unknown_menu_item']);
select is(app.pos_sales_hold(:TA, '0e000000-0000-7000-8000-000000000001'), array['price_changed'],
          'a line off the menu price holds the order');
select is(app.pos_sales_hold(:TA, '0e000000-0000-7000-8000-000000000002'), array['identity_unverified', 'price_changed'],
          'with another hold, in HoldCause order');
select is(app.pos_sales_hold(:TA, '0e000000-0000-7000-8000-000000000003'), '{}'::text[],
          'a flag that does not hold still does not');
select lives_ok($$insert into public.pos_sales_gap (tenant_id, location_id, order_id, business_date, reason, detail)
                  values ('aaaaaaaa-0000-7000-8000-000000000310', 'a1a1a1a1-0000-7000-8000-000000000310',
                          '0e000000-0000-7000-8000-000000000001', '2027-02-02', 'held: price_changed', 'test')$$,
                'held: price_changed is a gap reason');
select throws_ok($$insert into public.pos_sales_gap (tenant_id, location_id, order_id, business_date, reason, detail)
                   values ('aaaaaaaa-0000-7000-8000-000000000310', 'a1a1a1a1-0000-7000-8000-000000000310',
                           '0e000000-0000-7000-8000-000000000003', '2027-02-02', 'held: unknown_menu_item', 'test')$$,
                 '23514', null, 'a flag that does not hold is no held reason');

-- 3. What the push compares with
select results_eq(
  $$select item_id::text, on_day::text, is_open, price_gross
    from app.pos_push_menu_prices('d1d1d1d1-0000-7000-8000-000000000310',
           array['17000000-0000-7000-8000-000000000001', '17000000-0000-7000-8000-000000000002',
                 '17000000-0000-7000-8000-000000000003', '17000000-0000-7000-8000-000000000004']::uuid[],
           array['2026-12-31', '2027-01-15', '2027-02-01']::date[])
    order by 1, 2$$,
  $$values ('17000000-0000-7000-8000-000000000001', '2026-12-31', false, null::bigint),
           ('17000000-0000-7000-8000-000000000001', '2027-01-15', false, 11000::bigint),
           ('17000000-0000-7000-8000-000000000001', '2027-02-01', false, 12000::bigint),
           ('17000000-0000-7000-8000-000000000002', '2026-12-31', true, null::bigint),
           ('17000000-0000-7000-8000-000000000002', '2027-01-15', true, 30000::bigint),
           ('17000000-0000-7000-8000-000000000002', '2027-02-01', true, 30000::bigint)$$,
  'the price in effect at the device''s location each day, none before the first; no archived or other tenant''s item');
select results_eq(
  $$select distinct item_id::text, group_ids::text[]
    from app.pos_push_menu_prices('d1d1d1d1-0000-7000-8000-000000000310',
           array['17000000-0000-7000-8000-000000000001', '17000000-0000-7000-8000-000000000002']::uuid[],
           array['2027-02-01']::date[])
    order by 1$$,
  $$values ('17000000-0000-7000-8000-000000000001', array['0b000000-0000-7000-8000-000000000001']),
           ('17000000-0000-7000-8000-000000000002', '{}'::text[])$$,
  'each item with the active modifier groups it offers');
select results_eq(
  $$select option_id::text, price_delta, group_id::text, max_select
    from app.pos_push_option_prices('d1d1d1d1-0000-7000-8000-000000000310',
      array['0c000000-0000-7000-8000-000000000001', '0c000000-0000-7000-8000-000000000002']::uuid[])$$,
  $$values ('0c000000-0000-7000-8000-000000000001', 1500::bigint, '0b000000-0000-7000-8000-000000000001', 1)$$,
  'an option of the tenant keeps its price and group when archived; another tenant''s is not read');
select throws_ok($$select * from app.pos_push_menu_prices(gen_random_uuid(), '{}'::uuid[], '{}'::date[])$$,
                 'P0002', null, 'an unknown device reads nothing');

-- Who may run them: the backend only
select ok(has_function_privilege('service_role', 'app.pos_push_menu_prices(uuid, uuid[], date[])', 'execute'),
          'the backend reads the menu prices');
select ok(has_function_privilege('service_role', 'app.pos_push_option_prices(uuid, uuid[])', 'execute'),
          'the backend reads the option prices');
select ok(not has_function_privilege(r, f, 'execute'), format('%s may not run %s', r, f))
from unnest(array['anon', 'authenticated']) r,
     unnest(array['app.pos_push_menu_prices(uuid, uuid[], date[])', 'app.pos_push_option_prices(uuid, uuid[])']) f;

select * from finish();
rollback;
