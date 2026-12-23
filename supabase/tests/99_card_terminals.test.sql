-- TM-1400: the card terminals (migrations/20261222160000_card_terminals.sql): another tenant and a branch out of scope cannot
-- read or write, a role without the permission or a PIN session cannot, no session writes the table itself, and whose a
-- payment is: the only terminal in use that day. Rolled back.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001400'''
\set TB '''bbbbbbbb-0000-7000-8000-000000001400'''
\set L1 '''a1a1a1a1-0000-7000-8000-000000001400'''
\set L2 '''a2a2a2a2-0000-7000-8000-000000001400'''

insert into public.tenant (id, name) values (:TA, 'Taquería de las terminales'), (:TB, 'Otra');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :L1, 'Centro', 'America/Mexico_City'),
                                                                  (:TA, :L2, 'Norte', 'America/Mexico_City');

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
create function pg_temp.add(p_loc text, p_name text, p_from text, p_to text default null) returns uuid language sql as $$
  select app.create_card_terminal(jsonb_build_object('location_id', p_loc, 'name', p_name, 'fee_pct', '3.4',
                                                     'starts_on', p_from, 'ends_on', p_to))
$$;
grant execute on function pg_temp.add(text, text, text, text) to authenticated;

set local role authenticated;
select pg_temp.be('owner');
select lives_ok($$ select pg_temp.add('a1a1a1a1-0000-7000-8000-000000001400', 'Banorte', '2026-03-01', '2026-03-09') $$, 'the owner writes');
select lives_ok($$ select pg_temp.add('a1a1a1a1-0000-7000-8000-000000001400', 'Clip', '2026-03-09') $$, 'and a second one');
select lives_ok($$ select pg_temp.add('a2a2a2a2-0000-7000-8000-000000001400', 'Santander', '2026-03-01') $$, 'and in the other branch');
select is((select count(*) from public.card_terminal), 3::bigint, 'and reads them');
select throws_ok($$ insert into public.card_terminal (tenant_id, location_id, name, fee_pct, starts_on)
                    values ('aaaaaaaa-0000-7000-8000-000000001400', 'a1a1a1a1-0000-7000-8000-000000001400', 'X', 1, '2026-03-01') $$,
                 '42501', null, 'a session never writes the table itself');
select throws_ok($$ delete from public.card_terminal $$, '42501', null, 'nor deletes');

select pg_temp.be('l1');
select is((select count(*) from public.card_terminal), 2::bigint, 'a member of one branch reads its rows only');
select throws_ok($$ select pg_temp.add('a2a2a2a2-0000-7000-8000-000000001400', 'X', '2026-03-01') $$, 'P0002', null, 'another branch is not found');

select pg_temp.be('other');
select is((select count(*) from public.card_terminal), 0::bigint, 'another tenant reads no row');
select is((select count(*) from app.read_card_terminals(null, '00000000-0000-0000-0000-000000000000', true, 10)), 0::bigint, 'and lists none');
select throws_ok($$ select pg_temp.add('a1a1a1a1-0000-7000-8000-000000001400', 'X', '2026-03-01') $$, 'P0002', null, 'nor writes');

select pg_temp.be('manager');
select is((select count(*) from public.card_terminal), 0::bigint, 'a manager reads no row');
select throws_ok($$ select pg_temp.add('a1a1a1a1-0000-7000-8000-000000001400', 'X', '2026-03-01') $$, '42501', null, 'nor writes');

select pg_temp.be('owner', 'pin');
select throws_ok($$ select pg_temp.add('a1a1a1a1-0000-7000-8000-000000001400', 'X', '2026-03-01') $$, '42501', null, 'a PIN session writes nothing');
select throws_ok($$ select * from app.read_card_terminals(null, '00000000-0000-0000-0000-000000000000', true, 10) $$, '42501', null, 'and reads nothing');
reset role;

-- whose a payment is: the only terminal in use that day
select is((select name from public.card_terminal where id = app.card_terminal_on(:TA, :L1, '2026-03-08')), 'Banorte', 'one in use: it');
select is(app.card_terminal_on(:TA, :L1, '2026-03-09'), null::uuid, 'two in use: none');
select is((select name from public.card_terminal where id = app.card_terminal_on(:TA, :L1, '2026-03-10')), 'Clip', 'one ended, the other goes on');
select is(app.card_terminal_on(:TA, :L1, '2026-02-28'), null::uuid, 'before any: none');
select is(app.card_terminal_on(:TB, :L1, '2026-03-08'), null::uuid, 'another tenant has none here');

select * from finish();
rollback;
