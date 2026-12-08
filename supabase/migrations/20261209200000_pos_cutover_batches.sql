-- TM-314: moving a location's Tamal start date re-counts the days it moves in short chunks.
--
-- app.pos_sales_set_cutover re-projected every stored order of the days a move hands from SR to
-- POS or back, in the date change's own transaction, under the location's sync lock: the
-- location's pushes waited for all of it, and a move that would read more than 2,000 orders was
-- refused (`too_many_orders`). Now:
--
-- 1. The date change commits on its own, with its audit row, and records what is left to re-count
--    in public.pos_sales_cutover_pending: one row per location, the days to re-count and how far
--    the re-count got (the last order done, in business date and id order). A second move while
--    one is pending widens the row to both ranges and starts the re-count over (re-projecting an
--    order already done writes nothing). No move is refused for its size any more.
-- 2. The backend re-counts the row in chunks of one transaction each, as the hourly job heals a
--    day (#352): each chunk tries the location's cut-over lock, lists its next orders after the
--    cursor (app.pos_sales_pending_orders), re-projects them under the sync lock for at most about
--    0.25 s, and moves the cursor (app.pos_sales_pending_advance), which deletes the row once no
--    order is left. mermia_api.pos.sales_approvals.set_cutover runs the chunks right after the
--    commit; the hourly job finishes any row a crash or a failed chunk left.
-- 3. While a row is pending, half done is safe:
--    - SR and POS never both count a day: a day the move hands to POS had no applied SR batch
--      (the move is refused otherwise), and a day it hands back to SR takes no SR batch until its
--      re-count is done (the SR guard below; the loader says so up front, `period.cutover_pending`).
--    - The re-count goes in business date order, so the days before the cursor's are all on the
--      new date, the days after it all on the old one, and only the cursor's own day is part way.
--    - The reconcile (app.pos_sales_gaps) lists every order still to re-count as
--      `cut-over pending` instead of its old reason.
-- 4. Lock order stays as 20261209090000_pos_sales_cutover_lock.sql states it: a slice's lock, then
--    the cut-over lock, then sync counters. The pending row is written only under the location's
--    cut-over lock (the date change holds it, a chunk tries it first), so its row lock closes no
--    cycle.
-- 5. #375: app.pos_lock_sync_once locks the location's counter row with SELECT ... FOR UPDATE
--    instead of comparing the row's 32-bit xmin with this transaction's id (which a row untouched
--    for 2^32 transactions could match by wraparound). A row lock this transaction already holds
--    is taken again without a wait and without a new row version, so it stays once per
--    transaction; a push's app.lock_sync (an upsert) waits for it as it waited for the old upsert.

-- 1. What is left to re-count ---------------------------------------------------------------------

create table public.pos_sales_cutover_pending (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  from_date date not null,
  to_date date not null,
  done_date date,
  done_order uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  check (from_date <= to_date),
  check ((done_date is null) = (done_order is null))
);
comment on column public.pos_sales_cutover_pending.done_date is
  'With done_order: the last order re-counted, in business date and id order; null: none yet.';
select app.finish_table('public.pos_sales_cutover_pending', 'backend');
revoke truncate, trigger on public.pos_sales_cutover_pending from service_role;

-- A chunk lists a location's orders after its cursor, in business date and id order.
create index pos_order_day_id_idx on public.pos_order (tenant_id, location_id, business_date, id);

-- 2. The date change: committed alone, with a pending row --------------------------------------
-- The same checks, refusals, locks and audit rows as 20261209090000_pos_sales_cutover_lock.sql
-- section 2, without the order count (`too_many_orders`) and with the pending row. Its fifth
-- argument is gone, so the old signature is dropped.
drop function app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer);
create function app.pos_sales_set_cutover(
  p_tenant_id uuid, p_location_id uuid, p_cutover date, p_user_id uuid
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
  q record;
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
  -- The POS tickets of the days that go back to SR, which the re-count removes.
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
  -- What is left to re-count: these days, or these and a pending move's, from the start. A date
  -- set past the location's business tomorrow moves no day that has orders to re-count.
  if lo <= hi then
    insert into public.pos_sales_cutover_pending as p (tenant_id, location_id, from_date, to_date)
    values (p_tenant_id, p_location_id, lo, hi)
    on conflict (tenant_id, location_id) do update
      set from_date = least(p.from_date, excluded.from_date), to_date = greatest(p.to_date, excluded.to_date),
          done_date = null, done_order = null;
  end if;
  select p.from_date, p.to_date into q from public.pos_sales_cutover_pending p
  where p.tenant_id = p_tenant_id and p.location_id = p_location_id;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.cutover_set', 'location', p_location_id,
          jsonb_build_object('cutover_date', was),
          jsonb_build_object('cutover_date', p_cutover, 'tickets_removed', removed.tickets,
                             'total_removed', removed.total));
  return jsonb_build_object('code', 'set', 'before', was, 'after', p_cutover, 'from', lo, 'to', hi,
                            'pending_from', q.from_date, 'pending_to', q.to_date);
