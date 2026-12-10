-- TM-318 (#318): clearing a merge whose lines were not voided counts them once, in the order they
-- went into.
--
-- An order A merged into B while a second tablet closes A and takes payment P, with a merge that
-- did not void A's lines (they were rung again on B), is held `merged_into` (TM-291 round 5). Once
-- a manager cleared it, app.pos_sales_project wrote A as it stood: A paid 7300 and B 7300, so the
-- day counted 14,600 for 7300 of food. The held row tells the person "Mientras no la revises, puede
-- contarse dos veces": after the review it must count once.
--
-- Lines move only when a person approved exactly that: the move is decided when the hold is cleared
-- and kept with the clearance, never by a later re-project on its own.
-- 1. app.pos_sales_merge_target: the order a merged-away order names (the one the person is shown),
--    when it is at the same location, not the order itself, not merged away, closed, and counted:
--    its paid ticket is written (inside the window and the bounds, from the cut-over date on) and
--    it has no row in the reconcile but `payments_differ`; null otherwise. A chain of merges
--    (A into B, B into C) gives null: the lines stay where they are.
-- 2. pos_sales_hold_clear.merge_target: a clearance of a closed order whose row the person saw as
--    `held: merged_into` records (1) as it stands then (null when there is none; section 4,
--    app.pos_sales_clear_hold).
-- 3. app.pos_sales_project, on the write a clearance allows:
--    - a closed merged-away order with live lines whose clearance recorded a merge_target leaves
--      those lines out: they count there, as when the merge voids them. Its voids, payments and
--      tip stay, its total is 0, and it keeps a `merged_away` row naming the order and what the
--      lines were worth, until a person acknowledges it (TM-338); with no payment its ticket is
--      voids_only (TM-337);
--    - one whose recorded merge_target is no longer what (1) finds (the row showed another flag
--      first, the order was stored, closed or counted after the clearance, or it stopped
--      counting: reopened, cancelled, held), is held again as `held: merged_into`, keeping the
--      facts the clearance wrote: a person clears it again, and the lines move or come back;
--    - otherwise its lines stay, as before (a merge into an order this location does not have
--      keeps the sale: TM-291 round 3 R3-1).
-- 5. app.pos_sales_gaps: a cleared order of the second kind is listed `stale` (whatever row it has
--    besides a hold or the cut-over), so the hourly re-project (TM-313) holds it for a person.
-- Nothing else changes:
-- - while held, the facts keep their last clean version, as before;
-- - a cancelled order keeps its whole cancellation (a cancellation is no sale, so nothing counts
--   twice in sales, and lowering it would hide a theft signal);
-- - whether a cleared merged-away order is held again on its next change (#317) is untouched: the
--   hold check for a change runs as before; the second case above holds no change, only a merge the
--   person has not approved.
-- Decision: docs/decisions/pos-sync.md, 2026-12-09 "A cleared merge counts its unvoided lines once,
-- in the order they went into" (proposed).

-- 1. ------------------------------------------------------------------------------------------------
create function app.pos_sales_merge_target(p_tenant_id uuid, p_location_id uuid, p_order_id uuid)
returns uuid
language sql stable set search_path = ''
as $$
  select m.id
  from public.pos_order o
  join public.pos_order m
    on m.tenant_id = o.tenant_id and m.location_id = o.location_id and m.id = o.merged_into_order_id
  join public.sale_ticket s on s.tenant_id = m.tenant_id and s.id = app.pos_sales_fact_id(m.tenant_id, 'order', m.id)
  where o.tenant_id = p_tenant_id and o.location_id = p_location_id and o.id = p_order_id
    and m.id <> o.id and m.merged_into_order_id is null and m.status = 'closed'
    and s.status = 'paid' and not s.voids_only
    and not exists (select 1 from public.pos_sales_gap g
                    where g.tenant_id = m.tenant_id and g.order_id = m.id and g.reason <> 'payments_differ')
$$;
revoke all on function app.pos_sales_merge_target(uuid, uuid, uuid) from public;

-- 2. ------------------------------------------------------------------------------------------------
alter table public.pos_sales_hold_clear add column merge_target uuid;

-- 3. As 20261208220100_pos_voids_only_ticket.sql, moving a cleared merged-away order's live lines
-- only as its clearance recorded. ------------------------------------------------------------------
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
  moved_n integer := 0;
  moved_worth numeric := 0;
  no_sale boolean;
  cleared boolean;
  approved uuid;
  unapproved boolean := false;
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
  select true, c.merge_target into cleared, approved from public.pos_sales_hold_clear c
  where c.tenant_id = t and c.order_id = p_order_id and c.change_seq = seq;
  cleared := coalesce(cleared, false);
  -- TM-318: cleared, but where its live lines go is no longer what the person approved.
  unapproved := cleared and 'merged_into' = any (held) and st = 'closed'
                and exists (select 1 from public.pos_order_line l
                            where l.tenant_id = t and l.order_id = p_order_id
                              and l.void_at is null and l.superseded_by is null)
                and approved is distinct from app.pos_sales_merge_target(t, loc, p_order_id);
  if cardinality(held) > 0 and (not cleared or unapproved) then
    select coalesce(sum(y.amount), 0) into paid from public.pos_payment y
    where y.tenant_id = t and y.order_id = p_order_id and y.reversal_at is null;
    if unapproved then
      perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'held: merged_into',
        format('flagged %s, cleared; merged into order %s, which %s count its lines: its facts keep the cleared '
               'version until it is cleared again; live payments %s of a total of %s centavos',
               array_to_string(held, ', '), target,
               case when approved is null then 'may now also' else 'no longer can' end, paid, o_total));
      return 'held: merged_into';
    elsif 'merged_into' = any (held) then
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

  -- TM-318: a merged-away order with live lines gets here only once its hold was cleared. When the
  -- clearance approved where its lines went (approved), they count there only: a paid ticket keeps
  -- its voids, payments and tip, with a live total of 0. Without that, its lines stay (round 3
  -- R3-1); a cancelled ticket keeps its whole cancellation. Amounts are read as numeric (no cast
  -- here can overflow before the bounds below).
  if target is not null and not emptied and cleared and approved is not null and st = 'closed'
     and p_facts ->> 'status' = 'paid' then
    select count(*), coalesce(sum((j ->> 'net')::numeric), 0) into moved_n, moved_worth
    from jsonb_array_elements(p_facts -> 'lines') j where not coalesce((j ->> 'is_void')::boolean, false);
    if moved_n > 0 then
      p_facts := p_facts || jsonb_build_object(
        'lines', (select coalesce(jsonb_agg(x.j order by x.k), '[]'::jsonb)
                  from jsonb_array_elements(p_facts -> 'lines') with ordinality x(j, k)
                  where coalesce((x.j ->> 'is_void')::boolean, false)),
        'subtotal', 0, 'discount', 0, 'tax', 0, 'total', 0);
    end if;
  end if;
  -- TM-337's voids_only: an emptied merged-away order, or one whose lines moved and that took no
  -- payment: its ticket counts as no ticket. One that took a payment stays a ticket, so its payment
  -- stays in the payment readers.
  no_sale := emptied or (moved_n > 0 and jsonb_array_length(p_facts -> 'payments') = 0);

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
         (f ->> 'fiscal_status')::app.fiscal_status, no_sale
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
      format('%s line(s) of a menu item the tenant does not have are left out', left_out)
      || case when moved_n > 0
              then format('; merged into order %s and cleared: %s line(s) not voided here count there', approved, moved_n)
              else '' end);
    return 'unknown_item';
  end if;
  paid := (select coalesce(sum((j ->> 'amount')::numeric), 0) from jsonb_array_elements(p_facts -> 'payments') j);
  -- TM-318: a cleared order whose lines moved stays listed until a person marks it as seen
  -- (TM-338), naming where its lines count and the payments it keeps.
  if moved_n > 0 then
    perform app.pos_sales_gap_note(t, loc, p_order_id, day, 'merged_away',
      format('merged into order %s and cleared: its %s line(s) not voided here, worth %s centavos, count '
             'there; the ticket keeps its voids and its payments of %s centavos and counts no sale',
             approved, moved_n, moved_worth, paid));
    return 'merged_away';
  end if;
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

