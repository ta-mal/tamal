-- #949 (follow-up of #843). Layer: logic. Wrong pairing codes: five per caller (an IPv6 /64) and
-- fifty per site (the /48 it is in); a pairing forgives only its own caller's budget.
-- 20261219100000_pairing_budget_per_caller.sql. An address key is "<site>" or "<site>:<caller>".
begin;
select * from no_plan();

create function pg_temp.h(x text) returns text language sql as $$ select encode(sha256(x::bytea), 'hex') $$;
create function pg_temp.key(site text, caller text) returns text language sql as $$
  select pg_temp.h(site) || ':' || pg_temp.h(caller) $$;
create function pg_temp.wrong(site text, caller text, n int) returns void language sql as $$
  select app.pairing_failed(pg_temp.key(site, caller)) from generate_series(1, n) $$;

delete from public.device_pairing_failure;

-- a neighbour's five wrong codes hold back the neighbour, not the restaurant
select pg_temp.wrong('site1', 'neighbour', 5);
select is(app.pairing_wait(pg_temp.key('site1', 'neighbour')), 600, 'the caller that made five waits');
select is(app.pairing_wait(pg_temp.key('site1', 'restaurant')), 0, 'another /64 of the same /48 may try');
select is(app.pairing_wait(pg_temp.key('site2', 'neighbour')), 0, 'the same caller key under another site is another caller');

-- a pairing forgives its own caller and nobody else
select app.pairing_succeeded(pg_temp.key('site1', 'neighbour'));
select is(app.pairing_wait(pg_temp.key('site1', 'neighbour')), 0, 'a pairing gives its caller a fresh budget');
select is((select count(*) from public.device_pairing_failure where site = pg_temp.h('site1')), 5::bigint,
          'but the wrong codes stay in the site''s count');
select pg_temp.wrong('site1', 'other', 4);
select app.pairing_succeeded(pg_temp.key('site1', 'restaurant'));
select is((select count(*) from public.device_pairing_failure where site = pg_temp.h('site1') and forgiven_at is null), 4::bigint,
          'a pairing of one caller leaves the forgiveness of the others');

-- the site's ceiling: fifty in all, whoever made them, also for a caller with none
delete from public.device_pairing_failure;
select app.pairing_failed(pg_temp.key('site3', 'c' || n)) from generate_series(1, 49) n;
select is(app.pairing_wait(pg_temp.key('site3', 'fresh')), 0, 'forty-nine wrong codes in the site leave it open');
select app.pairing_failed(pg_temp.key('site3', 'c50'));
select is(app.pairing_wait(pg_temp.key('site3', 'fresh')), 600, 'the fiftieth holds back every caller of the site');
select is(app.pairing_wait(pg_temp.key('site3', 'fresh'), 5, '10 minutes', 200, 51), 0, 'the ceiling is a setting');
select is(app.pairing_wait(pg_temp.key('site4', 'fresh')), 0, 'another site is not held back');
-- forgiven wrong codes still count for the ceiling: pairing in between cannot reset it
select app.pairing_succeeded(pg_temp.key('site3', 'c' || n)) from generate_series(1, 50) n;
select is(app.pairing_wait(pg_temp.key('site3', 'fresh')), 600, 'pairings of every caller do not reopen the site');
-- the ceiling clears as the oldest leave the window
update public.device_pairing_failure set failed_at = now() - interval '9 minutes 30 seconds'
  where address = pg_temp.h('c1');
select is(app.pairing_wait(pg_temp.key('site3', 'fresh')), 30, 'it is free when the oldest has left');

-- one key: its site is itself, with five
delete from public.device_pairing_failure;
select app.pairing_failed(pg_temp.h('v4')) from generate_series(1, 5) n;
select is(app.pairing_wait(pg_temp.h('v4')), 600, 'a caller with no site waits after five');
select app.pairing_succeeded(pg_temp.h('v4'));
select is(app.pairing_wait(pg_temp.h('v4')), 600, 'and a pairing does not reopen it');

-- a malformed key is refused, never counted as a caller of its own
select throws_ok($$select app.pairing_wait('203.0.113.7')$$, '22023', null, 'a plain address is refused');
select throws_ok($$select app.pairing_failed(pg_temp.h('a') || ':x')$$, '22023', null, 'so is a key with a bad second part');

-- the functions run as the backend's role, so the one that splits keys is granted to it too, and to no one else
select is(has_function_privilege('service_role', 'app.pairing_keys(text)', 'execute'), true, 'pairing_keys is the backend''s');
select is(has_function_privilege('authenticated', 'app.pairing_keys(text)', 'execute'), false, 'and not a signed-in user''s');
select is(has_function_privilege('service_role', 'app.pairing_wait(text,int,interval,int,int)', 'execute'), true, 'pairing_wait is the backend''s');

select * from finish();
rollback;