end
$$;

-- 3. The chunks ----------------------------------------------------------------------------------

-- The next orders to re-count, at most p_limit, in business date and id order. No lock: the caller
-- holds the location's cut-over lock, so the pending row cannot change under it, and the
-- re-project takes the sync lock.
create function app.pos_sales_pending_orders(p_tenant_id uuid, p_location_id uuid, p_limit integer)
returns table (id uuid, business_date date)
language sql stable security definer set search_path = ''
as $$
  select o.id, o.business_date
  from public.pos_sales_cutover_pending q
  join public.pos_order o on o.tenant_id = q.tenant_id and o.location_id = q.location_id
   and o.business_date between q.from_date and q.to_date
   and (q.done_date is null or (o.business_date, o.id) > (q.done_date, q.done_order))
  where q.tenant_id = p_tenant_id and q.location_id = p_location_id
  order by o.business_date, o.id
  limit greatest(p_limit, 0)
$$;

-- Moves the cursor to the last order a chunk re-counted (none: null), in the chunk's transaction.
-- `done` (and the row is deleted) when no order of the range is left after it, `more` when some
-- are, `none` when the location has no pending row.
create function app.pos_sales_pending_advance(p_tenant_id uuid, p_location_id uuid, p_date date, p_order uuid)
returns text
language plpgsql security definer set search_path = ''
as $$
declare
  q public.pos_sales_cutover_pending;
begin
  if (p_date is null) <> (p_order is null) then
    raise exception 'pos cut-over: a cursor needs both a date and an order' using errcode = '22023';
  end if;
  select * into q from public.pos_sales_cutover_pending p
  where p.tenant_id = p_tenant_id and p.location_id = p_location_id
  for update;
  if not found then
    return 'none';
  end if;
  if p_date is not null then
    update public.pos_sales_cutover_pending p set done_date = p_date, done_order = p_order
    where p.id = q.id
    returning * into q;
  end if;
  if exists (select 1 from public.pos_order o
             where o.tenant_id = p_tenant_id and o.location_id = p_location_id
               and o.business_date between q.from_date and q.to_date
               and (q.done_date is null or (o.business_date, o.id) > (q.done_date, q.done_order))) then
    return 'more';
  end if;
  delete from public.pos_sales_cutover_pending p where p.id = q.id;
  return 'done';
end
$$;

-- The locations of a tenant with a pending re-count (the hourly job finishes them).
create function app.pos_sales_pending_locations(p_tenant_id uuid)
returns setof uuid
language sql stable security definer set search_path = ''
as $$
  select q.location_id from public.pos_sales_cutover_pending q
  where q.tenant_id = p_tenant_id order by q.location_id
$$;

