-- TM-291: closed POS orders into the sales facts (docs/tamal/02-data-model.md section 3.3, "From
-- live orders to facts"; T9). The costing engine and the MermIA readers (app.v_daily_sales,
-- app.v_item_sales_daily, app.paid_tickets, the cancellation and discount details) read
-- sale_ticket, sale_line and payment of `applied` batches; a closed order lands there.
--
-- What an order becomes is decided in Python (apps/api/src/mermia_api/pos/sales_facts.py: the money
-- rules live there); app.pos_sales_project decides whether it counts (cut-over, holds, window,
-- bounds) and writes it. Two ways in, both as the backend:
-- app.pos_project_order right after a push wrote the order (in the push's transaction, under the
-- location's sync lock, in a savepoint of its own), and app.pos_reproject_order when
-- mermia_api.pos.sales_reproject rebuilds the facts of stored orders (it takes the same lock).
--
-- - Source and batch: the tenant's one `mermia_pos` source (made on first use), and one live batch
--   per location and business date (`slice_key` mermia_pos:<location>:<date>, `applied`, quality
--   `push`, parser `tamal_pos@v1`). The business date is the stored order's, which never changes
--   (pos_tables' guard), so a ticket never moves between batches. The batch's applied_at moves to
--   the last time its facts changed (`meta.as_of` of every reply), and it can never be rolled back
--   or superseded: it follows its orders.
-- - Ids: md5(tenant, kind, POS id). Stable, so a re-push or a late fact updates the same rows; per
--   tenant, and not choosable by a device, so no POS id can land on an imported row or another
--   tenant's. external_id is the POS id (the order's, the line's, the payment's).
-- - Writes only what differs, and removes the lines and payments no longer in the facts (a line
--   superseded, a payment reversed). Null facts (an open, reopened or merged-away order) remove the
--   ticket. So projecting the same order twice writes nothing.
-- - SR and POS meet at the location's cut-over date (its Tamal start; ERMO, 2026-12-07): before
--   it, or when the location has none, an order projects no facts (gap `before cut-over`) and SR
--   counts; from it on POS counts and no SR batch of those days applies. Owners, admins and
--   managers set it (app.pos_sales_set_cutover, audit-logged); the backend then re-projects the
--   days it moved. A move that would hand a held order's day back to SR is refused.
-- - Held, the facts kept at the order's last clean version (none for a new order): a change
--   flagged permission_missing, sync_conflict or identity_unverified (gap `held: <flag>`), until
--   an owner, admin or manager clears it for the change_seq they reviewed
--   (app.pos_sales_clear_hold, audit-logged; ERMO, 2026-12-07). A merge-away of an order that
--   still has live lines or payments is held the same way, so a tablet cannot take a paid sale
--   out of the reports; its lines may count here and in the order it went into until it is
--   cleared, and the gap names the target and the money (TM-291 round 5).
-- - Held, never projected: a business date outside the location's window (the day its first
--   device was created minus 1 day to its business today plus 1 day), or facts past the
--   plausibility bounds below. The facts the order had stay as they were.
-- - Every order whose facts are held, refused by the database or not whole gets a row in
--   public.pos_sales_gap, cleared when a later projection is whole. app.pos_sales_gaps (the
--   reconcile) lists those and every closed or cancelled order whose ticket is missing or stale.
-- - A line whose menu item is not the tenant's is left out (sale_line.menu_item_id is a foreign
--   key): gap `unknown_item`. An unknown waiter or voider projects as null.
-- - Nothing here has a sync trigger: no change_seq, no sync number (TM-161). A device never pulls a
--   fact or a gap.
--
-- Plausibility bounds (provisional, docs/decisions/money.md "Plausibility bounds on POS sales
-- facts"): a line's qty at most 9999 (the contract's MAX_COUNT), a unit price at most 100,000.00
-- pesos, a line (gross) at most 1,000,000.00, a ticket's total, tip and each payment at most
-- 1,000,000.00, and a location-day's paid POS tickets at most 10,000,000.00 in all.
--
-- Readers and int8: every money column the sales readers sum (sale_ticket, sale_line, payment,
-- item_sales_agg, daily_sales_agg) is bounded to +-10^10 centavos (100,000,000.00 pesos) per row,
-- so a `sum(...)::bigint` needs over 9 * 10^8 rows to overflow, which no tenant's period holds: no
-- read RPC fails on one location's data.

-- 1. Bounds on what the readers sum -----------------------------------------------------------------

alter table public.sale_ticket add constraint sale_ticket_amounts_bounded check (
  subtotal between -10000000000 and 10000000000 and discount between -10000000000 and 10000000000
  and tax between -10000000000 and 10000000000 and tip between -10000000000 and 10000000000
  and total between -10000000000 and 10000000000);
alter table public.sale_line add constraint sale_line_amounts_bounded check (
  unit_price between -10000000000 and 10000000000 and discount between -10000000000 and 10000000000
  and tax between -10000000000 and 10000000000 and net between -10000000000 and 10000000000);
alter table public.payment add constraint payment_amounts_bounded check (
  amount between -10000000000 and 10000000000 and tip between -10000000000 and 10000000000);
alter table public.item_sales_agg add constraint item_sales_agg_amounts_bounded check (
  gross between -10000000000 and 10000000000 and discount between -10000000000 and 10000000000
  and net between -10000000000 and 10000000000);
alter table public.daily_sales_agg add constraint daily_sales_agg_amounts_bounded check (
  net_sales between -10000000000 and 10000000000 and tax between -10000000000 and 10000000000
  and discounts between -10000000000 and 10000000000
  and cancellations_amount between -10000000000 and 10000000000 and tips between -10000000000 and 10000000000);

-- 2. Gaps ---------------------------------------------------------------------------------------------
-- One row per stored order whose facts are not what its order says, and why:
-- - held (no facts written; any it had stay): `out_of_window`, `out_of_bounds`;
-- - refused by the database (the push or the re-project logged it at ERROR): `refused`;
-- - written but not whole or not balanced, for a person to look at: `unknown_item` (a line left
--   out), `payments_differ` (a paid ticket whose payments do not add up to its total, e.g. a
--   payment reversed after the close).
-- - not projected because its location's SR data counts that day: `before cut-over` (section 2b);
-- - held by a flagged change until an owner, admin or manager clears it: `held: <flag>` (the first
--   of permission_missing, sync_conflict, identity_unverified, in the contract's order, or
--   `held: merged_into`; section 2b).
-- A projection that comes out whole deletes the row. Only the backend reads or writes it.

create table public.pos_sales_gap (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  business_date date not null,
  reason text not null constraint pos_sales_gap_reason
    check (reason in ('refused', 'out_of_window', 'out_of_bounds', 'unknown_item', 'payments_differ',
                      'before cut-over', 'held: permission_missing', 'held: sync_conflict',
                      'held: identity_unverified', 'held: merged_into')),
  detail text not null check (char_length(detail) <= 300),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, order_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, order_id, location_id) references public.pos_order (tenant_id, id, location_id)
    on delete restrict
);
create index pos_sales_gap_day_idx on public.pos_sales_gap (tenant_id, location_id, business_date);
select app.finish_table('public.pos_sales_gap', 'backend');

