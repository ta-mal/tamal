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

-- the ceiling for everyone weighs a site at most five wrong codes (a /48 is not worth fifty addresses)
delete from public.device_pairing_failure;
select app.pairing_failed(pg_temp.key('big' || s, 'c' || n)) from generate_series(1, 5) s, generate_series(1, 50) n;
select is((select count(*) from public.device_pairing_failure), 250::bigint, 'five sites made fifty wrong codes each');
select is(app.pairing_wait(pg_temp.key('small', 'c1')), 0, 'a site with none may try');
select app.pairing_failed(pg_temp.key('small', 'c1'));
select is(app.pairing_wait(pg_temp.key('small', 'c1')), 0, 'and one wrong code holds nobody back: 250 raw, but only 25 count');

-- the flood rule: a full ceiling holds a site that already has five wrong codes to five
delete from public.device_pairing_failure;
select app.pairing_failed(pg_temp.h('v4-' || n)) from generate_series(1, 40) n, generate_series(1, 5) m;
select pg_temp.wrong('busy', 'o' || n, 1) from generate_series(1, 4) n;
select is(app.pairing_wait(pg_temp.key('busy', 'fresh')), 0, 'a full ceiling still lets a clean caller of a site with four wrong codes try');
select pg_temp.wrong('busy', 'o5', 1);
select ok(app.pairing_wait(pg_temp.key('busy', 'fresh')) between 1 and 600, 'with five it waits: a /48 gets at most five tries from the flood rule (one address gets one)');

-- the waits under a full ceiling when a site has more than five wrong codes
delete from public.device_pairing_failure;
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.h('v4-' || n), now() - interval '5 minutes' from generate_series(1, 40) n, generate_series(1, 5) m;
insert into public.device_pairing_failure (address, site, failed_at)
  select pg_temp.h('o' || n), pg_temp.h('bigsite'), now() - interval '9 minutes' from generate_series(1, 5) n;
insert into public.device_pairing_failure (address, site, failed_at)
  values (pg_temp.h('one'), pg_temp.h('bigsite'), now() - interval '1 minute');
select ok(app.pairing_wait(pg_temp.key('bigsite', 'fresh')) between 58 and 60, 'a clean caller waits until the site is below five: its oldest leaves in a minute');
select ok(app.pairing_wait(pg_temp.key('bigsite', 'one')) between 298 and 300, 'a caller with one wrong code waits for the ceiling to clear (five minutes), which comes before its own');
-- the ceiling clears before the site does: a clean caller waits for the ceiling
delete from public.device_pairing_failure;
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.h('v4-' || n), now() - interval '9 minutes' from generate_series(1, 40) n, generate_series(1, 5) m;
insert into public.device_pairing_failure (address, site, failed_at)
  select pg_temp.h('o' || n), pg_temp.h('bigsite'), now() - interval '1 minute' from generate_series(1, 6) n;
select ok(app.pairing_wait(pg_temp.key('bigsite', 'fresh')) between 58 and 60, 'a clean caller waits for the ceiling (one minute), not for its site (nine)');
-- a caller whose own wrong codes are old, in a site with newer ones, waits until the site is below five
delete from public.device_pairing_failure;
insert into public.device_pairing_failure (address, failed_at)
  select pg_temp.h('v4-' || n), now() - interval '1 minute' from generate_series(1, 40) n, generate_series(1, 5) m;
insert into public.device_pairing_failure (address, site, failed_at)
  select pg_temp.h('o' || n), pg_temp.h('bigsite'), now() - interval '2 minutes' from generate_series(1, 5) n;
insert into public.device_pairing_failure (address, site, failed_at)
  values (pg_temp.h('one'), pg_temp.h('bigsite'), now() - interval '9 minutes 30 seconds');
select ok(app.pairing_wait(pg_temp.key('bigsite', 'one')) between 478 and 480, 'a caller whose own wrong code leaves in 30 seconds still waits for the site to drop below five (eight minutes)');
select is(app.pairing_wait(pg_temp.key('quiet', 'fresh')), 0, 'a clean caller of a quiet site still may');

-- a held-back caller waits for the later of its site's wait and its own
delete from public.device_pairing_failure;
insert into public.device_pairing_failure (address, site, failed_at)
  select pg_temp.h('o' || n), pg_temp.h('late'), now() - interval '9 minutes' from generate_series(1, 45) n;
insert into public.device_pairing_failure (address, site, failed_at)
  select pg_temp.h('mine'), pg_temp.h('late'), now() - interval '1 minute' from generate_series(1, 5) n;
select ok(app.pairing_wait(pg_temp.key('late', 'mine')) between 538 and 540, 'its own five clear after the site does: it waits for them');

-- a malformed key is refused, never counted as a caller of its own
select throws_ok($$select app.pairing_wait('203.0.113.7')$$, '22023', null, 'a plain address is refused');
select throws_ok($$select app.pairing_wait(null)$$, '22023', null, 'and so is no key');
select throws_ok($$select app.pairing_failed(pg_temp.h('a') || ':x')$$, '22023', null, 'so is a key with a bad second part');

-- the functions run as the backend's role, so the one that splits keys is granted to it too, and to no one else
select is(has_function_privilege('service_role', 'app.pairing_keys(text)', 'execute'), true, 'pairing_keys is the backend''s');
select is(has_function_privilege('authenticated', 'app.pairing_keys(text)', 'execute'), false, 'and not a signed-in user''s');
select is(has_function_privilege('service_role', 'app.pairing_wait(text,int,interval,int,int)', 'execute'), true, 'pairing_wait is the backend''s');

select * from finish();
rollback;
