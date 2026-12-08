-- TM-339: "closed or cancelled before the merge" is the order the server received them in.
--
-- TM-333 (20261208210000_pos_merged_away_voids.sql) kept the voids of an emptied merged-away order
-- when its closed_at or cancelled_at was at or before its last merged_out event. Those are device
-- clocks: a merge and an end stamped with the same instant, an end from a tablet whose clock is
-- behind, or a merge with no merged_out event all kept the source's facts. For a normal table
-- merge (A's lines voided on A and rung on B) that counted A's lines as a cancellation of A while
-- B sold them, or left a 0-total paid ticket and a merged_away gap (round-2 review of TM-333, N1).
--
-- Now the server records, on the order, the location's change sequence (app.next_sync_seq, the
-- order's change_seq) of the write that first stored each of the two facts:
-- - merged_seq: the write that first stored merged_into_order_id (set once, contract 03 5.1);
-- - ended_seq: the write that first stored the order's present end (closed or cancelled at its
--   present reopen_count); null while it is open, a new one after a reopening.
-- An emptied merged-away order keeps its facts only when ended_seq < merged_seq: the close or the
-- cancel reached the server in an earlier write than the merge. A merge that came first is the
-- merge of an open order: no facts, no gap. When one write (one push) brought both, the server's
-- order says nothing, but one tablet's own events are in its own clock's order: the order keeps
-- its facts when its latest closed or cancelled event and its first merged_out event come from
-- the same device and the end is strictly earlier (app.pos_order_ended_before_merge_on_device).
-- Two devices, equal instants or a missing event: the merge of an open order. Without either
-- number (a row this migration could not date) the same. One more exception in the same write:
-- a closed order that took a payment (since reversed) keeps its voids, because a paid ticket's
-- voids are never a sale or a cancellation (TM-337 makes it count as no ticket either), and a
-- normal merge of an open table takes no payment on the source. Different devices' clocks, and
-- closed_at or cancelled_at, are never compared. Rows this migration backfills carry equal
-- numbers, so they are decided like one push at their next re-project.
-- Decision: docs/decisions/pos-sync.md, 2026-12-08 "The server's order decides what a merged-away
-- order keeps" (proposed).

-- Both are set only by the trigger touch_sync_steps below.
alter table public.pos_order add column ended_seq bigint, add column merged_seq bigint;
select app.tag('public.pos_order', 'unit=sequence', array['ended_seq', 'merged_seq']);

-- Stored orders: the best the server knows is their present change_seq (no later write is older).
-- An order already merged and ended gets the same number twice: the merge of an open order.
-- The order's own triggers stay off, so its change_seq, updated_at and the pulls do not move.
alter table public.pos_order disable trigger user;
update public.pos_order o
set ended_seq = case when o.status <> 'open' then o.change_seq end,
    merged_seq = case when o.merged_into_order_id is not null then o.change_seq end
where o.status <> 'open' or o.merged_into_order_id is not null;
alter table public.pos_order enable trigger user;

-- BEFORE INSERT OR UPDATE, named to run after touch_sync (triggers run in name order), so
-- new.change_seq is already this write's number. What a writer sent in either column is ignored.
-- It never refuses a write, so touch_sync still takes the number after every guard (pgTAP 50).
create function app.pos_order_steps() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    new.merged_seq := case when new.merged_into_order_id is not null then new.change_seq end;
    new.ended_seq := case when new.status <> 'open' then new.change_seq end;
    return new;
  end if;
  new.merged_seq := case when new.merged_into_order_id is not null then coalesce(old.merged_seq, new.change_seq) end;
  new.ended_seq := case when new.status = 'open' then null
                        when old.status = 'open' or old.reopen_count <> new.reopen_count then new.change_seq
                        else coalesce(old.ended_seq, new.change_seq) end;
  return new;
end
$$;
create trigger touch_sync_steps before insert or update on public.pos_order
  for each row execute function app.pos_order_steps();
revoke all on function app.pos_order_steps() from public;