create function app.pos_sales_gap_note(
  p_tenant_id uuid, p_location_id uuid, p_order_id uuid, p_day date, p_reason text, p_detail text
) returns void
language sql set search_path = ''
as $$
  insert into public.pos_sales_gap as g (tenant_id, location_id, order_id, business_date, reason, detail)
  values (p_tenant_id, p_location_id, p_order_id, p_day, p_reason, left(p_detail, 300))
  on conflict (tenant_id, order_id) do update set reason = excluded.reason, detail = excluded.detail
  where (g.reason, g.detail) is distinct from (excluded.reason, excluded.detail)
$$;

-- 2b. Cut-over dates and cleared holds (TM-291 round 3; ERMO, 2026-12-07) ---------------------------
-- A location's cut-over date is its Tamal start date. Before it, its SR data counts and its POS
-- orders project no facts (gap `before cut-over`); from it on, POS counts and no SR batch of those
-- days applies (trigger pos_sales_sr_guard, section 6). No row: no POS fact counts at all.
-- Written only by app.pos_sales_set_cutover, an owner's, admin's or manager's approval.
create table public.pos_sales_cutover (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  cutover_date date not null,
  set_by uuid references public.app_user (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_sales_cutover_set_by_idx on public.pos_sales_cutover (set_by);
select app.finish_table('public.pos_sales_cutover', 'backend');

-- A hold an owner, admin or manager cleared: it approves the order as it stood (its change_seq,
-- which every later change of the order moves), so the next flagged change is held again.
-- Written only by app.pos_sales_clear_hold.
create table public.pos_sales_hold_clear (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  change_seq bigint not null,
  flags text[] not null,
  cleared_by uuid not null references public.app_user (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, order_id),
  foreign key (tenant_id, order_id, location_id) references public.pos_order (tenant_id, id, location_id)
    on delete restrict
);
create index pos_sales_hold_clear_cleared_by_idx on public.pos_sales_hold_clear (cleared_by);
select app.finish_table('public.pos_sales_hold_clear', 'backend');
select app.tag('public.pos_sales_hold_clear', 'unit=sequence', array['change_seq']);

-- 3. Helpers ------------------------------------------------------------------------------------------

create function app.pos_sales_fact_id(p_tenant_id uuid, p_kind text, p_pos_id uuid) returns uuid
language sql immutable set search_path = ''
as $$
  select md5('tamal_pos:' || p_tenant_id::text || ':' || p_kind || ':' || p_pos_id::text)::uuid
$$;

-- The business dates a location's facts take: from the day its first device was created (any
-- device, also one un-paired since; in its time zone) minus 1 day, to its business today plus 1
-- day (app.business_today, which `app.today` pins in tests). first_day is null when no device was
-- ever paired there: then nothing is in the window.
-- created_at, not paired_at: a re-pair (app.pair_device, 20261208140000_qr_pairing.sql) sets
-- paired_at to now(), which would shrink the window and hold the location's earlier sales as
-- `out_of_window` on their next re-project; created_at never moves. This is the fix the
-- `TODO: #291` in 20261208160000_device_admin.sql asks for (that merged migration keeps the line).
create function app.pos_sales_window(p_tenant_id uuid, p_location_id uuid, out first_day date, out last_day date)
language sql stable set search_path = ''
as $$
  select (select (min(d.created_at) at time zone l.timezone)::date - 1 from public.pos_device d
          where d.tenant_id = l.tenant_id and d.location_id = l.id),
         app.business_today(l.id) + 1
  from public.location l where l.tenant_id = p_tenant_id and l.id = p_location_id
$$;

-- Why facts are past the plausibility bounds (null when they are not). Read as numeric, so no value
-- a device sends can overflow here. The day's sum is the other paid POS tickets of the location-day
-- plus this one.
create function app.pos_sales_bounds(p_tenant_id uuid, p_location_id uuid, p_day date, p_ticket_id uuid, p_facts jsonb)
returns text
language sql stable set search_path = ''
as $$
  select case
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'qty')::numeric) > 9999)
      then 'a line quantity is above 9999'
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'unit_price')::numeric) > 10000000)
      then 'a unit price is above 100,000.00 pesos'
    when exists (select 1 from jsonb_array_elements(p_facts -> 'lines') j
                 where abs((j ->> 'net')::numeric + (j ->> 'discount')::numeric) > 100000000)
      then 'a line is above 1,000,000.00 pesos'
    when abs((p_facts ->> 'total')::numeric) > 100000000 or abs((p_facts ->> 'tip')::numeric) > 100000000
         or exists (select 1 from jsonb_array_elements(p_facts -> 'payments') j
                    where abs((j ->> 'amount')::numeric) > 100000000 or abs((j ->> 'tip')::numeric) > 100000000)
      then 'the ticket is above 1,000,000.00 pesos'
    when p_facts ->> 'status' = 'paid'
         and (p_facts ->> 'total')::numeric + coalesce((
               select sum(s.total) from public.sale_ticket s
               join public.source o on o.tenant_id = s.tenant_id and o.id = s.source_id and o.kind = 'mermia_pos'
               where s.tenant_id = p_tenant_id and s.location_id = p_location_id and s.business_date = p_day
                 and s.status = 'paid' and s.id <> p_ticket_id), 0) > 1000000000
      then 'the location''s POS sales of the day would be above 10,000,000.00 pesos'
  end