-- 4. The SR guard: no SR batch of a day still being re-counted --------------------------------------
-- As in 20261209090000_pos_sales_cutover_lock.sql section 3, plus: a batch whose days meet a
-- pending re-count waits for it. A day handed back to SR still has POS facts until its re-count
-- is done; both would count.
create or replace function app.pos_sales_sr_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cut date;
  q record;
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
  select p.from_date, p.to_date into q from public.pos_sales_cutover_pending p
  where p.tenant_id = new.tenant_id and p.location_id = new.location_id
    and p.from_date <= split_part(new.slice_key, ':', 4)::date
    and p.to_date >= split_part(new.slice_key, ':', 3)::date;
  if found then
    raise exception 'batch % covers days from % to %, whose POS sales are still being re-counted after a move of the location''s Tamal start date; apply it once the re-count is done', new.id, q.from_date, q.to_date
      using errcode = '55000';
  end if;
  return new;
end
$$;

-- 5. The reconcile lists the orders still to re-count --------------------------------------------
-- As in 20261208220200_pos_gap_acknowledge.sql, plus: an order on a pending day after the cursor
-- is listed as `cut-over pending` (its gap and ticket are the old date's until its re-count),
-- unless it is open with no ticket and no gap (nothing to re-count).
create or replace function app.pos_sales_gaps(
  p_tenant_id uuid, p_location_id uuid default null, p_from date default null, p_to date default null
) returns table (order_id uuid, location_id uuid, business_date date, reason text, detail text, change_seq bigint)
language sql stable security definer set search_path = ''
as $$
  select x.id, x.location_id, x.business_date,
         case when x.pending then 'cut-over pending'
              else coalesce(x.reason, case when x.ticket_status is null then 'missing' else 'stale' end) end,
         case when x.pending then 'the location''s Tamal start date moved; this order is re-counted shortly'
              else coalesce(x.detail, case when x.ticket_status is null then 'a closed or cancelled order has no ticket'
                                           else 'the ticket does not say what its order says' end) end,
         x.change_seq
  from (
    select o.id, o.location_id, o.business_date, o.status, o.change_seq,
           o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id) as emptied,
           s.status as ticket_status, g.reason, g.detail,
           g.reason = 'merged_away' and g.acknowledged_seq is not distinct from o.change_seq as acknowledged,
           q.id is not null and (o.status <> 'open' or s.status is not null or g.reason is not null) as pending
    from public.pos_order o
    left join public.sale_ticket s on s.tenant_id = o.tenant_id and s.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id)
    left join public.pos_sales_gap g on g.tenant_id = o.tenant_id and g.order_id = o.id
    left join public.pos_sales_cutover_pending q
      on q.tenant_id = o.tenant_id and q.location_id = o.location_id
     and o.business_date between q.from_date and q.to_date
     and (q.done_date is null or (o.business_date, o.id) > (q.done_date, q.done_order))
    where o.tenant_id = p_tenant_id and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
  ) x
  where x.pending
     or (not coalesce(x.acknowledged, false)
         and (x.reason is not null
              or (x.ticket_status is null and not x.emptied and x.status <> 'open')
              or (x.ticket_status is not null
                  and (x.emptied or x.status = 'open' or (x.status = 'closed') <> (x.ticket_status = 'paid')))))
  order by x.business_date, x.id
$$;

-- 6. #375: the once-a-transaction sync lock without xmin -----------------------------------------
create or replace function app.pos_lock_sync_once(p_tenant_id uuid, p_location_id uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  perform 1 from public.sync_counter c
  where c.tenant_id = p_tenant_id and c.location_id = p_location_id
  for update;
  if not found then
    perform app.lock_sync(p_tenant_id, p_location_id);  -- the location's first: the upsert makes it
  end if;
end
$$;

-- 7. Who may run what -----------------------------------------------------------------------------
revoke all on function
  app.pos_sales_set_cutover(uuid, uuid, date, uuid),
  app.pos_sales_pending_orders(uuid, uuid, integer),
  app.pos_sales_pending_advance(uuid, uuid, date, uuid),
  app.pos_sales_pending_locations(uuid)
  from public;
grant execute on function
  app.pos_sales_set_cutover(uuid, uuid, date, uuid),
  app.pos_sales_pending_orders(uuid, uuid, integer),
  app.pos_sales_pending_advance(uuid, uuid, date, uuid),
  app.pos_sales_pending_locations(uuid)
  to service_role;
