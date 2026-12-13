-- #349 round 4: who took part in a cash shift is never lost.
--
-- Under `ownerdate` (mermia_api.pos.sales_rules) a manager may not clear a held shift they took
-- part in. "Took part" was read from the stored values only: the kept opening and close, each
-- tablet's first and latest value (`received`) and the standing recount (`recount`). A shared
-- tablet's next value pushes its previous latest out of `received` (#362), so a manager whose
-- close was evicted that way was no longer named, and could clear the hold: the rule failed open.
--
-- 1. pos_shift.took_part: every staff id any write of the shift named (the opener and closer, the
--    person of each opening and close in `received`, the standing recount's), recorded by the
--    trigger below on every insert and update: an opening, a close, a recount, a clearance.
--    Append-only: the trigger keeps the old ids and adds the new ones, and it ignores what the
--    writer sent. guard_fact_update (named before it, so it runs first) refuses any write that
--    sets either column.
-- 2. Bounded: at most 64 ids, kept in the order first seen. A shift that would name more keeps the
--    first 64 and sets took_part_overflow for good: who took part can no longer be known, so only
--    an owner or admin clears it (sales_rules reads it as `identity_unverified`).
-- Existing shifts: each is written once, so the trigger records the people it names today. A
-- value already pushed out of `received` before this migration is not recorded: it was not kept.
alter table public.pos_shift
  add column took_part uuid[] not null default '{}',
  add column took_part_overflow boolean not null default false,
  add constraint pos_shift_took_part_bound check (cardinality(took_part) <= 64);

create function app.pos_shift_took_part() returns trigger
language plpgsql set search_path = ''
as $$
declare
  had uuid[] := '{}';
  over boolean := false;
  added uuid[];
begin
  if tg_op = 'UPDATE' then
    had := old.took_part;
    over := old.took_part_overflow;
  end if;
  -- A value that is not a uuid is outside the contract: the push never writes one, and a shift
  -- whose document can't be read is for an owner or admin anyway (sales_rules.why_own_shift).
  select coalesce(array_agg(x::uuid order by x::uuid), '{}') into added
  from (select new.opened_by::text as x
        union select new.closed_by::text
        union select r -> 'opening' ->> 'opened_by' from jsonb_array_elements(new.received) r
        union select r -> 'close' ->> 'by' from jsonb_array_elements(new.received) r
        union select new.recount -> 'close' ->> 'by') v
  where x ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    and not (x::uuid = any (had));
  if cardinality(had) + cardinality(added) > 64 then
    over := true;
    added := added[1 : 64 - cardinality(had)];
  end if;
  new.took_part := had || added;
  new.took_part_overflow := over;
  return new;
end
$$;
revoke all on function app.pos_shift_took_part() from public;

create trigger took_part before insert or update on public.pos_shift
  for each row execute function app.pos_shift_took_part();

-- Record who the existing shifts name (the trigger fills both columns; each shift takes a new
-- sync number, as any write does).
update public.pos_shift set took_part = took_part;
