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
--    cursor (app.pos_sales_pending_orders), re-projects them under the sync lock for about 0.25 s
--    (measured: at most 0.26 s, with the cursor's move and the commit), and moves the cursor
--    (app.pos_sales_pending_advance), which deletes the row once no order is left.
--    mermia_api.pos.sales_approvals.set_cutover runs the chunks right after the commit; the
--    hourly job finishes any row a crash or a failed chunk left.
-- 3. While a row is pending, half done is safe:
--    - SR and POS never both count a day: a day the move hands to POS had no applied SR batch
--      (the move is refused otherwise), and a day it hands back to SR takes no SR batch until its
--      re-count is done (the SR guard below; the loader says so up front, `period.cutover_pending`).
--    - The re-count goes in business date order, so the days before the cursor's are all on the
--      new date, the days after it all on the old one, and only the cursor's own day is part way.
--    - The reconcile (app.pos_sales_gaps) lists every order still to re-count as
--      `cut-over pending` instead of its old reason.
--    - The sales readers count no day of a pending row (section 8): its sales are left out and it
--      is a missing day (`missing_days`, coverage under 100 %), so a part-way day never reads as a
--      full one; a period with no other sales answers no_data saying its sales are being
--      re-counted.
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

-- 8. The sales readers count no day still being re-counted ----------------------------------------
-- While a location's row is pending, the re-count's current day is part way (some of its orders on
-- the new date, the rest on the old one), so no day of the row counts: app.sales_totals, the helper
-- every period reader calls (get_sales_summary, compare_periods, compare_locations and
-- app.metric_value, get_top_dishes, get_sales_breakdown, get_cancellations, get_food_cost_pct,
-- get_menu_engineering, get_data_status), leaves its sales out and owes it, so the readers add it
-- to `missing_days` and coverage, as a day with no data. The readers that sum their own rows (dish,
-- payment, cancellation and cost detail) keep the day and carry the same flag. A period whose only
-- sales are on such days answers no_data with the message 'the period''s sales are being
-- re-counted' (mermia_contracts.rpc.RECOUNTING_RPC_MESSAGE), and compare_locations names such a
-- location apart, so the agent never says there are no sales. The pending table is backend-only
-- and the readers run as the person (authenticated, no service role), so the days come from a
-- definer that checks the tenant and the locations itself.

-- The (location, day) pairs over [f, t] of the caller's tenant's pending rows, for locations the
-- caller sees; nothing for another tenant's location ids, nor without a person's claims.
create function app.sales_recounting_days(locs uuid[], f date, t date)
returns table (location_id uuid, day date)
language sql stable security definer set search_path = ''
as $$
  select q.location_id, greatest(q.from_date, f) + n
  from public.pos_sales_cutover_pending q
  cross join generate_series(0, least(q.to_date, t) - greatest(q.from_date, f)) n
  where q.tenant_id = app.current_tenant_id()
    and q.location_id = any (locs)
    and app.can_see_location(q.location_id)
    and q.from_date <= t and q.to_date >= f
$$;

-- The no_data answer of a period reader: says the sales are being re-counted when some day of the
-- period is, otherwise `message`.
create function app.sales_no_data(locs uuid[], f date, t date, message text) returns jsonb
language sql stable set search_path = ''
as $$
  select app.rpc_error('no_data',
    case when exists (select 1 from app.sales_recounting_days(locs, f, t))
         then 'the period''s sales are being re-counted' else message end,
    locs)
$$;

-- As 20261202090000_audit_fixes.sql, except: a day being re-counted adds no sales (`d`, `i`) and is
-- owed (`o`) when it has sales, even a closed weekday or today, so it is never covered.
create or replace function app.sales_totals(locs uuid[], f date, t date)
returns table (
  net_sales bigint, tickets bigint, guests bigint, discounts bigint, cancellations bigint,
  covered_days int, item_only_days int, expected_days int, expected_covered int
)
language sql stable set search_path = ''
as $$
  with p as (
    select r.location_id, r.day from app.sales_recounting_days(locs, f, t) r
  ), a as (
    select v.* from app.v_daily_sales v
    where v.location_id = any (locs) and v.business_date between f and t
  ), ia as (
    select r.location_id, r.day, sum(r.net) as net
    from app.item_rows(locs, f, t) r
    where not exists (select 1 from a where a.location_id = r.location_id and a.business_date = r.day)
    group by r.location_id, r.day
  ), d as (
    select a.* from a
    where not exists (select 1 from p where p.location_id = a.location_id and p.day = a.business_date)
  ), i as (
    select ia.* from ia
    where not exists (select 1 from p where p.location_id = ia.location_id and p.day = ia.day)
  ), o as (
    select o.location_id, o.day from app.open_location_days(locs, f, t) o
    union
    select p.location_id, p.day from p
    where exists (select 1 from a where a.location_id = p.location_id and a.business_date = p.day)
       or exists (select 1 from ia where ia.location_id = p.location_id and ia.day = p.day)
  )
  select
    (coalesce((select sum(d.net_sales) from d), 0) + coalesce((select sum(i.net) from i), 0))::bigint,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.tickets is null)
      then (select sum(d.tickets) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.guests is null)
      then (select sum(d.guests) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.discounts is null)
      then (select sum(d.discounts) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.cancellations_amount is null)
      then (select sum(d.cancellations_amount) from d)::bigint end,
    ((select count(*) from d) + (select count(*) from i))::int,
    (select count(*) from i)::int,
    (select count(*) from o)::int,
    ((select count(*) from d join o on o.location_id = d.location_id and o.day = d.business_date)
     + (select count(*) from i join o on o.location_id = i.location_id and o.day = i.day))::int
