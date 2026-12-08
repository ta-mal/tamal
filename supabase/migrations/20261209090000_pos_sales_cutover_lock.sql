-- TM-316 and TM-313: a location's cut-over date has its own lock.
--
-- The SR guard (app.pos_sales_sr_guard, 20261208200000_pos_sales_facts.sql section 6) took the
-- location's sync counter, the lock app.pos_sales_set_cutover held while it checked the SR batches
-- and wrote the date. An SR import that also writes the catalog (a new menu item or category) then
-- held location X's counter, and at its commit the deferred app.record_catalog_change locks every
-- location's counter of the tenant in id order. A concurrent catalog write of the same tenant that
-- had locked location A (before X) waited for X while the import waited for A: Postgres aborted
-- one with 40P01 (issue #316, with two or more locations). The comment above the guard ("no two
-- wait on each other") was not true. That migration is merged, so its `-- TODO: #316` stays
-- there; this file is where it is done.
--
-- Now the date has a per-location advisory lock of its own ('pos_sales_cutover:<tenant>:<location>',
-- held to the end of the transaction):
-- - the guard takes it instead of the sync counter, so an SR apply never holds a counter before
--   its commit and cannot be in that cycle;
-- - app.pos_sales_set_cutover takes it, then the sync counter as before (a push reads the date
--   under the counter while it projects; the re-project of the moved days runs under both);
-- - the hourly re-project (mermia_api.pos.reproject_job, TM-313) tries it before each
--   location-day (app.pos_sales_try_cutover_lock) and skips the location for this run when a
--   date change holds it, instead of waiting for it.
-- Lock order, everywhere: a slice's advisory lock (the loader, app.apply_batch), then the cut-over
-- lock, then sync counters. Nothing takes the cut-over lock while it holds a counter, so no wait
-- on it closes a cycle with the counters.

-- 1. The lock ---------------------------------------------------------------------------------------

create function app.pos_sales_lock_cutover(p_tenant_id uuid, p_location_id uuid) returns void
language sql set search_path = ''
as $$
  select pg_advisory_xact_lock(hashtextextended('pos_sales_cutover:' || p_tenant_id::text || ':' || p_location_id::text, 0))
$$;

-- For the backend's re-project: true when it got the lock (held until its transaction ends),
-- false at once when a date change or an SR apply of the location holds it.
create function app.pos_sales_try_cutover_lock(p_tenant_id uuid, p_location_id uuid) returns boolean
language sql set search_path = ''
as $$
  select pg_try_advisory_xact_lock(hashtextextended('pos_sales_cutover:' || p_tenant_id::text || ':' || p_location_id::text, 0))
$$;

revoke all on function app.pos_sales_lock_cutover(uuid, uuid), app.pos_sales_try_cutover_lock(uuid, uuid)
  from public;
grant execute on function app.pos_sales_try_cutover_lock(uuid, uuid) to service_role;

-- 2. The date change takes it, then the sync counter ---------------------------------------------
-- The same function as in 20261208200000_pos_sales_facts.sql section 5b, with the cut-over lock
-- taken before the sync lock. Everything else is unchanged.
create or replace function app.pos_sales_set_cutover(
  p_tenant_id uuid, p_location_id uuid, p_cutover date, p_user_id uuid, p_max_orders integer
) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  why text;
  was date;
  lo date;
  hi date;
  n bigint;
  removed record;
  extra jsonb := '{}';
begin
  if not exists (select 1 from public.location l where l.tenant_id = p_tenant_id and l.id = p_location_id) then
    return jsonb_build_object('code', 'not_found');
  end if;
  why := app.pos_sales_approver(p_tenant_id, p_location_id, p_user_id);
  if why is null then
    perform app.pos_sales_lock_cutover(p_tenant_id, p_location_id);
    perform app.lock_sync(p_tenant_id, p_location_id);
    select c.cutover_date into was from public.pos_sales_cutover c
    where c.tenant_id = p_tenant_id and c.location_id = p_location_id;
    if was is not distinct from p_cutover then
      return jsonb_build_object('code', 'unchanged', 'before', was, 'after', was);
    end if;
    lo := least(was, p_cutover);
    hi := case when was is null or p_cutover is null then app.business_today(p_location_id) + 1
               else greatest(was, p_cutover) - 1 end;
    if p_cutover is not null and app.pos_sales_sr_from(p_tenant_id, p_location_id, p_cutover) then
      why := 'sr_sales_on_or_after';
    end if;
    if why is null and was is not null and (p_cutover is null or p_cutover > was) then
      select count(*) into n from public.pos_sales_gap g
      where g.tenant_id = p_tenant_id and g.location_id = p_location_id and g.reason like 'held: %'
        and g.business_date >= was and (p_cutover is null or g.business_date < p_cutover);
      if n > 0 then
        why := 'held_orders';
        extra := jsonb_build_object('held_orders', n);
      end if;
    end if;
    if why is null then
      select count(*) into n from public.pos_order o
      where o.tenant_id = p_tenant_id and o.location_id = p_location_id and o.business_date between lo and hi;
      if n > p_max_orders then
        why := 'too_many_orders';
        extra := jsonb_build_object('orders', n, 'max_orders', p_max_orders);
      end if;
    end if;
  end if;
  if why = 'not_member' then
    return jsonb_build_object('code', 'not_found');
  elsif why is not null then
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, after)
    values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.cutover_refused', 'location', p_location_id,
            jsonb_build_object('reason', why, 'cutover_date', p_cutover) || extra);
    return jsonb_build_object('code', case when why in ('role', 'location') then 'forbidden' else why end,
                              'reason', why) || extra;
  end if;
  -- The POS tickets of the days that go back to SR, which the re-project removes.
  select count(*) as tickets, coalesce(sum(s.total) filter (where s.status = 'paid'), 0) as total into removed
  from public.sale_ticket s join public.source o on o.tenant_id = s.tenant_id and o.id = s.source_id and o.kind = 'mermia_pos'
  where s.tenant_id = p_tenant_id and s.location_id = p_location_id and was is not null
    and s.business_date >= was and (p_cutover is null or s.business_date < p_cutover);
  if p_cutover is null then
    delete from public.pos_sales_cutover c where c.tenant_id = p_tenant_id and c.location_id = p_location_id;
  else
    insert into public.pos_sales_cutover as c (tenant_id, location_id, cutover_date, set_by)
    values (p_tenant_id, p_location_id, p_cutover, p_user_id)
    on conflict (tenant_id, location_id) do update set cutover_date = excluded.cutover_date, set_by = excluded.set_by;
  end if;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.cutover_set', 'location', p_location_id,
          jsonb_build_object('cutover_date', was),
          jsonb_build_object('cutover_date', p_cutover, 'tickets_removed', removed.tickets,
                             'total_removed', removed.total));
  return jsonb_build_object('code', 'set', 'before', was, 'after', p_cutover, 'from', lo, 'to', hi);
