-- TM-1357: the sales goals (migrations/20261222100000_sales_goals.sql): another tenant and a branch out of scope cannot read or
-- write, a role without the permission or a PIN session cannot, and no session writes the table itself. Rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001357'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001357'''
\set L1 '''a1a1a1a1-0000-7000-8000-000000001357'''
\set L2 '''a2a2a2a2-0000-7000-8000-000000001357'''

insert into public.tenant (id, name) values (:TA, 'Taquería de las metas'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :L1, 'Centro', 'America/Mexico_City'),
                                                                  (:TA, :L2, 'Norte', 'America/Mexico_City');

-- a member of each kind; claims(k) is that member's account token
create temp table who (k text primary key, tenant uuid, uid uuid, role text, locs uuid[], alls boolean);
grant select on who to authenticated;
insert into who values ('owner', :TA, gen_random_uuid(), 'owner', null, true),
                       ('l1', :TA, gen_random_uuid(), 'admin', array[:L1]::uuid[], false),
                       ('manager', :TA, gen_random_uuid(), 'manager', null, true),
                       ('other', :TB, gen_random_uuid(), 'owner', null, true);
insert into public.app_user (id, name) select uid, k from who;
insert into public.membership (tenant_id, user_id, role, location_ids, all_locations)
select tenant, uid, role::app.member_role, locs, alls from who;

create function pg_temp.be(p_k text, p_session text default 'account') returns void language sql as $$
  select set_config('request.jwt.claims', json_build_object('tenant_id', w.tenant, 'app_user_id', w.uid, 'app_role', w.role,
                                                            'session', p_session, 'location_ids', w.locs)::text, true)
  from who w where w.k = p_k
$$;
grant execute on function pg_temp.be(text, text) to authenticated;

set local role authenticated;
select pg_temp.be('owner');
select lives_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[{"weekday": 1, "amount": 100}]') $$, 'the owner writes');
select lives_ok($$ select app.replace_sales_goals('a2a2a2a2-0000-7000-8000-000000001357', '[{"weekday": 6, "amount": 600}]') $$, 'and the other branch');
select is((select count(*) from public.sales_goal), 2::bigint, 'and reads both rows');
select throws_ok($$ insert into public.sales_goal (tenant_id, location_id, weekday, amount)
                    values ('aaaaaaaa-0000-7000-8000-000000001357', 'a1a1a1a1-0000-7000-8000-000000001357', 2, 1) $$,
                 '42501', null, 'a session never writes the table itself');
select throws_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[{"weekday": 8, "amount": 1}]') $$,
                 '23514', null, 'the table refuses weekday 8');
select throws_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[{"weekday": 2, "amount": 0}]') $$,
                 '23514', null, 'and a goal of 0');
select is((select count(*) from public.sales_goal where location_id = :L1), 1::bigint, 'a refused week changes nothing');

select pg_temp.be('l1');
select is((select count(*) from public.sales_goal), 1::bigint, 'a member of one branch reads its rows only');
select is((select string_agg(location_id::text, ',') from app.read_sales_goals(null, null, 10)), :L1, 'and lists only it');
select throws_ok($$ select * from app.read_sales_goals('a2a2a2a2-0000-7000-8000-000000001357', null, 10) $$, 'P0002', null, 'another branch is not found');
select throws_ok($$ select app.replace_sales_goals('a2a2a2a2-0000-7000-8000-000000001357', '[]') $$, 'P0002', null, 'nor written');

select pg_temp.be('other');
select is((select count(*) from public.sales_goal), 0::bigint, 'another tenant reads no row');
select is((select count(*) from app.read_sales_goals(null, null, 10)), 0::bigint, 'and lists none');
select throws_ok($$ select * from app.read_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', null, 10) $$, 'P0002', null, 'the branch is not found');
select throws_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[]') $$, 'P0002', null, 'nor cleared');

select pg_temp.be('manager');
select is((select count(*) from public.sales_goal), 0::bigint, 'a manager reads no row');
select throws_ok($$ select * from app.read_sales_goals(null, null, 10) $$, '42501', null, 'nor lists');
select throws_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[]') $$, '42501', null, 'nor writes');

select pg_temp.be('owner', 'pin');
select throws_ok($$ select app.replace_sales_goals('a1a1a1a1-0000-7000-8000-000000001357', '[]') $$, '42501', null, 'a PIN session writes nothing');
reset role;
select is((select count(*) from public.sales_goal where tenant_id = :TA), 2::bigint, 'both goals are still there');

select * from finish();
rollback;