$$;

-- The tenant's POS source and the live batch of a location's business date, made when missing.
-- The batch is made under the location's sync lock (held by the caller). The source is the
-- tenant's: two locations can make it at once, so it is made under a lock of the tenant, taken
-- only when it is missing.
create function app.pos_sales_batch(p_tenant_id uuid, p_location_id uuid, p_business_date date)
returns table (source_id uuid, batch_id uuid)
language plpgsql set search_path = ''
as $$
declare
  slice constant text := 'mermia_pos:' || p_location_id::text || ':' || p_business_date::text;
  src uuid;
  b uuid;
begin
  select ib.source_id, ib.id into src, b from public.import_batch ib
  where ib.tenant_id = p_tenant_id and ib.slice_key = slice and ib.status = 'applied';
  if b is not null then
    return query select src, b;
    return;
  end if;
  select s.id into src from public.source s
  where s.tenant_id = p_tenant_id and s.kind = 'mermia_pos' and s.location_id is null
  order by s.created_at, s.id limit 1;
  if src is null then
    perform pg_advisory_xact_lock(hashtextextended('app.pos_sales_source:' || p_tenant_id::text, 0));
    select s.id into src from public.source s
    where s.tenant_id = p_tenant_id and s.kind = 'mermia_pos' and s.location_id is null
    order by s.created_at, s.id limit 1;
    if src is null then
      insert into public.source (tenant_id, kind) values (p_tenant_id, 'mermia_pos') returning id into src;
    end if;
  end if;
  insert into public.import_batch (tenant_id, source_id, location_id, parser, slice_key, status, quality, applied_at)
  values (p_tenant_id, src, p_location_id, 'tamal_pos@v1', slice, 'applied', 'push', now())
  returning id into b;
  return query select src, b;
end
$$;

-- The lines of the facts whose menu item is the tenant's, with their fact ids; an unknown voider is
-- null.
create function app.pos_sales_lines(p_tenant_id uuid, p_facts jsonb)
returns table (id uuid, pos_id uuid, menu_item_id uuid, qty numeric, unit_price bigint, discount bigint,
               tax bigint, net bigint, is_void boolean, void_reason text, voided_by uuid)
language sql stable set search_path = ''
as $$
  select app.pos_sales_fact_id(p_tenant_id, 'line', (j ->> 'id')::uuid), (j ->> 'id')::uuid, m.id,
         (j ->> 'qty')::numeric, (j ->> 'unit_price')::bigint, (j ->> 'discount')::bigint,
         (j ->> 'tax')::bigint, (j ->> 'net')::bigint, (j ->> 'is_void')::boolean, j ->> 'void_reason',
         (select st.id from public.staff st
          where st.tenant_id = p_tenant_id and st.id = (j ->> 'voided_by')::uuid)
  from jsonb_array_elements(p_facts -> 'lines') j
  join public.menu_item m on m.tenant_id = p_tenant_id and m.id = (j ->> 'menu_item_id')::uuid
$$;

-- A stored order still has a live line (neither voided nor superseded) or a live payment (not
-- reversed). sales_facts.project reads the document the same way.
create function app.pos_order_live(p_tenant_id uuid, p_order_id uuid) returns boolean
language sql stable set search_path = ''
as $$
  select exists (select 1 from public.pos_order_line l
                 where l.tenant_id = p_tenant_id and l.order_id = p_order_id
                   and l.void_at is null and l.superseded_by is null)
      or exists (select 1 from public.pos_payment y
                 where y.tenant_id = p_tenant_id and y.order_id = p_order_id and y.reversal_at is null)
$$;