-- 4. As 20261208200000_pos_sales_facts.sql, plus: a clearance of a closed order whose row the
-- person saw as `held: merged_into` records where its live lines go (merge_target, null when there
-- is nowhere), and the audit row says so. What the person was shown is the gap row they cleared. --
create or replace function app.pos_sales_clear_hold(p_tenant_id uuid, p_order_id uuid, p_change_seq bigint, p_user_id uuid)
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
  moves_to uuid;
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
  if g.reason = 'held: merged_into'
     and exists (select 1 from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id and o.status = 'closed') then
    moves_to := app.pos_sales_merge_target(p_tenant_id, loc, p_order_id);
  end if;
  select jsonb_build_object('status', s.status, 'total', s.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.payment y where y.tenant_id = s.tenant_id and y.ticket_id = s.id))
    into was
  from public.sale_ticket s where s.tenant_id = p_tenant_id and s.id = app.pos_sales_fact_id(p_tenant_id, 'order', p_order_id);
  select jsonb_build_object('status', o.status, 'total', o.total,
           'paid', (select coalesce(sum(y.amount), 0) from public.pos_payment y
                    where y.tenant_id = o.tenant_id and y.order_id = o.id and y.reversal_at is null))
    into now_is
  from public.pos_order o where o.tenant_id = p_tenant_id and o.id = p_order_id;
  insert into public.pos_sales_hold_clear as c (tenant_id, location_id, order_id, change_seq, flags, cleared_by, merge_target)
  values (p_tenant_id, loc, p_order_id, seq, held, p_user_id, moves_to)
  on conflict (tenant_id, order_id) do update
    set change_seq = excluded.change_seq, flags = excluded.flags, cleared_by = excluded.cleared_by,
        merge_target = excluded.merge_target;
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (p_tenant_id, p_user_id, 'user', 'web', 'pos_sales.hold_cleared', 'pos_order', p_order_id,
          jsonb_build_object('reason', g.reason, 'detail', g.detail, 'ticket', was),
          jsonb_build_object('change_seq', seq, 'flags', to_jsonb(held), 'order', now_is)
            || case when moves_to is not null then jsonb_build_object('lines_count_in', moves_to) else '{}'::jsonb end);
  return jsonb_build_object('code', 'cleared', 'location_id', loc, 'flags', to_jsonb(held));
