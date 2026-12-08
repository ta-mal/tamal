-- TM-161: a name a POS snapshot carries is at most 120 characters (the contract's `Name`), checked
-- when it is written. One longer name used to make every snapshot and pull of its location
-- answer 500 for every device.
begin;
select * from no_plan();

select is(
  (select count(*) from pg_constraint
   where conname in ('tenant_name_length', 'location_name_length', 'menu_category_name_length',
                     'menu_item_name_length', 'staff_display_name_length')
     and convalidated),
  5::bigint, 'the five name checks exist and are validated');

insert into public.tenant (id, name) values ('aaaaaaaa-0000-7000-8000-0000000000f1', 'Names');
insert into public.location (id, tenant_id, name, timezone)
values ('a1a1a1a1-0000-7000-8000-0000000000f1', 'aaaaaaaa-0000-7000-8000-0000000000f1', 'Centro',
        'America/Mexico_City');

select lives_ok($$insert into public.menu_item (tenant_id, name)
                  values ('aaaaaaaa-0000-7000-8000-0000000000f1', repeat('ñ', 120))$$,
                '120 characters (not bytes) is a menu item name');
select throws_ok($$insert into public.menu_item (tenant_id, name)
                   values ('aaaaaaaa-0000-7000-8000-0000000000f1', repeat('a', 121))$$,
                 '23514', null, 'a menu item name over 120 is refused');
select throws_ok($$insert into public.menu_category (tenant_id, name)
                   values ('aaaaaaaa-0000-7000-8000-0000000000f1', repeat('a', 121))$$,
                 '23514', null, 'a menu category name over 120 is refused');
select throws_ok($$insert into public.staff (tenant_id, display_name)
                   values ('aaaaaaaa-0000-7000-8000-0000000000f1', repeat('a', 121))$$,
                 '23514', null, 'a display name over 120 is refused');
select throws_ok($$update public.location set name = repeat('a', 121)
                   where id = 'a1a1a1a1-0000-7000-8000-0000000000f1'$$,
                 '23514', null, 'a location name over 120 is refused');
select throws_ok($$update public.tenant set name = repeat('a', 121)
                   where id = 'aaaaaaaa-0000-7000-8000-0000000000f1'$$,
                 '23514', null, 'a tenant name over 120 is refused');

select * from finish();
rollback;