-- What holds a stored order's facts (ERMO, 2026-12-07, decision 1), whether or not a hold was
-- cleared: its flags permission_missing, sync_conflict and identity_unverified, in the contract's
-- order (a reopen or a cancel after payment without the permission, a closed order that owes or
-- a cancelled one that was paid, work no PIN proves), then `merged_into` when it names an order
-- it was merged into while it still has a live line or payment (the merge raises no flag for it:
-- an order merged away is empty, contract 03 `merged_out`). Empty: nothing holds it.
create function app.pos_sales_hold(p_tenant_id uuid, p_order_id uuid) returns text[]
language sql stable set search_path = ''
as $$
  select array(select h.f from unnest(array['permission_missing', 'sync_conflict', 'identity_unverified'])
                 with ordinality h(f, n) where h.f = any (o.flags) order by h.n)
         || case when o.merged_into_order_id is not null and app.pos_order_live(o.tenant_id, o.id)
              then array['merged_into'] else '{}'::text[] end
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id
$$;

-- An applied SR (not POS) sales batch of the location covers `p_day` or a later day.
create function app.pos_sales_sr_from(p_tenant_id uuid, p_location_id uuid, p_day date) returns boolean
language sql stable set search_path = ''
as $$
  select exists (
    select 1 from public.import_batch b
    where b.tenant_id = p_tenant_id and b.location_id = p_location_id and b.status = 'applied'
      and b.parser <> 'tamal_pos@v1'
      and case when b.slice_key ~ '^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$'
               then split_part(b.slice_key, ':', 4)::date >= p_day end)
$$;

-- Why a person may not approve for a location (null: they may): `not_member` of the tenant, a
-- `role` other than owner, admin or manager (an allow-list, as app.pending_change_denial), or a
-- `location` outside their membership's.
create function app.pos_sales_approver(p_tenant_id uuid, p_location_id uuid, p_user_id uuid) returns text
language plpgsql stable set search_path = ''
as $$
declare
  m public.membership;
begin
  select * into m from public.membership x where x.tenant_id = p_tenant_id and x.user_id = p_user_id;
  if not found then
    return 'not_member';
  elsif m.role not in ('owner', 'admin', 'manager') then
    return 'role';
  elsif not (m.all_locations or p_location_id = any (coalesce(m.location_ids, '{}'))) then
    return 'location';
  end if;
  return null;
end
$$;

-- Remove a POS ticket's facts (none: nothing happens); the day's batch shows the change.
create function app.pos_sales_remove(t uuid, tid uuid) returns void
language plpgsql set search_path = ''
as $$
declare
  b uuid;
begin
  select s.batch_id into b from public.sale_ticket s where s.tenant_id = t and s.id = tid;
  if b is null then
    return;
  end if;
  delete from public.payment y where y.tenant_id = t and y.ticket_id = tid;
  delete from public.sale_line l where l.tenant_id = t and l.ticket_id = tid;
  delete from public.sale_ticket s where s.tenant_id = t and s.id = tid;
  update public.import_batch ib set applied_at = now() where ib.tenant_id = t and ib.id = b and ib.applied_at < now();
end
$$;

