-- TM-337: a 0-total paid ticket kept only for its voids counts as no ticket.
--
-- An order paid, then emptied (every line voided, its payments reversed) and merged away keeps a
-- paid ticket with total 0 so its voids stay in the facts (TM-333, TM-339). The readers counted it
-- as a ticket: the day's tickets and guests went up, the average ticket went down, and its waiter,
-- channel, hour and payment method got an extra ticket. Net sales were right.
--
-- Now such a ticket is marked sale_ticket.voids_only (written only by app.pos_sales_project, for
-- an emptied merged-away order), and every reader of paid tickets leaves it out:
-- - app.v_ticket_days (the day's net sales, tickets, guests and discounts, so app.v_daily_sales,
--   app.sales_totals, app.metric_value: tickets, guests, avg_ticket; compare_* and summaries);
-- - app.v_daily_sales and app.v_item_sales_daily, where they ask whether a day has a paid ticket
--   (a day whose only paid ticket is voids_only keeps its aggregate grain);
-- - app.paid_tickets (the staff, channel, hour and payment method breakdowns, discount detail).
-- Its void lines stay in sale_line (is_void), as before. A cancelled ticket kept the same way is
-- marked too and still counts in the cancellations, which read only cancelled tickets. A fully
-- voided paid order that was never merged away is not marked: it counts as a ticket, as before.
-- Decision: docs/decisions/pos-sync.md, 2026-12-08 "A ticket kept only for its voids counts as no
-- ticket" (proposed).

alter table public.sale_ticket add column voids_only boolean not null default false;

-- As 20261019200000_read_rpcs_first4.sql, leaving out voids_only tickets.
create or replace view app.v_ticket_days with (security_invoker = true) as
select t.tenant_id, t.location_id, t.business_date,
       sum(t.total)::bigint as net_sales,
       count(*)::bigint as tickets,
       case when bool_and(t.guests is not null) then sum(t.guests)::bigint end as guests,
       (sum(t.discount) + coalesce(sum(ld.discount), 0))::bigint as discounts
from public.sale_ticket t
join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
left join lateral (
  select sum(l.discount) as discount from public.sale_line l
  where l.tenant_id = t.tenant_id and l.ticket_id = t.id and not l.is_void
) ld on true
where b.status = 'applied' and t.status = 'paid' and not t.voids_only
group by t.tenant_id, t.location_id, t.business_date;

create or replace view app.v_daily_sales with (security_invoker = true) as
select d.tenant_id, d.location_id, d.business_date, 'ticket'::text as grain,
       d.net_sales, d.tickets, d.guests, d.discounts,
       case when a.location_id is not null then a.cancellations_amount else coalesce(c.amount, 0)::bigint end
         as cancellations_amount,
       case when a.location_id is not null then a.cancellations_count else coalesce(c.n, 0)::bigint end
         as cancellations_count
from app.v_ticket_days d
left join app.v_daily_agg a
  on a.tenant_id = d.tenant_id and a.location_id = d.location_id and a.business_date = d.business_date
left join lateral (
  select sum(t.total) as amount, count(*) as n
  from public.sale_ticket t
  join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
  where b.status = 'applied' and t.status = 'cancelled'
    and t.tenant_id = d.tenant_id and t.location_id = d.location_id and t.business_date = d.business_date
) c on true
union all
select a.tenant_id, a.location_id, a.business_date, 'aggregate',
       a.net_sales, a.tickets, a.guests, a.discounts, a.cancellations_amount, a.cancellations_count
from app.v_daily_agg a
where not exists (
  select 1 from public.sale_ticket t
  join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
  where t.tenant_id = a.tenant_id and t.location_id = a.location_id and t.business_date = a.business_date
    and t.status = 'paid' and not t.voids_only and b.status = 'applied');

create or replace view app.v_item_sales_daily with (security_invoker = true) as
select l.tenant_id, l.location_id, t.business_date, l.menu_item_id, 'ticket'::text as grain,
       sum(l.qty) as units, sum(l.net + l.discount)::bigint as gross, sum(l.discount)::bigint as discount,
       sum(l.net)::bigint as net