end
$$;

-- 5. As 20261209200000_pos_cutover_batches.sql, plus: a closed merged-away order with live lines,
-- cleared at its present change_seq with a merge_target that is no longer what
-- app.pos_sales_merge_target finds, is listed `stale`, whatever row it has besides a hold, the
-- cut-over or `refused` (an acknowledged merged_away row too): the hourly re-project then holds it
-- as `held: merged_into` for a person to clear again. ----------------------------------------------
create or replace function app.pos_sales_gaps(
  p_tenant_id uuid, p_location_id uuid default null, p_from date default null, p_to date default null
) returns table (order_id uuid, location_id uuid, business_date date, reason text, detail text, change_seq bigint)
language sql stable security definer set search_path = ''
as $$
  select x.id, x.location_id, x.business_date,
         case when x.pending then 'cut-over pending'
              when x.moved_late then 'stale'
              else coalesce(x.reason, case when x.ticket_status is null then 'missing' else 'stale' end) end,
         case when x.pending then 'the location''s Tamal start date moved; this order is re-counted shortly'
              when x.moved_late
                then 'cleared, but where its lines count changed since (the order it was merged into): held '
                     'again shortly for a person to clear'
              else coalesce(x.detail, case when x.ticket_status is null then 'a closed or cancelled order has no ticket'
                                           else 'the ticket does not say what its order says' end) end,
         x.change_seq
  from (
    select o.id, o.location_id, o.business_date, o.status, o.change_seq,
           o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id) as emptied,
           s.status as ticket_status, g.reason, g.detail,
           g.reason = 'merged_away' and g.acknowledged_seq is not distinct from o.change_seq as acknowledged,
           q.id is not null and (o.status <> 'open' or s.status is not null or g.reason is not null) as pending,
           coalesce(o.merged_into_order_id is not null and o.status = 'closed' and s.status = 'paid'
                    and (g.reason is null
                         or not (g.reason like 'held: %' or g.reason in ('before cut-over', 'refused')))
                    and exists (select 1 from public.pos_order_line l
                                where l.tenant_id = o.tenant_id and l.order_id = o.id
                                  and l.void_at is null and l.superseded_by is null)
                    and exists (select 1 from public.pos_sales_hold_clear c
                                where c.tenant_id = o.tenant_id and c.order_id = o.id
                                  and c.change_seq = o.change_seq
                                  and c.merge_target is distinct from
                                      app.pos_sales_merge_target(o.tenant_id, o.location_id, o.id)),
                    false) as moved_late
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
     or x.moved_late
     or (not coalesce(x.acknowledged, false)
         and (x.reason is not null
              or (x.ticket_status is null and not x.emptied and x.status <> 'open')
              or (x.ticket_status is not null
                  and (x.emptied or x.status = 'open' or (x.status = 'closed') <> (x.ticket_status = 'paid')))))
  order by x.business_date, x.id
$$;