-- 4. The projection -----------------------------------------------------------------------------------
-- p_facts: TicketFacts.as_json() (sales_facts.py), or null for none. Answers the order's gap
-- reason, or null when its facts are whole. The caller holds the location's sync lock. In order:
-- the cut-over date (before it, or with none, the order has no facts), a hold (nothing changes:
-- the facts stay at the order's last clean version), then the window and the bounds, then the
-- write.
create function app.pos_sales_project(t uuid, loc uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql set search_path = ''
as $$
declare
  day date;
  seq bigint;
  cut date;
  held text[];
  tid uuid;
  src uuid;
  b uuid;
  lines uuid[];
  payments uuid[];
  left_out integer;
  n integer;
  changed boolean := false;
  win record;
  broken text;
  paid numeric;
  target uuid;
  o_total bigint;
begin
  select o.business_date, o.change_seq, o.merged_into_order_id, o.total into day, seq, target, o_total
  from public.pos_order o
  where o.tenant_id = t and o.location_id = loc and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this location', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  tid := app.pos_sales_fact_id(t, 'order', p_order_id);

  -- Before the location's cut-over date its SR data counts: no POS facts, whatever the order.
  select c.cutover_date into cut from public.pos_sales_cutover c where c.tenant_id = t and c.location_id = loc;
  if cut is null or day < cut then
    perform app.pos_sales_remove(t, tid);
    if p_facts is null then
      delete from public.pos_sales_gap g where g.tenant_id = t and g.order_id = p_order_id;
      return null;
    end if;
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'before cut-over',
      case when cut is null then 'the location has no cut-over date: its SR data counts on every day'
           else format('business date %s is before the location''s cut-over date %s: its SR data counts that day', day, cut) end);
    return 'before cut-over';
  end if;

  -- A flagged change changes nothing until an owner, admin or manager clears it as it stands.
  -- An order with no facts to keep and none to write (open, never projected) holds nothing.
  -- A merge-away of an order with live lines or payments is held like any other flagged change: it
  -- keeps its last clean facts (none if it never had any), and the gap keeps its money in sight.
  -- Its lines may also count in the order it went into until it is cleared (TM-291 round 5).
  held := app.pos_sales_hold(t, p_order_id);
  if cardinality(held) > 0
     and not exists (select 1 from public.pos_sales_hold_clear c
                     where c.tenant_id = t and c.order_id = p_order_id and c.change_seq = seq) then
    select coalesce(sum(y.amount), 0) into paid from public.pos_payment y
    where y.tenant_id = t and y.order_id = p_order_id and y.reversal_at is null;
    if 'merged_into' = any (held) then
      -- TODO: #317 a cleared merged-away order is held again on its next change.
      -- The facts are not removed (like every other hold): a tablet could otherwise take a paid sale out
      -- of the reports by setting merged_into. Accepted cost: while held, the lines may count here and in
      -- the target order; the gap lists it (TM-291 round 5).
      perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'held: ' || held[1],
        format('flagged %s; merged into order %s: its facts keep the last version until an owner, admin or manager '
               'clears it (its lines may also count there); live payments %s of a total of %s centavos',
               array_to_string(held, ', '), target, paid, o_total));
      return 'held: ' || held[1];
    elsif p_facts is not null or exists (select 1 from public.sale_ticket s where s.tenant_id = t and s.id = tid) then
      perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'held: ' || held[1],
        format('flagged %s: the facts keep the order''s last clean version until an owner, admin or manager clears it; '
               'live payments %s of a total of %s centavos', array_to_string(held, ', '), paid, o_total));
      return 'held: ' || held[1];
    end if;
  end if;

  if p_facts is null then
    perform app.pos_sales_remove(t, tid);
    delete from public.pos_sales_gap g where g.tenant_id = t and g.order_id = p_order_id;
    return null;
  end if;

  select * into win from app.pos_sales_window(t, loc);
  if win.first_day is null or day not between win.first_day and win.last_day then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'out_of_window',
      format('business date %s is outside %s to %s', day, coalesce(win.first_day::text, '(no pairing)'), win.last_day));
    return 'out_of_window';
  end if;
  broken := app.pos_sales_bounds(t, loc, day, tid, p_facts);
  if broken is not null then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'out_of_bounds', broken);
    return 'out_of_bounds';
  end if;

  select x.source_id, x.batch_id into src, b from app.pos_sales_batch(t, loc, day) x;

  insert into public.sale_ticket as s (
    id, tenant_id, location_id, source_id, external_id, batch_id, business_date, opened_at, closed_at,
    channel, table_label, guests, staff_id, subtotal, discount, tax, tip, total, status, fiscal_status)
  select tid, t, loc, src, p_order_id::text, b, day, (f ->> 'opened_at')::timestamptz,
         (f ->> 'closed_at')::timestamptz, (f ->> 'channel')::app.sale_channel, f ->> 'table_label',
         (f ->> 'guests')::int,
         (select st.id from public.staff st where st.tenant_id = t and st.id = (f ->> 'staff_id')::uuid),
         (f ->> 'subtotal')::bigint, (f ->> 'discount')::bigint, (f ->> 'tax')::bigint,
         (f ->> 'tip')::bigint, (f ->> 'total')::bigint, (f ->> 'status')::app.ticket_status,
         (f ->> 'fiscal_status')::app.fiscal_status
  from (select p_facts as f) x
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, opened_at = excluded.opened_at,
    closed_at = excluded.closed_at, channel = excluded.channel, table_label = excluded.table_label,
    guests = excluded.guests, staff_id = excluded.staff_id, subtotal = excluded.subtotal,
    discount = excluded.discount, tax = excluded.tax, tip = excluded.tip, total = excluded.total,
    status = excluded.status, fiscal_status = excluded.fiscal_status
  where s.tenant_id = t
    and (s.source_id, s.batch_id, s.opened_at, s.closed_at, s.channel, s.table_label, s.guests,
         s.staff_id, s.subtotal, s.discount, s.tax, s.tip, s.total, s.status, s.fiscal_status)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.opened_at, excluded.closed_at, excluded.channel,
         excluded.table_label, excluded.guests, excluded.staff_id, excluded.subtotal, excluded.discount,
         excluded.tax, excluded.tip, excluded.total, excluded.status, excluded.fiscal_status);
  get diagnostics n = row_count;
  changed := n > 0;

  -- Lines whose menu item is the tenant's; the others are counted and left out.
  lines := array(select x.id from app.pos_sales_lines(t, p_facts) x);
  left_out := jsonb_array_length(p_facts -> 'lines') - cardinality(lines);

  delete from public.sale_line l where l.tenant_id = t and l.ticket_id = tid and l.id <> all (lines);
  get diagnostics n = row_count;
  changed := changed or n > 0;
  insert into public.sale_line as l (
    id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, menu_item_id, qty,
    unit_price, discount, tax, net, is_void, void_reason, voided_by)
  select x.id, t, loc, src, x.pos_id::text, b, tid, x.menu_item_id, x.qty, x.unit_price, x.discount,
         x.tax, x.net, x.is_void, x.void_reason, x.voided_by
  from app.pos_sales_lines(t, p_facts) x
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, menu_item_id = excluded.menu_item_id,
    qty = excluded.qty, unit_price = excluded.unit_price, discount = excluded.discount, tax = excluded.tax,
    net = excluded.net, is_void = excluded.is_void, void_reason = excluded.void_reason,
    voided_by = excluded.voided_by
  where l.tenant_id = t and l.ticket_id = tid
    and (l.source_id, l.batch_id, l.menu_item_id, l.qty, l.unit_price, l.discount, l.tax, l.net,
         l.is_void, l.void_reason, l.voided_by)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.menu_item_id, excluded.qty, excluded.unit_price,
         excluded.discount, excluded.tax, excluded.net, excluded.is_void, excluded.void_reason,
         excluded.voided_by);
  get diagnostics n = row_count;
  changed := changed or n > 0;

  payments := array(select app.pos_sales_fact_id(t, 'payment', (j ->> 'id')::uuid)
                    from jsonb_array_elements(p_facts -> 'payments') j);
  delete from public.payment y where y.tenant_id = t and y.ticket_id = tid and y.id <> all (payments);
  get diagnostics n = row_count;
  changed := changed or n > 0;
  insert into public.payment as y (
    id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, method, amount, tip,
    provider_ref)
  select app.pos_sales_fact_id(t, 'payment', (j ->> 'id')::uuid), t, loc, src, j ->> 'id', b, tid,
         (j ->> 'method')::app.payment_method, (j ->> 'amount')::bigint, (j ->> 'tip')::bigint,
         j ->> 'provider_ref'
  from jsonb_array_elements(p_facts -> 'payments') j
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, method = excluded.method,
    amount = excluded.amount, tip = excluded.tip, provider_ref = excluded.provider_ref
  where y.tenant_id = t and y.ticket_id = tid
    and (y.source_id, y.batch_id, y.method, y.amount, y.tip, y.provider_ref)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.method, excluded.amount, excluded.tip,
         excluded.provider_ref);
  get diagnostics n = row_count;
  changed := changed or n > 0;

  -- "Data as of" is the last change of the day's POS facts, not the first sale's.
  if changed then
    update public.import_batch ib set applied_at = now() where ib.tenant_id = t and ib.id = b and ib.applied_at < now();
  end if;

  if left_out > 0 then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'unknown_item',
      format('%s line(s) of a menu item the tenant does not have are left out', left_out));
    return 'unknown_item';
  end if;
  paid := (select coalesce(sum((j ->> 'amount')::numeric), 0) from jsonb_array_elements(p_facts -> 'payments') j);
  if p_facts ->> 'status' = 'paid' and paid <> (p_facts ->> 'total')::numeric then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'payments_differ',
      format('payments add up to %s of a total of %s centavos', paid, p_facts ->> 'total'));
    return 'payments_differ';
  end if;
  delete from public.pos_sales_gap g where g.tenant_id = t and g.order_id = p_order_id;
  return null;