from public.sale_line l
join public.sale_ticket t on t.tenant_id = l.tenant_id and t.id = l.ticket_id
join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
where b.status = 'applied' and t.status = 'paid' and not t.voids_only and not l.is_void
group by l.tenant_id, l.location_id, t.business_date, l.menu_item_id
union all
select x.tenant_id, x.location_id, x.business_date, x.menu_item_id, 'aggregate',
       sum(x.units), sum(x.gross)::bigint, sum(x.discount)::bigint, sum(x.net)::bigint
from (
  select a.tenant_id, a.location_id, a.period_from as business_date, a.menu_item_id,
         a.units, a.gross, a.discount, a.net,
         dense_rank() over (partition by a.tenant_id, a.location_id, a.period_from
                            order by b.applied_at desc, b.id desc) as k
  from public.item_sales_agg a
  join public.import_batch b on b.tenant_id = a.tenant_id and b.id = a.batch_id
  where b.status = 'applied' and a.period_from = a.period_to
) x
where x.k = 1
  and not exists (
    select 1 from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
    where t.tenant_id = x.tenant_id and t.location_id = x.location_id and t.business_date = x.business_date
      and t.status = 'paid' and not t.voids_only and b.status = 'applied')
group by x.tenant_id, x.location_id, x.business_date, x.menu_item_id;

-- As 20261108090100_read_rpcs_sales.sql, leaving out voids_only tickets.
create or replace function app.paid_tickets(locs uuid[], d_from date, d_to date)
returns table (id uuid, location_id uuid, business_date date, total bigint, discount bigint, staff_id uuid,
               channel app.sale_channel, at timestamptz, timezone text)
language sql stable set search_path = ''
as $$
  select t.id, t.location_id, t.business_date, t.total, t.discount, t.staff_id, t.channel,
         coalesce(t.closed_at, t.opened_at), l.timezone
  from public.sale_ticket t
  join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id
  join public.location l on l.id = t.location_id
  where b.status = 'applied' and t.status = 'paid' and not t.voids_only
    and t.location_id = any (locs) and t.business_date between d_from and d_to
$$;

-- As 20261208220000_pos_merge_order.sql, writing voids_only (TM-337) with the ticket.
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
  -- ticket's voids count as no sale and no cancellation. A missing number gives no facts. A
  -- ticket kept here is voids_only (TM-337): no reader counts it as a paid ticket.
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
    channel, table_label, guests, staff_id, subtotal, discount, tax, tip, total, status, fiscal_status,
    voids_only)
  select tid, t, loc, src, p_order_id::text, b, day, (f ->> 'opened_at')::timestamptz,
         (f ->> 'closed_at')::timestamptz, (f ->> 'channel')::app.sale_channel, f ->> 'table_label',
         (f ->> 'guests')::int,
         (select st.id from public.staff st where st.tenant_id = t and st.id = (f ->> 'staff_id')::uuid),
         (f ->> 'subtotal')::bigint, (f ->> 'discount')::bigint, (f ->> 'tax')::bigint,
         (f ->> 'tip')::bigint, (f ->> 'total')::bigint, (f ->> 'status')::app.ticket_status,
         (f ->> 'fiscal_status')::app.fiscal_status, emptied
  from (select p_facts as f) x
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, opened_at = excluded.opened_at,
    closed_at = excluded.closed_at, channel = excluded.channel, table_label = excluded.table_label,
    guests = excluded.guests, staff_id = excluded.staff_id, subtotal = excluded.subtotal,
    discount = excluded.discount, tax = excluded.tax, tip = excluded.tip, total = excluded.total,
    status = excluded.status, fiscal_status = excluded.fiscal_status, voids_only = excluded.voids_only
  where s.tenant_id = t
    and (s.source_id, s.batch_id, s.opened_at, s.closed_at, s.channel, s.table_label, s.guests,
         s.staff_id, s.subtotal, s.discount, s.tax, s.tip, s.total, s.status, s.fiscal_status,
         s.voids_only)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.opened_at, excluded.closed_at, excluded.channel,
         excluded.table_label, excluded.guests, excluded.staff_id, excluded.subtotal, excluded.discount,
         excluded.tax, excluded.tip, excluded.total, excluded.status, excluded.fiscal_status,
         excluded.voids_only);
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
