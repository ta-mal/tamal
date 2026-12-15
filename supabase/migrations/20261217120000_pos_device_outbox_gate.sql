-- TM-904: the guest checkout's freshness gate (contract section 9) never calls a device fresh
-- while a push of it is in flight, nor after one that landed since its last report.
--
-- 1. app.pos_push_begin now holds the device's row `for no key update` (was `for share`) and sets
--    `outbox_reported_at = null` on it. The push already held the row until it commits; a pull's
--    report written meanwhile waits a second and gives up (a push waits up to 10 s for the
--    location's lock and runs up to 8 s), so the report before the push would stand, possibly
--    "empty" and recent, while the device sends a payment. Now the push's commit empties the
--    report: no report stored before a push stands after it, only one a pull took after it (the
--    API also empties it in a transaction of its own before the push, so a push that rolls
--    back does not bring it back). Pushes of one device never overlap (the API refuses the
--    second at once, TM-327; a push holding the row now makes a second one wait for it instead of
--    sharing it); an un-pairing or a rename still waits for the push, as before.
-- 2. app.pos_device_outbox_is_fresh: the gate's read. False while a push holds the row (it
--    skips a locked row, never waits), and false for a device that is not there, is un-paired,
--    reported no count or no time, reported something waiting, reported longer ago than the
--    window, or reported before the device was paired (paired again since). It takes the row `for share`, so a push or a pull's report that starts meanwhile
--    waits for the caller's transaction: the gate runs in a short one.
-- TODO: #871 the checkout calls the gate in its own short transaction, never across a call to
-- the payment provider (a held share lock makes the device's next push wait, then fail 55P03).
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
  update public.pos_device dv set outbox_reported_at = null where dv.id = p_device_id;
  perform app.lock_sync(d.tenant_id, d.location_id);
  return query select d.tenant_id, d.location_id, d.timezone, d.business_day_cutoff,
                      d.verifier_key_salt, d.verifier_key_version;
end
$$;

create function app.pos_device_outbox_is_fresh(p_device_id uuid, p_max_age interval)
returns boolean
language sql security definer set search_path = ''
as $$
  select coalesce((
    select dv.revoked_at is null
       and dv.outbox_count = 0
       and dv.outbox_reported_at is not null
       and dv.outbox_reported_at > dv.paired_at
       and dv.outbox_reported_at >= clock_timestamp() - p_max_age
    from public.pos_device dv
    where dv.id = p_device_id
    for share skip locked
  ), false)
$$;
revoke all on function app.pos_device_outbox_is_fresh(uuid, interval) from public, anon, authenticated;
grant execute on function app.pos_device_outbox_is_fresh(uuid, interval) to service_role;