end
$$;

-- From a push: tenant and location are the paired device's.
create function app.pos_project_order(p_device_id uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return app.pos_sales_project(t, loc, p_order_id, p_facts);
end
$$;

-- From a re-project: the location is the stored order's; its sync lock is taken (again) here.
create function app.pos_reproject_order(p_tenant_id uuid, p_order_id uuid, p_facts jsonb) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
begin
  select o.location_id into loc from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this tenant', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  perform app.lock_sync(p_tenant_id, loc);
  return app.pos_sales_project(p_tenant_id, loc, p_order_id, p_facts);
end
$$;

-- The durable mark of a projection the database refused (its savepoint rolled back). p_detail
-- names a SQLSTATE and a constraint, never a value a device sent.
create function app.pos_sales_refused(p_tenant_id uuid, p_order_id uuid, p_detail text) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  o record;
begin
  select x.location_id, x.business_date into o from public.pos_order x
  where x.tenant_id = p_tenant_id and x.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this tenant', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  perform app.pos_sales_gap_note(p_tenant_id, o.location_id, p_order_id, o.business_date, 'refused',
                                 coalesce(nullif(btrim(p_detail), ''), 'refused'));
end
$$;

-- 5. Re-project and reconcile -------------------------------------------------------------------------
-- The stored orders to re-project, as contract JSON: one order, or those of a location (or of every
-- location) between two business dates (either end open). Takes the sync lock of each location
-- named, in id order, until the caller commits, so no push writes them meanwhile.
create function app.pos_sales_orders(p_tenant_id uuid, p_order_id uuid, p_location_id uuid, p_from date, p_to date)
returns table (id uuid, document text)
language plpgsql security definer set search_path = ''
as $$
declare
  l uuid;
begin
  for l in
    select distinct o.location_id from public.pos_order o
    where o.tenant_id = p_tenant_id and (p_order_id is null or o.id = p_order_id)
      and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
    order by 1
  loop
    perform app.lock_sync(p_tenant_id, l);
  end loop;
  return query
    select o.id, app.pos_order_document(p_tenant_id, o.id)::text from public.pos_order o
    where o.tenant_id = p_tenant_id and (p_order_id is null or o.id = p_order_id)
      and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
    order by o.business_date, o.id;
end
$$;

