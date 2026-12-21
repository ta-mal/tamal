-- TM-1261 (proposed, recommended default; contract v0.64.0, OrderLine.round_id): the id of the
-- round (one "Enviar") a line went out in. The device makes one id per tap and stamps it, with
-- `sent_at`, on every line that tap sends. It is part of the `sent_at` fact: set once, the
-- earliest `sent_at` stands and its round id with it (the merge in tamal_pos_core picks it;
-- here the guard lets both columns change together, under the same rule). null: a line from
-- before, or sent by an older device; the app groups it by the time of `sent_at`, as before.
-- An id has no unit: nothing to tag with app.tag (docs/tamal/02-data-model.md 3.4).

alter table public.pos_order_line add column round_id uuid;

drop trigger guard_fact_update on public.pos_order_line;
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,check_changed_at,discount,discount_changed_at,gross,discount_total,net,tax,superseded_by',
    'sent_at:sent_at,round_id',
    'void_at:void_at,void_by,void_authorized_by,void_authorization_proof,void_reason_code,void_note,void_was_prepared');

-- The two functions below are 20261220110000_pos_order_name.sql with one more fact on the line
-- (`round_id`, next to `sent_at`), nothing else changed.

create or replace function app.pos_order_document(p_tenant_id uuid, p_order_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id, 'location_id', o.location_id, 'business_date', o.business_date, 'folio', o.folio,
    'channel', o.channel, 'table_id', o.table_id, 'table_label', o.table_label, 'guests', o.guests,
    'status', o.status, 'split_mode', o.split_mode, 'reopen_count', o.reopen_count,
    'opened_at', o.opened_at, 'opened_by', o.opened_by, 'assigned_to', o.assigned_to,
    'device_id', o.device_id, 'closed_at', o.closed_at, 'cancelled_at', o.cancelled_at,
    'merged_into_order_id', o.merged_into_order_id, 'note', o.note, 'name', o.name,
    'discount', o.discount,
    'changed_at', jsonb_build_object(
      'table', o.table_changed_at, 'guests', o.guests_changed_at, 'assigned_to', o.assigned_to_changed_at,
      'note', o.note_changed_at, 'name', o.name_changed_at, 'channel', o.channel_changed_at,
      'discount', o.discount_changed_at, 'split', o.split_changed_at),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'menu_item_id', l.menu_item_id, 'name', l.name, 'short_name', l.short_name,
        'sold_by_weight', l.sold_by_weight,
        'qty', l.qty::text, 'price', l.price,
        'price_approval', case when l.price_approved_at is not null then jsonb_build_object(
          'at', l.price_approved_at, 'authorized_by', l.price_approved_by,
          'authorization_proof', l.price_authorization_proof,
          'server_verified', l.price_approval_verified) end,
        'tax_rate', l.tax_rate::text, 'modifiers', l.modifiers,
        'note', l.note, 'seat', l.seat, 'check_id', l.check_id, 'station_id', l.station_id,
        'created_at', l.created_at_device, 'created_by', l.created_by, 'device_id', l.device_id,
        'sent_at', l.sent_at, 'round_id', l.round_id,
        'void', case when l.void_at is not null then jsonb_build_object(
          'at', l.void_at, 'by', l.void_by, 'authorized_by', l.void_authorized_by,
          'authorization_proof', l.void_authorization_proof, 'reason_code', l.void_reason_code,
          'note', l.void_note, 'was_prepared', l.void_was_prepared) end,
        'replaces_line_id', l.replaces_line_id, 'superseded_by', l.superseded_by, 'discount', l.discount,
        'changed_at', jsonb_build_object('check', l.check_changed_at, 'discount', l.discount_changed_at),
        'amounts', jsonb_build_object('gross', l.gross, 'discount', l.discount_total, 'net', l.net, 'tax', l.tax))
        order by l.created_at_device, l.id)
      from public.pos_order_line l where l.tenant_id = o.tenant_id and l.order_id = o.id), '[]'),
    'checks', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', c.id, 'seq', c.seq, 'label', c.label,
        'equal_part', case when c.equal_part is not null then
          jsonb_build_object('part', c.equal_part, 'parts', c.equal_parts) end,
        'in_split', c.in_split, 'status', c.status, 'fiscal_status', c.fiscal_status,
        'totals', jsonb_build_object(
          'gross', c.gross, 'subtotal', c.subtotal, 'discount', c.discount_total, 'tax', c.tax,
          'total', c.total, 'tip', c.tip, 'paid', c.paid, 'due', c.due))
        order by c.seq)
      from public.pos_check c where c.tenant_id = o.tenant_id and c.order_id = o.id), '[]'),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', p.id, 'check_id', p.check_id, 'shift_id', p.shift_id, 'method', p.method,
        'amount', p.amount, 'tip', p.tip,
        'tip_approval', case when p.tip_authorized_by is not null then jsonb_build_object(
          'authorized_by', p.tip_authorized_by, 'authorization_proof', p.tip_authorization_proof) end,
        'tendered', p.tendered, 'change', p.change,
        'reference', p.reference, 'created_at', p.created_at_device, 'created_by', p.created_by,
        'device_id', p.device_id,
        'reversal', case when p.reversal_at is not null then jsonb_build_object(
          'at', p.reversal_at, 'by', p.reversal_by, 'authorized_by', p.reversal_authorized_by,
          'authorization_proof', p.reversal_authorization_proof, 'reason_code', p.reversal_reason_code,
          'note', p.reversal_note) end)
        order by p.created_at_device, p.id)
      from public.pos_payment p where p.tenant_id = o.tenant_id and p.order_id = o.id), '[]'),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', e.id, 'kind', e.kind, 'at', e.at, 'by', e.by, 'authorized_by', e.authorized_by,
        'authorization_proof', e.authorization_proof, 'device_id', e.device_id,
        'reason_code', e.reason_code, 'note', e.note, 'data', e.data)
        order by e.at, e.id)
      from public.pos_order_event e where e.tenant_id = o.tenant_id and e.order_id = o.id), '[]'),
    'totals', jsonb_build_object(
      'gross', o.gross, 'subtotal', o.subtotal, 'discount', o.discount_total, 'tax', o.tax,
      'total', o.total, 'tip', o.tip, 'paid', o.paid, 'due', o.due),
    'updated_at', o.client_updated_at,
    'flags', to_jsonb(o.flags))
  from public.pos_order o
  where o.tenant_id = p_tenant_id and o.id = p_order_id
