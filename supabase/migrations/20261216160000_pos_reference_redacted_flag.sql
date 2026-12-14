-- #862: the flag `reference_redacted` (tamal_contracts.pos.SyncFlag, contract v0.45.0).
--
-- The push masks a card number or a CLABE found in a payment's reference (tamal_pos_core.references)
-- and flags the order. The flag is one the database accepts (app.sync_flags, the list that
-- app.is_sync_flags checks on pos_order, pos_shift, pos_cash_movement and pos_pin_session). It holds
-- nothing: app.pos_sales_hold and the held-sales reasons are unchanged, the sale counts as before.

-- As 20261210200000_pos_price_changed_hold.sql part 2, plus reference_redacted after price_changed.
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified', 'price_changed', 'reference_redacted']
$$;

-- A payment's reference may change once written, for the masking of a card number or a CLABE (the
-- write below sets it; only the backend writes this table). As 20261202100000_pos_tables.sql part
-- "the proof travels with the authorization", plus `reference` always allowed.
drop trigger guard_fact_update on public.pos_payment;
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    'reference',
    'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_authorization_proof,reversal_reason_code,reversal_note');

-- The write of an order: as 20261216140000_pos_line_price_approval_verified.sql, except that a stored
-- payment's `reference` is also updated when the merge masked it (the merge masks a card number or a
-- CLABE of the stored order too, so a row written before the rule is masked by the next push that
-- names its order). The only other change is the comment above the payment upsert.
create or replace function app.pos_push_write_order(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  oid constant uuid := (p_doc ->> 'id')::uuid;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  perform app.pos_push_refuse_elsewhere(loc, p_doc);
  perform app.pos_push_order_ids_free(t, loc, p_doc);

  before := app.pos_order_document(t, oid);
  -- a merge can renumber the checks and point a line at a line written later in this call
  set constraints public.pos_check_seq_key, public.pos_order_line_superseded_by_fkey deferred;

  insert into public.pos_order as o (
    id, tenant_id, location_id, business_date, folio, channel, table_id, table_label, guests, status,
    split_mode, reopen_count, opened_at, opened_by, assigned_to, device_id, closed_at, cancelled_at,
    merged_into_order_id, note, discount, subtotal, discount_total, tax, total, tip, paid, flags,
    client_updated_at, change_seq, table_changed_at, guests_changed_at, assigned_to_changed_at,
    note_changed_at, channel_changed_at, discount_changed_at, split_changed_at)
  select oid, t, loc, (d ->> 'business_date')::date, d ->> 'folio', (d ->> 'channel')::app.sale_channel,
         (d ->> 'table_id')::uuid, d ->> 'table_label', (d ->> 'guests')::int,
         (d ->> 'status')::app.order_status, (d ->> 'split_mode')::app.split_mode,
         (d ->> 'reopen_count')::int, (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid,
         (d ->> 'assigned_to')::uuid, p_device_id, (d ->> 'closed_at')::timestamptz,
         (d ->> 'cancelled_at')::timestamptz, (d ->> 'merged_into_order_id')::uuid, d ->> 'note',
         nullif(d -> 'discount', 'null'), (d -> 'totals' ->> 'subtotal')::bigint,
         (d -> 'totals' ->> 'discount')::bigint, (d -> 'totals' ->> 'tax')::bigint,
         (d -> 'totals' ->> 'total')::bigint, (d -> 'totals' ->> 'tip')::bigint,
         (d -> 'totals' ->> 'paid')::bigint,
         array(select jsonb_array_elements_text(d -> 'flags')),
         (d ->> 'updated_at')::timestamptz, 0,
         (d -> 'changed_at' ->> 'table')::timestamptz, (d -> 'changed_at' ->> 'guests')::timestamptz,
         (d -> 'changed_at' ->> 'assigned_to')::timestamptz, (d -> 'changed_at' ->> 'note')::timestamptz,
         (d -> 'changed_at' ->> 'channel')::timestamptz, (d -> 'changed_at' ->> 'discount')::timestamptz,
         (d -> 'changed_at' ->> 'split')::timestamptz
  from (select p_doc as d) doc
  on conflict (id) do update set
    channel = excluded.channel, table_id = excluded.table_id, table_label = excluded.table_label,
    guests = excluded.guests, status = excluded.status, split_mode = excluded.split_mode,
    reopen_count = excluded.reopen_count, assigned_to = excluded.assigned_to,
    closed_at = excluded.closed_at, cancelled_at = excluded.cancelled_at,
    merged_into_order_id = excluded.merged_into_order_id, note = excluded.note,
    discount = excluded.discount, subtotal = excluded.subtotal, discount_total = excluded.discount_total,
    tax = excluded.tax, total = excluded.total, tip = excluded.tip, paid = excluded.paid,
    flags = excluded.flags, client_updated_at = excluded.client_updated_at,
    table_changed_at = excluded.table_changed_at, guests_changed_at = excluded.guests_changed_at,
    assigned_to_changed_at = excluded.assigned_to_changed_at, note_changed_at = excluded.note_changed_at,
    channel_changed_at = excluded.channel_changed_at, discount_changed_at = excluded.discount_changed_at,
    split_changed_at = excluded.split_changed_at
  where o.tenant_id = t and o.location_id = loc;

  insert into public.pos_check as c (
    id, tenant_id, location_id, order_id, seq, label, equal_part, equal_parts, in_split, status,
    fiscal_status, subtotal, discount_total, tax, total, tip, paid)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'seq')::int, j ->> 'label',
         (j -> 'equal_part' ->> 'part')::int, (j -> 'equal_part' ->> 'parts')::int,
         (j ->> 'in_split')::boolean, (j ->> 'status')::app.check_status,
         (j ->> 'fiscal_status')::app.fiscal_status, (j -> 'totals' ->> 'subtotal')::bigint,
         (j -> 'totals' ->> 'discount')::bigint, (j -> 'totals' ->> 'tax')::bigint,
         (j -> 'totals' ->> 'total')::bigint, (j -> 'totals' ->> 'tip')::bigint,
         (j -> 'totals' ->> 'paid')::bigint
  from jsonb_array_elements(p_doc -> 'checks') j
  on conflict (id) do update set
    seq = excluded.seq, equal_part = excluded.equal_part, equal_parts = excluded.equal_parts,
    in_split = excluded.in_split, status = excluded.status, fiscal_status = excluded.fiscal_status,
    subtotal = excluded.subtotal, discount_total = excluded.discount_total, tax = excluded.tax,
    total = excluded.total, tip = excluded.tip, paid = excluded.paid
  where c.tenant_id = t and c.order_id = oid
    and (c.seq, c.equal_part, c.equal_parts, c.in_split, c.status, c.fiscal_status, c.subtotal,
         c.discount_total, c.tax, c.total, c.tip, c.paid)
        is distinct from
        (excluded.seq, excluded.equal_part, excluded.equal_parts, excluded.in_split, excluded.status,
         excluded.fiscal_status, excluded.subtotal, excluded.discount_total, excluded.tax,
         excluded.total, excluded.tip, excluded.paid);

  -- What a line is never changes (the merge keeps the first version): only what may change is set.
  insert into public.pos_order_line as l (
    id, tenant_id, location_id, order_id, check_id, menu_item_id, name, short_name, sold_by_weight, qty,
    price, price_approved_at, price_approved_by, price_authorization_proof, price_approval_verified,
    tax_rate, modifiers, note, seat, station_id, created_at_device, created_by, device_id, sent_at,
    void_at, void_by, void_authorized_by, void_authorization_proof, void_reason_code, void_note,
    void_was_prepared, replaces_line_id, superseded_by, discount, check_changed_at,
    discount_changed_at, gross, discount_total, net, tax)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'check_id')::uuid, (j ->> 'menu_item_id')::uuid,
         j ->> 'name', j ->> 'short_name', (j ->> 'sold_by_weight')::boolean, (j ->> 'qty')::numeric,
         (j ->> 'price')::bigint,
         (j -> 'price_approval' ->> 'at')::timestamptz, (j -> 'price_approval' ->> 'authorized_by')::uuid,
         j -> 'price_approval' ->> 'authorization_proof',
         coalesce((j -> 'price_approval' ->> 'server_verified')::boolean, false),
         (j ->> 'tax_rate')::numeric, coalesce(j -> 'modifiers', '[]'), j ->> 'note', (j ->> 'seat')::int,
         (j ->> 'station_id')::uuid, (j ->> 'created_at')::timestamptz, (j ->> 'created_by')::uuid,
         p_device_id, (j ->> 'sent_at')::timestamptz,
         (j -> 'void' ->> 'at')::timestamptz, (j -> 'void' ->> 'by')::uuid,
         (j -> 'void' ->> 'authorized_by')::uuid, j -> 'void' ->> 'authorization_proof',
         j -> 'void' ->> 'reason_code', j -> 'void' ->> 'note', (j -> 'void' ->> 'was_prepared')::boolean,
         (j ->> 'replaces_line_id')::uuid, (j ->> 'superseded_by')::uuid, nullif(j -> 'discount', 'null'),
         (j -> 'changed_at' ->> 'check')::timestamptz, (j -> 'changed_at' ->> 'discount')::timestamptz,
         (j -> 'amounts' ->> 'gross')::bigint, (j -> 'amounts' ->> 'discount')::bigint,
         (j -> 'amounts' ->> 'net')::bigint, (j -> 'amounts' ->> 'tax')::bigint
  from jsonb_array_elements(p_doc -> 'lines') j
  on conflict (id) do update set
    check_id = excluded.check_id, check_changed_at = excluded.check_changed_at,
    discount = excluded.discount, discount_changed_at = excluded.discount_changed_at,
    gross = excluded.gross, discount_total = excluded.discount_total, net = excluded.net,
    tax = excluded.tax, superseded_by = excluded.superseded_by, sent_at = excluded.sent_at,
    void_at = excluded.void_at, void_by = excluded.void_by, void_authorized_by = excluded.void_authorized_by,
    void_authorization_proof = excluded.void_authorization_proof,
    void_reason_code = excluded.void_reason_code, void_note = excluded.void_note,
    void_was_prepared = excluded.void_was_prepared
  where l.tenant_id = t and l.order_id = oid
    and (l.check_id, l.check_changed_at, l.discount, l.discount_changed_at, l.gross, l.discount_total,
         l.net, l.tax, l.superseded_by, l.sent_at, l.void_at, l.void_by, l.void_authorized_by,
         l.void_authorization_proof, l.void_reason_code, l.void_note, l.void_was_prepared)
        is distinct from
        (excluded.check_id, excluded.check_changed_at, excluded.discount, excluded.discount_changed_at,
         excluded.gross, excluded.discount_total, excluded.net, excluded.tax, excluded.superseded_by,
         excluded.sent_at, excluded.void_at, excluded.void_by, excluded.void_authorized_by,
         excluded.void_authorization_proof, excluded.void_reason_code, excluded.void_note,
         excluded.void_was_prepared);

  -- A payment never changes except its reversal and, since #862, the masking of its reference.
  insert into public.pos_payment as p (
    id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip, tendered, change,
    reference, created_at_device, created_by, device_id, reversal_at, reversal_by,
    reversal_authorized_by, reversal_authorization_proof, reversal_reason_code, reversal_note)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'check_id')::uuid, (j ->> 'shift_id')::uuid,
         (j ->> 'method')::app.payment_method, (j ->> 'amount')::bigint, (j ->> 'tip')::bigint,
         (j ->> 'tendered')::bigint, (j ->> 'change')::bigint, j ->> 'reference',
         (j ->> 'created_at')::timestamptz, (j ->> 'created_by')::uuid, p_device_id,
         (j -> 'reversal' ->> 'at')::timestamptz, (j -> 'reversal' ->> 'by')::uuid,
         (j -> 'reversal' ->> 'authorized_by')::uuid, j -> 'reversal' ->> 'authorization_proof',
         j -> 'reversal' ->> 'reason_code', j -> 'reversal' ->> 'note'
  from jsonb_array_elements(p_doc -> 'payments') j
  on conflict (id) do update set
    reference = excluded.reference,
    reversal_at = excluded.reversal_at, reversal_by = excluded.reversal_by,
    reversal_authorized_by = excluded.reversal_authorized_by,
    reversal_authorization_proof = excluded.reversal_authorization_proof,
    reversal_reason_code = excluded.reversal_reason_code, reversal_note = excluded.reversal_note
  where p.tenant_id = t and p.order_id = oid
    and (p.reference, p.reversal_at, p.reversal_by, p.reversal_authorized_by,
         p.reversal_authorization_proof, p.reversal_reason_code, p.reversal_note)
        is distinct from
        (excluded.reference, excluded.reversal_at, excluded.reversal_by, excluded.reversal_authorized_by,
         excluded.reversal_authorization_proof, excluded.reversal_reason_code, excluded.reversal_note);

  -- Events are append-only: only the new ones are written.
  insert into public.pos_order_event (
    id, tenant_id, location_id, order_id, kind, at, by, authorized_by, authorization_proof, device_id,
    reason_code, note, data)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'kind')::app.order_event_kind, (j ->> 'at')::timestamptz,
         (j ->> 'by')::uuid, (j ->> 'authorized_by')::uuid, j ->> 'authorization_proof',
         p_device_id, j ->> 'reason_code', j ->> 'note', coalesce(j -> 'data', '{}')
  from jsonb_array_elements(p_doc -> 'events') j
  where not exists (select 1 from public.pos_order_event e
                    where e.tenant_id = t and e.id = (j ->> 'id')::uuid);

  -- A check the merge left out has nothing pointing at it any more (contract 5.1 rule 4).
  delete from public.pos_check c
  where c.tenant_id = t and c.order_id = oid
    and c.id not in (select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'checks') j);

  set constraints public.pos_check_seq_key, public.pos_order_line_superseded_by_fkey immediate;
  -- an upsert above that met another document's row (stored meanwhile by a push of another
  -- location, which holds another lock) left it alone; this refuses the document instead
  perform app.pos_push_order_ids_free(t, loc, p_doc);
  perform app.pos_push_audit(t, p_device_id, 'pos_order', oid, before, app.pos_order_document(t, oid));
end
$$;