end
$$;

-- 3. The SR guard takes it instead of the sync counter -------------------------------------------
-- From a location's cut-over date on its sales come from Tamal: no SR batch of those days becomes
-- applied, whether the loader applies it, a manager approves one that waited for review, or a
-- rollback restores an older one. The loader refuses such a report up front
-- (mermia_api.ingestion.loader, `period.after_cutover`); this catches what was staged before the
-- date was set, and an apply racing a date change: both take the location's cut-over lock, so
-- each sees the other's commit (security review N5, skeptic N3). The loader's own early check
-- reads without the lock; this one decides. It no longer takes the sync counter, so a push of
-- the location never waits for an SR apply, and an import that also writes the catalog holds no
-- counter until its commit locks them all in id order (TM-316).
-- SECURITY DEFINER: whoever applies a batch may take the lock.
create or replace function app.pos_sales_sr_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cut date;
begin
  if new.slice_key is null or new.slice_key !~ '^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$' then
    return new;
  end if;
  perform app.pos_sales_lock_cutover(new.tenant_id, new.location_id);
  select c.cutover_date into cut from public.pos_sales_cutover c
  where c.tenant_id = new.tenant_id and c.location_id = new.location_id;
  if cut is not null and split_part(new.slice_key, ':', 4)::date >= cut then
    raise exception 'batch % covers days on or after %, the location''s cut-over date: its sales come from Tamal, not SR', new.id, cut
      using errcode = '55000';
  end if;
  return new;
end
$$;