$$;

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
    merged_into_order_id, note, name, discount, subtotal, discount_total, tax, total, tip, paid, flags,
    client_updated_at, change_seq, table_changed_at, guests_changed_at, assigned_to_changed_at,
    note_changed_at, name_changed_at, channel_changed_at, discount_changed_at, split_changed_at)
  select oid, t, loc, (d ->> 'business_date')::date, d ->> 'folio', (d ->> 'channel')::app.sale_channel,
         (d ->> 'table_id')::uuid, d ->> 'table_label', (d ->> 'guests')::int,
         (d ->> 'status')::app.order_status, (d ->> 'split_mode')::app.split_mode,
         (d ->> 'reopen_count')::int, (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid,
         (d ->> 'assigned_to')::uuid, p_device_id, (d ->> 'closed_at')::timestamptz,
         (d ->> 'cancelled_at')::timestamptz, (d ->> 'merged_into_order_id')::uuid, d ->> 'note',
         d ->> 'name',
         nullif(d -> 'discount', 'null'), (d -> 'totals' ->> 'subtotal')::bigint,
         (d -> 'totals' ->> 'discount')::bigint, (d -> 'totals' ->> 'tax')::bigint,
         (d -> 'totals' ->> 'total')::bigint, (d -> 'totals' ->> 'tip')::bigint,
         (d -> 'totals' ->> 'paid')::bigint,
         array(select jsonb_array_elements_text(d -> 'flags')),
         (d ->> 'updated_at')::timestamptz, 0,
         (d -> 'changed_at' ->> 'table')::timestamptz, (d -> 'changed_at' ->> 'guests')::timestamptz,
         (d -> 'changed_at' ->> 'assigned_to')::timestamptz, (d -> 'changed_at' ->> 'note')::timestamptz,
         (d -> 'changed_at' ->> 'name')::timestamptz,
         (d -> 'changed_at' ->> 'channel')::timestamptz, (d -> 'changed_at' ->> 'discount')::timestamptz,
         (d -> 'changed_at' ->> 'split')::timestamptz
  from (select p_doc as d) doc
  on conflict (id) do update set
    channel = excluded.channel, table_id = excluded.table_id, table_label = excluded.table_label,
    guests = excluded.guests, status = excluded.status, split_mode = excluded.split_mode,
    reopen_count = excluded.reopen_count, assigned_to = excluded.assigned_to,
    closed_at = excluded.closed_at, cancelled_at = excluded.cancelled_at,
    merged_into_order_id = excluded.merged_into_order_id, note = excluded.note,
    name = excluded.name,
    discount = excluded.discount, subtotal = excluded.subtotal, discount_total = excluded.discount_total,
    tax = excluded.tax, total = excluded.total, tip = excluded.tip, paid = excluded.paid,
    flags = excluded.flags, client_updated_at = excluded.client_updated_at,
    table_changed_at = excluded.table_changed_at, guests_changed_at = excluded.guests_changed_at,
    assigned_to_changed_at = excluded.assigned_to_changed_at, note_changed_at = excluded.note_changed_at,
    name_changed_at = excluded.name_changed_at,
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
    round_id, void_at, void_by, void_authorized_by, void_authorization_proof, void_reason_code,
    void_note, void_was_prepared, replaces_line_id, superseded_by, discount, check_changed_at,
    discount_changed_at, gross, discount_total, net, tax)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'check_id')::uuid, (j ->> 'menu_item_id')::uuid,
         j ->> 'name', j ->> 'short_name', (j ->> 'sold_by_weight')::boolean, (j ->> 'qty')::numeric,
         (j ->> 'price')::bigint,
         (j -> 'price_approval' ->> 'at')::timestamptz, (j -> 'price_approval' ->> 'authorized_by')::uuid,
         j -> 'price_approval' ->> 'authorization_proof',
         coalesce((j -> 'price_approval' ->> 'server_verified')::boolean, false),
         (j ->> 'tax_rate')::numeric, coalesce(j -> 'modifiers', '[]'), j ->> 'note', (j ->> 'seat')::int,
         (j ->> 'station_id')::uuid, (j ->> 'created_at')::timestamptz, (j ->> 'created_by')::uuid,
         p_device_id, (j ->> 'sent_at')::timestamptz, (j ->> 'round_id')::uuid,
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
    round_id = excluded.round_id,
    void_at = excluded.void_at, void_by = excluded.void_by, void_authorized_by = excluded.void_authorized_by,
    void_authorization_proof = excluded.void_authorization_proof,
    void_reason_code = excluded.void_reason_code, void_note = excluded.void_note,
    void_was_prepared = excluded.void_was_prepared
  where l.tenant_id = t and l.order_id = oid
    and (l.check_id, l.check_changed_at, l.discount, l.discount_changed_at, l.gross, l.discount_total,
         l.net, l.tax, l.superseded_by, l.sent_at, l.round_id, l.void_at, l.void_by, l.void_authorized_by,
         l.void_authorization_proof, l.void_reason_code, l.void_note, l.void_was_prepared)
        is distinct from
        (excluded.check_id, excluded.check_changed_at, excluded.discount, excluded.discount_changed_at,
         excluded.gross, excluded.discount_total, excluded.net, excluded.tax, excluded.superseded_by,
         excluded.sent_at, excluded.round_id, excluded.void_at, excluded.void_by, excluded.void_authorized_by,
         excluded.void_authorization_proof, excluded.void_reason_code, excluded.void_note,
         excluded.void_was_prepared);

  -- A payment never changes except its reversal and, since #862, the masking of its reference.
  insert into public.pos_payment as p (
    id, tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
    tip_authorized_by, tip_authorization_proof, tendered, change,
    reference, created_at_device, created_by, device_id, reversal_at, reversal_by,
    reversal_authorized_by, reversal_authorization_proof, reversal_reason_code, reversal_note)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'check_id')::uuid, (j ->> 'shift_id')::uuid,
         (j ->> 'method')::app.payment_method, (j ->> 'amount')::bigint, (j ->> 'tip')::bigint,
         (j -> 'tip_approval' ->> 'authorized_by')::uuid, j -> 'tip_approval' ->> 'authorization_proof',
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
