-- TM-911: follow-ups of the freshness gate (20261217120000_pos_device_outbox_gate.sql, #904).
-- `app.pos_device_outbox_is_fresh` is not touched. No stored state that read "not fresh" reads
-- "fresh" now, except that the first pull after a pairing again (item 2 of #911, in the API) now
-- stores its own real report at once instead of up to 20 s later.
--
-- 1. Corrections to the comments of that migration (it is merged: its text stays). A second push of
--    a device is refused at once (TM-327, `PushInFlight`), never made to wait; it is the un-pairing
--    or a rename that waits for a push. And `outbox_reported_at` is also null after a push began.
-- 2. app.pos_push_begin empties `outbox_reported_at` only when it is not null already: an update
--    that sets null on null still counts as a change of the row (it bumps `version`).
-- 3. app.pos_forget_outbox_report: the push's short transaction that empties the report before the
--    push runs, now one call (it was six round trips). When another push of the device holds the
--    push key (its own early write, or the push itself) it no longer returns without clearing: it
--    clears through a `skip locked` subselect, never waiting for a row that push holds (the running
--    push emptied the report when it began; an early write that is under way empties it). When it
--    is the only one, it waits up to a second for the row as before and raises 55P03 when an
--    un-pairing, a rename or the gate holds it: the push is then refused (503), never run with the
--    old report standing.
comment on column public.pos_device.outbox_reported_at is
  'When the server took the latest pull of this device (the clock of outbox_count); null when no pull was taken since the device last pushed. A value at or before paired_at belongs to an earlier pairing: pairing again does not clear it, and the gate does not accept it.';

create or replace function app.pos_push_begin(p_device_id uuid, p_token_hash text)
returns table (tenant_id uuid, location_id uuid, timezone text, business_day_cutoff time,
               verifier_key_salt bytea, verifier_key_version smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
begin
  perform pg_advisory_xact_lock_shared(hashtextextended('tamal/pair-device/' || p_device_id, 0));
  select dv.tenant_id, dv.location_id, dv.revoked_at, l.timezone, l.business_day_cutoff,
         dv.verifier_key_salt, dv.verifier_key_version
  into d
  from public.pos_device dv
  join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
  where dv.id = p_device_id and dv.token_hash = p_token_hash
  for no key update of dv;
  if not found then
    raise exception 'pos push: device % is not paired with this token', p_device_id using errcode = 'P0002';
  end if;
  if d.revoked_at is not null then
    raise exception 'pos push: device % was un-paired', p_device_id using errcode = '28000';
  end if;
  update public.pos_device dv set outbox_reported_at = null
  where dv.id = p_device_id and dv.outbox_reported_at is not null;
  perform app.lock_sync(d.tenant_id, d.location_id);
  return query select d.tenant_id, d.location_id, d.timezone, d.business_day_cutoff,
                      d.verifier_key_salt, d.verifier_key_version;
end
$$;

create function app.pos_forget_outbox_report(p_device_id uuid, p_token_hash text)
returns void
language plpgsql security definer set search_path = ''
as $$
begin
  if pg_try_advisory_xact_lock(hashtextextended('tamal/push-device/' || p_device_id, 0)) then
    set local lock_timeout = '1s';
    update public.pos_device dv set outbox_reported_at = null
    where dv.id = p_device_id and dv.token_hash = p_token_hash and dv.revoked_at is null
      and dv.outbox_reported_at is not null;
  else
    update public.pos_device dv set outbox_reported_at = null
    where dv.id in (
      select x.id from public.pos_device x
      where x.id = p_device_id and x.token_hash = p_token_hash and x.revoked_at is null
        and x.outbox_reported_at is not null
      for no key update skip locked);
  end if;
end
$$;
revoke all on function app.pos_forget_outbox_report(uuid, text) from public, anon, authenticated;
grant execute on function app.pos_forget_outbox_report(uuid, text) to service_role;