-- The reconcile: every stored order whose facts are not what it says, with why, and its
-- change_seq (what a person reviews and then clears: app.pos_sales_clear_hold). A gap's reason
-- when it has one; otherwise `missing` (closed or cancelled, not merged away unless it still has
-- live lines or payments, and no ticket: e.g. stored before this migration) or `stale` (a ticket
-- whose status is not the order's, or a ticket for an open order or an empty merged-away one).
create function app.pos_sales_gaps(
  p_tenant_id uuid, p_location_id uuid default null, p_from date default null, p_to date default null
) returns table (order_id uuid, location_id uuid, business_date date, reason text, detail text, change_seq bigint)
language sql stable security definer set search_path = ''
as $$
  select x.id, x.location_id, x.business_date,
         coalesce(x.reason, case when x.ticket_status is null then 'missing' else 'stale' end),
         coalesce(x.detail, case when x.ticket_status is null then 'a closed or cancelled order has no ticket'
                                 else 'the ticket does not say what its order says' end),
         x.change_seq
  from (
    select o.id, o.location_id, o.business_date, o.status, o.change_seq,
           o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id) as emptied,
           s.status as ticket_status, g.reason, g.detail
    from public.pos_order o
    left join public.sale_ticket s on s.tenant_id = o.tenant_id and s.id = app.pos_sales_fact_id(o.tenant_id, 'order', o.id)
    left join public.pos_sales_gap g on g.tenant_id = o.tenant_id and g.order_id = o.id
    where o.tenant_id = p_tenant_id and (p_location_id is null or o.location_id = p_location_id)
      and (p_from is null or o.business_date >= p_from) and (p_to is null or o.business_date <= p_to)
  ) x
  where x.reason is not null
     or (x.ticket_status is null and not x.emptied and x.status <> 'open')
     or (x.ticket_status is not null
         and (x.emptied or x.status = 'open' or (x.status = 'closed') <> (x.ticket_status = 'paid')))
  order by x.business_date, x.id
$$;

-- 5b. Approvals: clear a hold, set the cut-over date (TM-291 round 3; ERMO, 2026-12-07) -----------
-- Called by the backend for a person it authenticated (as app.apply_pending_change is), with
-- their user id. Only an owner, admin or manager of the location may (app.pos_sales_approver);
-- a member who may not gets `forbidden` and an audit row with why, someone not in the tenant
-- `not_found`. Each takes the location's sync lock, so no push moves the order or the day
-- meanwhile; the caller re-projects in the same transaction (mermia_api.pos.sales_approvals).
-- Neither goes through pending_change: it is a person's own decision on the spot, not an
-- agent's proposal, and its kinds are the C5 contract's.

-- Approves the order as the person reviewed it (p_change_seq, from app.pos_sales_gaps), so its
-- held facts can be projected. `changed` (nothing written) when the order moved since: the
-- person never saw that version, so a skim pushed between the list and the click is not approved
-- (security review N1). `not_held` unless its gap says `held: ...`. Answers {code, location_id,
-- flags}. The audit row carries what the order counted for before (its ticket's status, total
-- and payments, or none) and what it is now (the order's status, total and live payments).
-- TODO: #318 clearing a merge whose lines were not voided counts them in this order and in the target.
create function app.pos_sales_clear_hold(p_tenant_id uuid, p_order_id uuid, p_change_seq bigint, p_user_id uuid)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  loc uuid;
  seq bigint;
  why text;
  g record;
  held text[];
  was jsonb;
  now_is jsonb;
begin
  select o.location_id into loc from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if not found then
    return jsonb_build_object('code', 'not_found');
  end if;
  why := app.pos_sales_approver(p_tenant_id, loc, p_user_id);
  if why = 'not_member' then
    return jsonb_build_object('code', 'not_found');
  elsif why is not null then
    insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, after)
    values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.hold_refused', 'pos_order', p_order_id,
            jsonb_build_object('reason', why));
    return jsonb_build_object('code', 'forbidden', 'reason', why);
  end if;
  perform app.lock_sync(p_tenant_id, loc);
  select o.change_seq into seq from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  if seq is distinct from p_change_seq then
    return jsonb_build_object('code', 'changed', 'change_seq', seq);
  end if;
  select x.reason, x.detail into g from public.pos_sales_gap x where x.tenant_id = p_tenant_id and x.order_id = p_order_id;
  if g.reason is null or g.reason not like 'held: %' then
    return jsonb_build_object('code', 'not_held');
  end if;
  held := app.pos_sales_hold(p_tenant_id, p_order_id);
  select jsonb_build_object('status', s.status, 'total', s.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.payment y where y.tenant_id = s.tenant_id and y.ticket_id = s.id))
    into was
  from public.sale_ticket s where s.tenant_id = p_tenant_id and s.id = app.pos_sales_fact_id(p_tenant_id, 'order', p_order_id);
  select jsonb_build_object('status', o.status, 'total', o.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.pos_payment y
                    where y.tenant_id = o.tenant_id and y.order_id = o.id and y.reversal_at is null))
    into now_is
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  insert into public.pos_sales_hold_clear as c (tenant_id, location_id, order_id, change_seq, flags, cleared_by)
  values (p_tenant_id, loc, p_order_id, seq, held, p_user_id)
  on conflict (tenant_id, order_id) do update
    set change_seq = excluded.change_seq, flags = excluded.flags, cleared_by = excluded.cleared_by;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.hold_cleared', 'pos_order', p_order_id,
          jsonb_build_object('reason', g.reason, 'detail', g.detail, 'ticket', was),
          jsonb_build_object('change_seq', seq, 'flags', to_jsonb(held), 'order', now_is));
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'flags', to_jsonb(held));
end
$$;