-- In one write the server cannot order the end and the merge, but the tablet that did both can:
-- its own events are in its own clock's order. True only when the order's latest end-or-reopen
-- event is a `closed` or `cancelled` event matching its present status, and it comes from the
-- same device as the order's first `merged_out` event, strictly earlier on that device's clock.
-- Two devices, equal instants or a missing event answer false: no facts, the safe way.
create function app.pos_order_ended_before_merge_on_device(t uuid, p_order_id uuid, st app.order_status)
returns boolean
language sql stable set search_path = ''
as $$
  select coalesce((
    select e.kind::text = st::text and e.device_id = m.device_id and e.at < m.at
    from (select x.device_id, x.at from public.pos_order_event x
          where x.tenant_id = t and x.order_id = p_order_id and x.kind = 'merged_out'
          order by x.at, x.id limit 1) m
    cross join (select x.kind, x.device_id, x.at from public.pos_order_event x
                where x.tenant_id = t and x.order_id = p_order_id
                  and x.kind in ('closed', 'cancelled', 'reopened')
                order by x.at desc, x.id desc limit 1) e
  ), false)
$$;
revoke all on function app.pos_order_ended_before_merge_on_device(uuid, uuid, app.order_status) from public;

-- As 20261208210000_pos_merged_away_voids.sql, with TM-333 step 1 decided by the two numbers
-- above and, in the same write, the device's own order (TM-339), and step 2's detail saying
-- which way the order kept its voids.
create or replace function app.pos_sales_project(t uuid, loc uuid, p_order_id uuid, p_facts jsonb) returns text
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
  emptied boolean;
  voids record;
  st app.order_status;
  e_seq bigint;
  m_seq bigint;
  ended_first boolean;
begin
  select o.business_date, o.change_seq, o.merged_into_order_id, o.total, o.status, o.ended_seq, o.merged_seq
    into day, seq, target, o_total, st, e_seq, m_seq
  from public.pos_order o
  where o.tenant_id = t and o.location_id = loc and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this location', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  tid := app.pos_sales_fact_id(t, 'order', p_order_id);

  -- TM-333 (1), decided as TM-339 says: an order merged away with no live line or payment has
  -- facts only when its close or cancel reached the server in an earlier write than its merge
  -- (ended_seq < merged_seq), or in the same write when the same device's end event comes
  -- strictly before its merged_out event; then its voids stay (below). A merge that came first,
  -- or in the same write without that, is the normal merge of two tables: its lines count in the
  -- order they went into, and the source has no facts, so they never count as its cancellation.
  -- In the same write, a closed order that took a payment (now reversed) keeps its voids: a paid
  -- ticket's voids count as no sale and no cancellation. A missing number gives no facts.
  -- TODO: #337 a 0-total paid ticket kept here counts as a ticket, with its guests.
  emptied := target is not null and not app.pos_order_live(t, p_order_id);
  if emptied and p_facts is not null then
    ended_first := coalesce(e_seq < m_seq, false)
      or (coalesce(e_seq = m_seq, false) and app.pos_order_ended_before_merge_on_device(t, p_order_id, st));
    if not ended_first and not (coalesce(e_seq = m_seq, false) and st = 'closed'
                          and exists (select 1 from public.pos_payment y
                                      where y.tenant_id = t and y.order_id = p_order_id)) then
      p_facts := null;
    end if;
  end if;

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
  -- TM-333 (2): the ticket of an emptied merged-away order is whole, but a person should see that
  -- its voids stay there while its lines count in the order it went into. Until #170 says how the
  -- app moves lines, the lines voided to move them are among these voids, so the detail says so.
  if emptied then
    select count(*) as n, coalesce(sum((j ->> 'net')::bigint), 0) as worth into voids
    from jsonb_array_elements(p_facts -> 'lines') j where (j ->> 'is_void')::boolean;
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'merged_away',
      format('merged into order %s %s: the ticket keeps its %s voided line(s) (voids, or '
             'lines moved there), worth %s centavos, and counts no sale',
             target, case when ended_first then format('after it was %s', st)
                          else 'in the push that closed it, after a payment was taken and reversed' end,
             voids.n, voids.worth));
    return 'merged_away';
  end if;
  delete from public.pos_sales_gap g where g.tenant_id = t and g.order_id = p_order_id;
  return null;
end
$$;
revoke all on function app.pos_sales_project(uuid, uuid, uuid, jsonb) from public;
