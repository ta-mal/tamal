-- TM-193: the default categories, and a cash out of a drawer as an expense (migrations/20261214150000_expenses_api.sql).
-- Everything is a tenant of this test's own; the whole file is rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000193'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000000193'''

insert into public.tenant (id, name) values (:TA, 'Taquería de los gastos');
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00');

select is((select count(*) from public.expense_category where tenant_id = :TA), 0::bigint, 'a tenant made by hand has no categories');
select app.seed_expense_categories(:TA);
select app.seed_expense_categories(:TA);
select is((select count(*) from public.expense_category where tenant_id = :TA), 10::bigint, 'seeding gives the ten, and again gives no more');
select is((select string_agg(name, ',' order by name) from public.expense_category where tenant_id = :TA and kind = 'fixed'),
          'Agua,Gas,Luz,Renta', 'four are fixed');
-- TM-2056: a color each, by the database (a tenant of its own)
\set TC '''cccccccc-0000-7000-8000-000000002056'''
insert into public.tenant (id, name) values (:TC, 'Taquería de los colores');
select app.seed_expense_categories(:TC);
select is((select count(distinct color) from public.expense_category where tenant_id = :TC), 10::bigint, 'the ten starters have ten colors');
delete from public.expense_category where tenant_id = :TC and color in ('lima', 'rosa');
insert into public.expense_category (tenant_id, name, kind) values (:TC, 'A', 'variable'), (:TC, 'B', 'variable'), (:TC, 'C', 'variable');
select is((select string_agg(color::text, ',' order by name) from public.expense_category where tenant_id = :TC and name in ('A', 'B', 'C')),
          'rosa,lima,naranja', 'the free ones first, in the palette''s order, then a repeated one, also within one insert');
select throws_ok(format('insert into public.expense_category (tenant_id, name, kind, color) values (%L, ''X'', ''fixed'', ''#F7BF8A'')', :TC),
                 '22P02', null, 'only a color of the palette is stored');

-- #1760: every movement in one drawer, as a tablet writes a correction in its cash out's shift (a
-- correction filed in another shift changes no expense)
create function pg_temp.mov(p_kind text, p_amount bigint, p_cat uuid, p_corrects uuid default null, p_at timestamptz default '2026-12-10T15:00:00Z')
returns uuid language sql as $$
  insert into public.pos_cash_movement (tenant_id, location_id, shift_id, kind, amount, reason_code, expense_category_id, corrects_id,
                                        created_at_device, created_by, device_id, change_seq)
  values ('aaaaaaaa-0000-7000-8000-000000000193', 'a1a1a1a1-0000-7000-8000-000000000193', '5f5f5f5f-0000-7000-8000-000000000193',
          p_kind::app.cash_movement_kind, p_amount, 'otro', p_cat, p_corrects, p_at, gen_random_uuid(), gen_random_uuid(), 0)
  returning id
$$;

select set_config('t.gas', (select id::text from public.expense_category where tenant_id = :TA and name = 'Gas'), false);
select set_config('t.m1', pg_temp.mov('cash_out', 1000, current_setting('t.gas')::uuid)::text, false);
select is((select e.amount || '/' || e.payment_method || '/' || e.business_date || '/' || (e.category_id = current_setting('t.gas')::uuid)
           from public.expense e where e.cash_movement_id = current_setting('t.m1')::uuid),
          '1000/cash/2026-12-10/true', 'a cash out is a cash expense of its category and day');
select set_config('t.m2', pg_temp.mov('cash_out', 100, gen_random_uuid(), null, '2026-12-10T08:00:00Z')::text, false);
select is((select c.name || '/' || e.business_date from public.expense e join public.expense_category c on c.id = e.category_id
           where e.cash_movement_id = current_setting('t.m2')::uuid),
          'Sin categoría/2026-12-09', 'a bad category falls to Sin categoría; 02:00 is the day before (cutoff 04:00)');
select is((select count(*) from public.pos_cash_movement where id = current_setting('t.m2')::uuid), 1::bigint, 'and the movement is stored');
select pg_temp.mov('withdrawal', 500, current_setting('t.gas')::uuid);
select pg_temp.mov('cash_in', 500, current_setting('t.gas')::uuid);
select is((select count(*) from public.expense where tenant_id = :TA), 2::bigint, 'a withdrawal and a cash in make no expense');
select pg_temp.mov('correction', 300, null, current_setting('t.m1')::uuid);
select is((select amount from public.expense where cash_movement_id = current_setting('t.m1')::uuid), 700::bigint,
          'a correction that raises the drawer lowers the expense');
select pg_temp.mov('correction', 700, null, current_setting('t.m1')::uuid);
select is((select count(*) from public.expense where cash_movement_id = current_setting('t.m1')::uuid), 0::bigint, 'one that zeroes it deletes it');
-- a correction that arrives before its cash out is counted when the cash out comes
select set_config('t.m3', gen_random_uuid()::text, false);
select pg_temp.mov('correction', 315000, null, current_setting('t.m3')::uuid);
insert into public.pos_cash_movement (id, tenant_id, location_id, shift_id, kind, amount, reason_code, created_at_device, created_by, device_id, change_seq)
values (current_setting('t.m3')::uuid, :TA, :LOC, '5f5f5f5f-0000-7000-8000-000000000193', 'cash_out', 350000, 'otro', now(), gen_random_uuid(), gen_random_uuid(), 0);
select is((select amount from public.expense where cash_movement_id = current_setting('t.m3')::uuid), 35000::bigint,
          'a correction that came first is folded in when its cash out arrives');
-- zero, then undo: the expense comes back
select set_config('t.m4', pg_temp.mov('cash_out', 1000, null)::text, false);
select pg_temp.mov('correction', 1000, null, current_setting('t.m4')::uuid);
select is((select count(*) from public.expense where cash_movement_id = current_setting('t.m4')::uuid), 0::bigint, 'zeroed');
select pg_temp.mov('correction', -400, null, current_setting('t.m4')::uuid);
select is((select amount from public.expense where cash_movement_id = current_setting('t.m4')::uuid), 400::bigint, 'and a later correction brings it back');
select ok(not has_function_privilege('authenticated', 'app.pos_cash_movement_to_expense()', 'execute')
          and not has_function_privilege('authenticated', 'app.seed_expense_categories(uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.seed_expense_categories(uuid)', 'execute'),
          'a client cannot call the trigger or the seed');
-- #1760: replaced by `20261227200000_pos_expense_own_drawer.sql`, it keeps its revokes
select ok(not has_function_privilege('authenticated', 'app.sync_cash_out_expense(public.pos_cash_movement)', 'execute')
          and not has_function_privilege('anon', 'app.sync_cash_out_expense(public.pos_cash_movement)', 'execute')
          and not has_function_privilege('service_role', 'app.sync_cash_out_expense(public.pos_cash_movement)', 'execute'),
          'a client cannot call the expense sync');

select * from finish();
rollback;