-- Sets (null: removes) a location's cut-over date. Answers {code, before, after, from, to}:
-- `set` with the business dates the caller re-projects (from the earlier of the two dates to
-- the day before the later one; when one is null, to the location's business tomorrow, past
-- which no order has facts); `unchanged` writes nothing. Refused, with an audit row:
-- - `sr_sales_on_or_after`: an applied SR sales batch of the location covers the new date or a
--   later day (those days would count twice or lose their SR data);
-- - `held_orders`: a day that would go back to SR (moved later, or removed) has a held order.
--   Its kept facts would be removed, and moving the date back would not restore them, because
--   a held order is never re-written (security review N4). Clear or review those holds first;
-- - `too_many_orders`: the re-project would read more than p_max_orders orders, all under the
--   location's sync lock, which stalls its pushes (security review N6).
-- The audit row of a change says how many POS tickets of the days going back to SR it removes
-- and the total of the paid ones (security review N8).
create function app.pos_sales_set_cutover(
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

-- 6. A POS day's batch follows its orders ------------------------------------------------------------
-- Neither a rollback (an approved `import_batch.rollback`) nor an apply of another batch of its
-- slice may take it out of `applied`: its tickets would vanish from the readers, and the next
-- projection would start a new batch holding only the orders it touched. The orders are fixed in
-- Tamal (void, cancel, reopen) and the facts follow.
create function app.pos_batch_stays_applied() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'batch % holds a POS day''s sales: it follows its orders and is never rolled back or replaced; correct the orders in Tamal', old.id
    using errcode = '55000';
end
$$;
create trigger pos_batch_stays_applied before update of status on public.import_batch
  for each row when (old.parser = 'tamal_pos@v1' and old.status = 'applied' and new.status is distinct from old.status)
  execute function app.pos_batch_stays_applied();

-- From a location's cut-over date on its sales come from Tamal: no SR batch of those days becomes
-- applied, whether the loader applies it, a manager approves one that waited for review, or a
-- rollback restores an older one. The loader refuses such a report up front
-- (mermia_api.ingestion.loader, `period.after_cutover`); this catches what was staged before the
-- date was set, and an apply racing a date change: it takes the location's sync lock first, the
-- lock app.pos_sales_set_cutover holds while it checks the SR batches and writes the date, so
-- each sees the other's commit (security review N5, skeptic N3). The loader's own early check
-- reads without the lock; this one decides. Lock order: the loader and app.apply_batch hold the
-- slice's advisory lock, then take this one; a push and a date change take only this one.
-- TODO: #316 rare deadlock: an import that creates menu items holds this counter, then the deferred
-- record_catalog_change locks every location's counter in id order, against a concurrent catalog write.
-- SECURITY DEFINER: whoever applies a batch may lock the sequence.
create function app.pos_sales_sr_guard() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  cut date;
begin
  if new.slice_key is null or new.slice_key !~ '^[^:]+:[^:]+:\d{4}-\d{2}-\d{2}:\d{4}-\d{2}-\d{2}$' then
    return new;
  end if;
  perform app.lock_sync(new.tenant_id, new.location_id);
  select c.cutover_date into cut from public.pos_sales_cutover c
  where c.tenant_id = new.tenant_id and c.location_id = new.location_id;
  if cut is not null and split_part(new.slice_key, ':', 4)::date >= cut then
    raise exception 'batch % covers days on or after %, the location''s cut-over date: its sales come from Tamal, not SR', new.id, cut
      using errcode = '55000';
  end if;
  return new;
end
$$;
create trigger pos_sales_sr_guard before insert or update of status on public.import_batch
  for each row when (new.status = 'applied' and new.parser <> 'tamal_pos@v1' and new.location_id is not null)
  execute function app.pos_sales_sr_guard();

revoke all on function
  app.pos_sales_gap_note(uuid, uuid, uuid, date, text, text), app.pos_sales_fact_id(uuid, text, uuid),
  app.pos_sales_window(uuid, uuid), app.pos_sales_bounds(uuid, uuid, date, uuid, jsonb),
  app.pos_sales_batch(uuid, uuid, date), app.pos_sales_lines(uuid, jsonb),
  app.pos_order_live(uuid, uuid), app.pos_sales_hold(uuid, uuid), app.pos_sales_sr_from(uuid, uuid, date),
  app.pos_sales_approver(uuid, uuid, uuid), app.pos_sales_remove(uuid, uuid),
  app.pos_sales_project(uuid, uuid, uuid, jsonb), app.pos_project_order(uuid, uuid, jsonb),
  app.pos_reproject_order(uuid, uuid, jsonb), app.pos_sales_refused(uuid, uuid, text),
  app.pos_sales_orders(uuid, uuid, uuid, date, date), app.pos_sales_gaps(uuid, uuid, date, date),
  app.pos_sales_clear_hold(uuid, uuid, bigint, uuid), app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer),
  app.pos_batch_stays_applied(), app.pos_sales_sr_guard()
  from public;
grant execute on function
  app.pos_project_order(uuid, uuid, jsonb), app.pos_reproject_order(uuid, uuid, jsonb),
  app.pos_sales_refused(uuid, uuid, text), app.pos_sales_orders(uuid, uuid, uuid, date, date),
  app.pos_sales_gaps(uuid, uuid, date, date),
  app.pos_sales_clear_hold(uuid, uuid, bigint, uuid), app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer)
  to service_role;

-- 7. No TRUNCATE and no TRIGGER for the backend on this migration's tables (#311, as
-- 20261208180000_pos_revoke_truncate_trigger_rest.sql did for the other POS tables) ---------------
-- Supabase's default privileges give service_role both. TRUNCATE would skip the row grants and
-- wipe the gaps, the cut-over dates or the cleared holds unaudited; a trigger the backend created
-- would run as the table owner inside the definer functions above. Nothing that runs as
-- service_role does either; migrations and tests run as postgres. pgTAP 52 checks it.
revoke truncate, trigger on public.pos_sales_gap, public.pos_sales_cutover, public.pos_sales_hold_clear
  from service_role;