$$;

-- As 20261107140000_closed_weekdays.sql, plus the days being re-counted (those with sales; an open
-- day without sales is listed anyway).
create or replace function app.missing_business_days(locs uuid[], f date, t date)
returns jsonb
language sql stable security invoker set search_path = ''
as $$
  with p as (
    select r.location_id, r.day from app.sales_recounting_days(locs, f, t) r
  ), covered as (
    select v.location_id, v.business_date from app.v_daily_sales v
    where v.location_id = any (locs) and v.business_date between f and t
    union
    select v.location_id, v.business_date from app.v_item_sales_daily v
    where v.location_id = any (locs) and v.business_date between f and t
  ), owed as (
    select o.location_id, o.day from app.open_location_days(locs, f, t) o
    union
    select p.location_id, p.day from p
    join covered c on c.location_id = p.location_id and c.business_date = p.day
  )
  select coalesce(jsonb_agg(distinct o.day order by o.day), '[]')
  from owed o
  where exists (select 1 from p where p.location_id = o.location_id and p.day = o.day)
     or not exists (select 1 from covered c where c.location_id = o.location_id and c.business_date = o.day)
$$;

-- api.get_sales_summary: the body of 20261203200000_read_rpcs_require_role.sql, with
-- app.sales_no_data for its no_data answer.
create or replace function api.get_sales_summary(period jsonb, location_id uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  r date[];
  p date[];
  s record;
  prev record;
  change numeric;
  missing text[] := '{}';
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  today := app.business_today(location_id);
  -- the arguments: a 22023 here is the caller's
  begin
    r := app.resolve_period(period, today);
  exception when sqlstate '22023' then
    return app.rpc_error('invalid_args', sqlerrm, locs);
  end;
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.covered_days = 0 then
    return app.sales_no_data(locs, r[1], r[2], 'No sales loaded for the period');
  end if;

  p := app.previous_period(period, r);
  select * into prev from app.sales_totals(locs, p[1], p[2]);
  if prev.covered_days > 0 and prev.net_sales > 0 then
    change := round(100.0 * (s.net_sales - prev.net_sales) / prev.net_sales, 4);
    if prev.expected_covered < prev.expected_days then
      flags := flags || app.flag('previous_partial', 'Faltan días en el periodo anterior: la comparación es aproximada.');
    end if;
  end if;

  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;
  if s.tickets is null then missing := missing || 'tickets'::text; end if;
  if s.guests is null then missing := missing || 'comensales'::text; end if;
  if s.discounts is null then missing := missing || 'descuentos'::text; end if;
  if s.cancellations is null then missing := missing || 'cancelaciones'::text; end if;
  if cardinality(missing) > 0 then
    flags := flags || app.flag('partial_data', 'La fuente no reporta: ' || array_to_string(missing, ', ') || '.');
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'net_sales', jsonb_build_object('raw', s.net_sales, 'text', app.fmt_money(s.net_sales)),
      'tickets', s.tickets,
      'avg_ticket', case when s.tickets > 0 then jsonb_build_object(
        'raw', round(s.net_sales::numeric / s.tickets),
        'text', app.fmt_money(round(s.net_sales::numeric / s.tickets))) end,
      'guests', s.guests,
      'discounts', case when s.discounts is not null then
        jsonb_build_object('raw', s.discounts, 'text', app.fmt_money(s.discounts)) end,
      'cancellations', case when s.cancellations is not null then
        jsonb_build_object('raw', s.cancellations, 'text', app.fmt_money(s.cancellations)) end,
      'change_vs_previous', case when change is not null then
        jsonb_build_object('raw', trim_scale(change), 'text', app.fmt_pct(change, true)) end),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  -- past the argument check: bad data or a bug of ours (a location time zone, a helper)
  return app.rpc_error('internal', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.compare_periods: the body of 20261203200000_read_rpcs_require_role.sql, with
-- app.sales_no_data for its no_data answer and a missing_days message that does not call a day
-- being re-counted one "sin datos".
create or replace function api.compare_periods(
  metric text, period_a jsonb, period_b jsonb, location_id uuid default null
) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  today date;
  ra date[];
  rb date[];
  a numeric;
  b numeric;
  la app.cost_confidence[];
  lb app.cost_confidence[];
  ca record;
  cb record;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(case when metric = 'food_cost_pct' then array['reports.read', 'costing.read'] else array['reports.read'] end);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if metric is null or metric not in ('net_sales', 'tickets', 'avg_ticket', 'guests', 'food_cost_pct', 'units') then
    raise exception 'unknown metric: %', metric using errcode = '22023';
  end if;
  today := app.business_today(location_id);
  ra := app.resolve_period(period_a, today);
  rb := app.resolve_period(period_b, today);
  if metric = 'food_cost_pct' then
    select fc.pct, fc.levels into a, la from app.food_cost(locs, ra[1], ra[2]) fc;
    select fc.pct, fc.levels into b, lb from app.food_cost(locs, rb[1], rb[2]) fc;
  else
    a := app.metric_value(metric, locs, ra[1], ra[2]);
    b := app.metric_value(metric, locs, rb[1], rb[2]);
  end if;
  if a is null then
    return app.sales_no_data(locs, ra[1], ra[2], format('No %s data for period_a', metric));
  elsif b is null then
    return app.sales_no_data(locs, rb[1], rb[2], format('No %s data for period_b', metric));
  end if;
  -- raw figures are rounded to their scale before the change, so abs_change = a - b exactly
  a := ((app.figure(metric, a)) ->> 'raw')::numeric;
  b := ((app.figure(metric, b)) ->> 'raw')::numeric;

  if metric = 'food_cost_pct' then
    flags := flags || app.confidence_flag(la || lb);
  end if;
  select * into ca from app.sales_totals(locs, ra[1], ra[2]);
  select * into cb from app.sales_totals(locs, rb[1], rb[2]);
  if ca.expected_covered < ca.expected_days or cb.expected_covered < cb.expected_days then
    flags := flags || app.flag('missing_days', 'Faltan datos de algunos días: la comparación es aproximada.');
  end if;

  return app.rpc_ok(
    jsonb_build_object(
      'metric', metric,
      'period_a', jsonb_build_object('from', ra[1], 'to', ra[2]),
      'period_b', jsonb_build_object('from', rb[1], 'to', rb[2]),
      'a', app.figure(metric, a),
      'b', app.figure(metric, b),
      'abs_change', app.figure(metric, a - b, true),
      'pct_change', case when b <> 0 then jsonb_build_object(
        'raw', trim_scale(round(100 * (a - b) / b, 4)), 'text', app.fmt_pct(100 * (a - b) / b, true)) end),
    locs, flags,
    100.0 * (ca.expected_covered + cb.expected_covered) / nullif(ca.expected_days + cb.expected_days, 0), null);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.compare_locations: the body of 20261203200000_read_rpcs_require_role.sql, except that a
-- location with no figure because its days are being re-counted is named in its own flag
-- (`recounting_locations`), not as a location without data or one that does not open, and
-- app.sales_no_data gives its no_data answer.
create or replace function api.compare_locations(metric text, period jsonb, location_ids uuid[] default null) returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[];
  r date[];
  s record;
  rows jsonb;
  missing text;
  closed text[];
  recounting text;
  levels app.cost_confidence[];
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(case when metric = 'food_cost_pct' then array['reports.read', 'costing.read'] else array['reports.read'] end);
  if forbidden is not null then
    return forbidden;
  end if;
  if location_ids is null then
    locs := app.scope_locations(null);
  elsif cardinality(location_ids) = 0 then
    raise exception 'location_ids must not be empty' using errcode = '22023';
  else
    locs := array(select distinct u from unnest(location_ids) u where u is not null order by u);
    if cardinality(locs) <> (select count(*) from public.location l where l.id = any (locs))
       or cardinality(locs) <> cardinality(array(select distinct u from unnest(location_ids) u)) then
      return app.rpc_error('not_found', 'location not found');
    end if;
  end if;
  if metric is null or metric not in ('net_sales', 'tickets', 'avg_ticket', 'guests', 'food_cost_pct', 'units') then
    raise exception 'unknown metric: %', metric using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(locs[1]));

  with v as (
    select l.id, l.name, (app.figure(metric, app.metric_value(metric, array[l.id], r[1], r[2])) ->> 'raw')::numeric as value,
           exists (select from app.sales_recounting_days(array[l.id], r[1], r[2])) as recounting
    from public.location l where l.id = any (locs)
  ), ranked as (
    select v.*, rank() over (order by case when metric = 'food_cost_pct' then v.value end asc,
                                      case when metric <> 'food_cost_pct' then v.value end desc) as rank,
           first_value(v.value) over (order by case when metric = 'food_cost_pct' then v.value end asc,
                                               case when metric <> 'food_cost_pct' then v.value end desc) as best
    from v where v.value is not null
  )
  select (select jsonb_agg(jsonb_build_object('location_id', x.id, 'name', x.name, 'value', app.figure(metric, x.value),
                                              'rank', x.rank, 'diff_vs_best', app.figure(metric, x.value - x.best, true))
                           order by x.rank, x.name, x.id) from ranked x),
         (select string_agg(v.name, ', ' order by v.name) from v
          where v.value is null and not v.recounting
            and exists (select from app.open_location_days(array[v.id], r[1], r[2]))),
         (select array_agg(v.name order by v.name) from v
          where v.value is null and not v.recounting
            and not exists (select from app.open_location_days(array[v.id], r[1], r[2]))),
         (select string_agg(v.name, ', ' order by v.name) from v where v.value is null and v.recounting)
  into rows, missing, closed, recounting;

  if rows is null then
    return app.sales_no_data(locs, r[1], r[2], format('No %s data for the period', metric));
  end if;
  if recounting is not null then
    flags := flags || app.flag('recounting_locations', 'Estoy recalculando las ventas de: ' || recounting || '.');
  end if;
  if missing is not null then
    flags := flags || app.flag('missing_locations', 'Sin datos para: ' || missing || '.');
  end if;
  if closed is not null then
    flags := flags || app.flag('closed_locations', format('%s no %s %s.',
      case when cardinality(closed) = 1 then closed[1]
           else array_to_string(closed[1:cardinality(closed) - 1], ', ') || ' y ' || closed[cardinality(closed)] end,
      case when cardinality(closed) = 1 then 'abre' else 'abren' end,
      case when r[1] = r[2] then 'ese día' else 'esos días' end));
  end if;
  if metric = 'food_cost_pct' then
    select array_agg(distinct c.confidence) into levels
    from app.item_cost_rows(locs, r[1], r[2]) c where c.confidence is not null;
    flags := flags || app.confidence_flag(levels);
  end if;
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(jsonb_build_object('metric', metric, 'rows', rows), locs, flags,
                    100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

-- api.get_cancellations: the body of 20261203200000_read_rpcs_require_role.sql, with
-- app.sales_no_data for its no_data answer when no day has sales.
create or replace function api.get_cancellations(period jsonb, kind text default 'cancellations', location_id uuid default null)
returns jsonb
language plpgsql stable security invoker set search_path = ''
as $$
declare
  forbidden jsonb;
  locs uuid[] := app.scope_locations(location_id);
  r date[];
  s record;
  tot record;
  n bigint;
  top_items jsonb;
  by_staff jsonb;
  adds_up boolean;
  flags jsonb := '[]';
begin
  forbidden := app.read_forbidden(array['reports.read']);
  if forbidden is not null then
    return forbidden;
  end if;
  if locs is null then
    return app.rpc_error('not_found', 'location not found');
  end if;
  if kind is null or kind not in ('cancellations', 'discounts') then
    raise exception 'kind must be cancellations or discounts' using errcode = '22023';
  end if;
  r := app.resolve_period(period, app.business_today(location_id));
  select * into s from app.sales_totals(locs, r[1], r[2]);
  if s.covered_days = 0 then
    return app.sales_no_data(locs, r[1], r[2], 'No sales loaded for the period');
  end if;

  -- totals of the days that report both figures; a day that does not is flagged, never a zero
  select sum(d.n) filter (where d.reported)::bigint as n,
         sum(d.amount) filter (where d.reported)::bigint as amount,
         count(*) filter (where d.reported) as reported,
         count(*) filter (where not d.reported) + s.item_only_days as unreported
  into tot
  from app.cancellation_days(kind, locs, r[1], r[2]) d;
  if tot.reported = 0 then
    return app.rpc_error('no_data', format('The source does not report %s with their count for the period', kind), locs);
  end if;

  with d as (
    select * from app.cancellation_detail(locs, r[1], r[2]) where kind = 'cancellations'
    union all
    select * from app.discount_detail(locs, r[1], r[2]) where kind = 'discounts'
  )
  select
    (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n, 'amount', app.money(x.amount))
                               order by x.amount desc, x.name), '[]')
     from (select * from d where d.part = 'item' order by d.amount desc, d.name limit 3) x),
    (select coalesce(jsonb_agg(jsonb_build_object('name', x.name, 'count', x.n, 'amount', app.money(x.amount))
                               order by x.n desc, x.amount desc, x.name), '[]')
     from d x where x.part = 'staff'),
    case when kind = 'cancellations' then tot.n
         else coalesce((select sum(d.n) from d where d.part in ('item', 'ticket')), 0) end,
    case when kind = 'cancellations' then
           coalesce((select sum(d.n) from d where d.part = 'staff'), 0) = tot.n
           and coalesce((select sum(d.amount) from d where d.part = 'staff'), 0) = tot.amount
         else coalesce((select sum(d.amount) from d where d.part = 'staff'), 0) = tot.amount
           and coalesce((select sum(d.amount) from d where d.part in ('item', 'ticket')), 0) = tot.amount end
  into top_items, by_staff, n, adds_up;

  if tot.unreported > 0 then
    flags := flags || app.flag('partial_data',
      format('%s de %s días no reportan %s con su número: quedan fuera de las cifras.', tot.unreported, s.covered_days,
             case when kind = 'cancellations' then 'cancelaciones' else 'descuentos' end));
  end if;
  if kind = 'discounts' and exists (select 1 from app.discount_detail(locs, r[1], r[2]) d where d.part = 'item_day') then
    flags := flags || app.flag('count_by_day', 'Sin detalle por ticket: cada platillo con descuento cuenta una vez por día.');
  end if;
  if tot.amount > 0 and top_items = '[]' and by_staff = '[]' then
    flags := flags || app.flag('no_detail', 'La fuente no detalla por platillo ni por mesero.');
  elsif not adds_up then
    flags := flags || app.flag('partial_detail',
      'El detalle por platillo o mesero no cubre todo el total: algunos días no lo traen completo.');
  end if;
  if s.expected_covered < s.expected_days then
    flags := flags || app.flag('missing_days',
      format('Faltan datos de %s de %s días del periodo.', s.expected_days - s.expected_covered, s.expected_days));
  end if;

  return app.rpc_ok(
    jsonb_build_object('kind', kind, 'count', n, 'amount', app.money(tot.amount),
                       'top_items', top_items, 'by_staff', by_staff),
    locs, flags, 100.0 * s.expected_covered / nullif(s.expected_days, 0), r);
exception when sqlstate '22023' then
  return app.rpc_error('invalid_args', sqlerrm, coalesce(locs, '{}'));
end
$$;

revoke all on function
  app.sales_recounting_days(uuid[], date, date),
  app.sales_no_data(uuid[], date, date, text)
  from public, anon;
grant execute on function
  app.sales_recounting_days(uuid[], date, date),
  app.sales_no_data(uuid[], date, date, text)
  to authenticated, service_role;
