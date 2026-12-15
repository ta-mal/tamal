-- #949 (follow-up of #843): wrong pairing codes get two budgets, and a pairing no longer erases
-- the shared one.
--
-- #843 counted an IPv6 caller per /48 so that rotating through the /64s of one site could not
-- give a fresh budget of five each time. Two weaknesses came with it: a neighbour in the same /48
-- (an ISP may hand one /48 to many customers) could spend the five wrong codes and keep a
-- restaurant from pairing, and any successful pairing deleted the whole /48's count.
--
-- Now an address key (`p_address`) names up to two things:
--   - "<site>"          one key: an IPv4 address, or a caller with no site above it;
--   - "<site>:<caller>" two keys, 64 hex characters each: the IPv6 /48 and the /64 inside it.
-- The caller has `p_max` (5) wrong codes in `p_window` (10 minutes); the site has `p_site_max`
-- (50) in all, whoever made them. A key with one part is both: its site ceiling is `p_max`, so
-- nothing is looser than before for it. A site with `p_site_max` wrong codes holds back every
-- caller of the site, also with a right code, so rotating through the /64s stops at fifty
-- guesses in ten minutes (a code lives five minutes and has 40 bits), not at five.
-- A pairing never deletes a wrong code. It sets `forgiven_at` on the caller's own, which then
-- leave the caller's budget but stay in the site's count: pairing one's own code (anyone with an
-- account can make one) cannot reset what a site has used. Rows older than a day are still
-- dropped when a new one is written.
-- The ceiling for all addresses together (`p_global_max`, 200) counts at most `p_max` wrong codes
-- of each site, so one /48 weighs what one address did and filling it still takes about forty
-- networks; while it is full, a clean caller of a site that already has `p_max` wrong codes waits
-- as the site would with one key, so a /48 gets at most `p_max` guesses a window from the flood
-- rule (one address gets one).
-- A held-back caller waits for the later of its site's and its own wait.
-- Wrong codes are never keyed by the code tried: a guesser sends a different code each time, and
-- a reply that changed with the code would tell whether it exists.

alter table public.device_pairing_failure
  add column site text check (site ~ '^[0-9a-f]{64}$'),
  add column forgiven_at timestamptz;
comment on column public.device_pairing_failure.site is
  'Keyed hash of the IPv6 /48 the address is in; null: the address is its own site (IPv4, and rows from before #949).';
select app.add_text_checks('public.device_pairing_failure');
create index device_pairing_failure_site_idx
  on public.device_pairing_failure ((coalesce(site, address)), failed_at);

-- the two keys of an address key; anything else is refused (22023), never counted as one
create function app.pairing_keys(p_address text, out site text, out caller text)
language plpgsql immutable set search_path = ''
as $$
begin
  if p_address is null or p_address !~ '^[0-9a-f]{64}(:[0-9a-f]{64})?$' then
    raise exception 'a pairing address is one or two keyed hashes' using errcode = '22023';
  end if;
  site := split_part(p_address, ':', 1);
  caller := coalesce(nullif(split_part(p_address, ':', 2), ''), site);
end
$$;
revoke all on function app.pairing_keys(text) from public;
grant execute on function app.pairing_keys(text) to service_role;

drop function app.pairing_wait(text, int, interval, int);
create function app.pairing_wait(
  p_address text, p_max int default 5, p_window interval default '10 minutes',
  p_global_max int default 200, p_site_max int default 50
) returns int
language plpgsql set search_path = ''
as $$
declare
  since constant timestamptz := now() - p_window;
  k record;
  site_max int;
  at_site int;
  site_clears timestamptz;
  site_wait int := 0;
  own_wait int := 0;
  mine int;
  my_oldest timestamptz;
  my_newest timestamptz;
  everyone int;
  clears_at timestamptz;
begin
  select * into k from app.pairing_keys(p_address);
  -- the site's lock first (it serialises every caller of the site, so the counts below cannot be
  -- passed in parallel), the ceiling's lock last: always in this order
  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing/' || k.site, 0));
  site_max := case when k.caller = k.site then p_max else p_site_max end;
  select count(*) into at_site
  from public.device_pairing_failure f where coalesce(f.site, f.address) = k.site and f.failed_at > since;
  if at_site >= site_max then
    -- the site is free again when enough of its oldest have left the window
    select f.failed_at into site_clears from public.device_pairing_failure f
    where coalesce(f.site, f.address) = k.site and f.failed_at > since
    order by f.failed_at offset at_site - site_max limit 1;
    site_wait := greatest(1, ceil(extract(epoch from site_clears + p_window - now()))::int);
  end if;

  select count(*), min(f.failed_at), max(f.failed_at) into mine, my_oldest, my_newest
  from public.device_pairing_failure f
  where f.address = k.caller and coalesce(f.site, f.address) = k.site
    and f.forgiven_at is null and f.failed_at > since;
  if mine >= p_max then
    own_wait := greatest(1, ceil(extract(epoch from my_oldest + p_window - now()))::int);
  end if;
  if site_wait > 0 or own_wait > 0 then
    return greatest(site_wait, own_wait);
  end if;
  -- a clean caller of a site with few wrong codes always may try, flood or not
  if mine = 0 and at_site < p_max then
    return 0;
  end if;

  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing-ceiling', 0));
  -- each site weighs at most p_max wrong codes (its newest) for the ceiling
  with counted as (
    select f.failed_at from (
      select g.failed_at,
             row_number() over (partition by coalesce(g.site, g.address) order by g.failed_at desc) rn
      from public.device_pairing_failure g where g.failed_at > since
    ) f where f.rn <= p_max
  )
  select count(*), (array_agg(c.failed_at order by c.failed_at))[greatest(count(*) - p_global_max + 1, 1)]
  into everyone, clears_at from counted c;
  if everyone < p_global_max then
    return 0;
  end if;
  -- the ceiling is full: a site with p_max wrong codes or more is held to fewer than p_max until
  -- enough of its oldest leave the window (site_clears), or the ceiling clears (clears_at)
  if at_site >= p_max then
    select f.failed_at into site_clears from public.device_pairing_failure f
    where coalesce(f.site, f.address) = k.site and f.failed_at > since
    order by f.failed_at offset at_site - p_max limit 1;
  end if;
  if mine = 0 then
    return greatest(1, ceil(extract(epoch from least(site_clears, clears_at) + p_window - now()))::int);
  end if;
  -- a caller with wrong codes of its own waits until they have left too, and the site is below p_max
  return greatest(1, ceil(extract(epoch from
    least(clears_at, greatest(my_newest, coalesce(site_clears, my_newest))) + p_window - now()))::int);
end
$$;
revoke all on function app.pairing_wait(text, int, interval, int, int) from public;
grant execute on function app.pairing_wait(text, int, interval, int, int) to service_role;

create or replace function app.pairing_failed(p_address text) returns void
language plpgsql set search_path = ''
as $$
declare
  k record;
begin
  select * into k from app.pairing_keys(p_address);
  delete from public.device_pairing_failure where failed_at < now() - interval '1 day';
  insert into public.device_pairing_failure (address, site)
  values (k.caller, nullif(k.site, k.caller));
end
$$;

-- A right code: this caller's own wrong ones stop counting against its own budget. They stay in
-- the site's count (and, for a caller with no site above it, in its only count).
create or replace function app.pairing_succeeded(p_address text) returns void
language plpgsql set search_path = ''
as $$
declare
  k record;
begin
  select * into k from app.pairing_keys(p_address);
  update public.device_pairing_failure set forgiven_at = now()
  where address = k.caller and coalesce(site, address) = k.site and forgiven_at is null;
end
$$;
