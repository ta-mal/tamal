-- TM-162: what POST /v1/pos/sync/push does with the database (docs/tamal/03-api-contract.md
-- sections 5.1, 5.2 and 5.5; 02-data-model.md section 3.3).
--
-- The merge itself is Python (tamal_pos_core.merge_push); the database reads what the push
-- names, writes what the merge changed, and keeps the push's key. Python:
-- apps/api/src/mermia_api/pos/push_apply.py and push_store.py.
--
-- 1. Documents as JSON in the contract's shape: app.pos_order_document and its siblings build an
--    Order, a Shift, a CashMovement or a PinSession from the rows (the reverse of the writes
--    below). The merge reads stored documents with them; the audit log compares two of them; the
--    pull will send them (TM-161's TODO).
-- 2. Every write of a push goes through a SECURITY DEFINER function that takes the device, never
--    a tenant or a location: app.pos_push_begin finds the device's tenant and location, refuses
--    an unknown or un-paired device and takes the location's sync lock (app.lock_sync), so two
--    pushes of one location run one after the other, also their read, merge and write of the
--    same order. Each write function finds the tenant and the location again from the device and
--    refuses a document of another location. The sync numbers are the triggers' (touch_sync):
--    every row written here moves its document's change_seq, so the next pull of every device
--    brings it, the pushing one included.
-- 3. Each written document leaves one audit_log row: the facts that changed, before and after.
-- 4. duplicate_folio: the merge sees one order; app.pos_push_folio_twins sees the location.
-- 5. Idempotency-Key: app.pos_push_key_find and app.pos_push_key_keep (pos_push_key).
--
-- Only the backend (service_role) runs any of these; a session runs none.

-- 1. Documents as JSON ------------------------------------------------------------------------------
-- Decimal facts travel as text (contract wire rule 3), money as integers, instants with their
-- offset. Lines and payments by (created_at, id), events by (at, id), checks by seq: the order the
-- merge keeps them in, so a stored document compares equal to the merge's copy of it.

create function app.pos_order_document(p_tenant_id uuid, p_order_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', o.id, 'location_id', o.location_id, 'business_date', o.business_date, 'folio', o.folio,
    'channel', o.channel, 'table_id', o.table_id, 'table_label', o.table_label, 'guests', o.guests,
    'status', o.status, 'split_mode', o.split_mode, 'reopen_count', o.reopen_count,
    'opened_at', o.opened_at, 'opened_by', o.opened_by, 'assigned_to', o.assigned_to,
    'device_id', o.device_id, 'closed_at', o.closed_at, 'cancelled_at', o.cancelled_at,
    'merged_into_order_id', o.merged_into_order_id, 'note', o.note, 'discount', o.discount,
    'changed_at', jsonb_build_object(
      'table', o.table_changed_at, 'guests', o.guests_changed_at, 'assigned_to', o.assigned_to_changed_at,
      'note', o.note_changed_at, 'channel', o.channel_changed_at, 'discount', o.discount_changed_at,
      'split', o.split_changed_at),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', l.id, 'menu_item_id', l.menu_item_id, 'name', l.name, 'short_name', l.short_name,
        'qty', l.qty::text, 'price', l.price, 'tax_rate', l.tax_rate::text, 'modifiers', l.modifiers,
        'note', l.note, 'seat', l.seat, 'check_id', l.check_id, 'station_id', l.station_id,
        'created_at', l.created_at_device, 'created_by', l.created_by, 'device_id', l.device_id,
        'sent_at', l.sent_at,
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
        'amount', p.amount, 'tip', p.tip, 'tendered', p.tendered, 'change', p.change,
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

-- ShiftClose.expected_cash is what the device computed (device_expected_cash); its difference is
-- counted_cash - expected_cash, as the contract defines it. expected_cash and difference of the
-- table are the server's and are not part of the document.
create function app.pos_shift_document(p_tenant_id uuid, p_shift_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id, 'location_id', s.location_id, 'device_id', s.device_id, 'business_date', s.business_date,
    'opened_at', s.opened_at, 'opened_by', s.opened_by, 'opening_float', s.opening_float, 'status', s.status,
    'close', case when s.closed_at is not null then jsonb_build_object(
      'at', s.closed_at, 'by', s.closed_by, 'counted', coalesce(s.counted, '[]'),
      'counted_cash', s.counted_cash, 'expected_cash', s.device_expected_cash,
      'difference', s.counted_cash - s.device_expected_cash, 'note', s.close_note) end,
    'updated_at', s.client_updated_at,
    'flags', to_jsonb(s.flags))
  from public.pos_shift s
  where s.tenant_id = p_tenant_id and s.id = p_shift_id
$$;

create function app.pos_cash_movement_document(p_tenant_id uuid, p_movement_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', m.id, 'shift_id', m.shift_id, 'kind', m.kind, 'amount', m.amount, 'reason_code', m.reason_code,
    'note', m.note, 'expense_category_id', m.expense_category_id, 'corrects_id', m.corrects_id,
    'created_at', m.created_at_device, 'created_by', m.created_by, 'authorized_by', m.authorized_by,
    'authorization_proof', m.authorization_proof, 'device_id', m.device_id, 'flags', to_jsonb(m.flags))
  from public.pos_cash_movement m
  where m.tenant_id = p_tenant_id and m.id = p_movement_id
$$;

create function app.pos_pin_session_document(p_tenant_id uuid, p_session_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id, 'staff_id', s.staff_id, 'device_id', s.device_id, 'started_at', s.started_at,
    'proof', s.proof, 'flags', to_jsonb(s.flags))
  from public.pos_pin_session s
  where s.tenant_id = p_tenant_id and s.id = p_session_id
$$;

-- What changed between two versions of a document, for the audit log: {"before": {...}, "after":
-- {...}} with only the keys whose value differs. A list of things with ids (lines, checks,
-- payments, events) keeps only the items that are new, gone or different. A new document has no
-- before: after is all of it. The `not exists` below plans as a hash anti join (jsonb hashes), so
-- the cost grows with the size of the lists, not with its square.
create function app.pos_document_diff(p_before jsonb, p_after jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  k text;
  b jsonb;
  a jsonb;
  out_b jsonb := '{}';
  out_a jsonb := '{}';
begin
  if p_before is null then
    return jsonb_build_object('before', null, 'after', p_after);
  end if;
  for k in
    select key from jsonb_object_keys(p_before) key
    union
    select key from jsonb_object_keys(coalesce(p_after, '{}')) key
  loop
    b := p_before -> k;
    a := p_after -> k;
    continue when b is not distinct from a;
    if jsonb_typeof(b) = 'array' and jsonb_typeof(a) = 'array' then
      out_b := out_b || jsonb_build_object(k, coalesce((
        select jsonb_agg(x) from jsonb_array_elements(b) x
        where not exists (select 1 from jsonb_array_elements(a) y where y = x)), '[]'));
      out_a := out_a || jsonb_build_object(k, coalesce((
        select jsonb_agg(x) from jsonb_array_elements(a) x
        where not exists (select 1 from jsonb_array_elements(b) y where y = x)), '[]'));
    else
      out_b := out_b || jsonb_build_object(k, b);
      out_a := out_a || jsonb_build_object(k, a);
    end if;
  end loop;
  return jsonb_build_object('before', out_b, 'after', out_a);
end
$$;

-- The flags of a document in the contract's order (tamal_contracts.pos.SyncFlag, app.sync_flags), once
-- each: the order the merge writes them in, so adding one here does not make the next merge differ.
create function app.in_flag_order(p_flags text[]) returns text[]
language sql immutable set search_path = ''
as $$
  select coalesce(array_agg(f order by n), '{}') from unnest(app.sync_flags()) with ordinality s(f, n)
  where f = any (p_flags)
$$;

-- 2. The device, and the location's lock ------------------------------------------------------------
-- The first call of a push. Answers what the device's tenant and location are (never what the push
-- says), the location's time zone and day cutoff (the business date), and what the device's verifier
-- key is derived from (02-data-model.md section 3.6). Refuses an unknown device (P0002) and an
-- un-paired one (28000). Then takes the location's sync lock until the push commits.
create function app.pos_push_begin(p_device_id uuid)
returns table (tenant_id uuid, location_id uuid, timezone text, business_day_cutoff time,
               verifier_key_salt bytea, verifier_key_version smallint)
language plpgsql security definer set search_path = ''
as $$
declare
  d record;
begin
  select dv.tenant_id, dv.location_id, dv.revoked_at, l.timezone, l.business_day_cutoff,
         dv.verifier_key_salt, dv.verifier_key_version
  into d
  from public.pos_device dv
  join public.location l on l.tenant_id = dv.tenant_id and l.id = dv.location_id
  where dv.id = p_device_id;
  if not found then
    raise exception 'pos push: device % is not paired', p_device_id using errcode = 'P0002';
  end if;
  if d.revoked_at is not null then
    raise exception 'pos push: device % was un-paired', p_device_id using errcode = '28000';
  end if;
  perform app.lock_sync(d.tenant_id, d.location_id);
  return query select d.tenant_id, d.location_id, d.timezone, d.business_day_cutoff,
                      d.verifier_key_salt, d.verifier_key_version;
end
$$;

-- The device's tenant and location for a write; an unknown or un-paired device writes nothing.
create function app.pos_push_device(p_device_id uuid, out tenant_id uuid, out location_id uuid)
language plpgsql stable set search_path = ''
as $$
begin
  select d.tenant_id, d.location_id into tenant_id, location_id
  from public.pos_device d where d.id = p_device_id and d.revoked_at is null;
  if not found then
    raise exception 'pos push: device % is not paired', p_device_id using errcode = 'P0002';
  end if;
end
$$;

-- 3. What the push names ------------------------------------------------------------------------------
-- The stored documents of the ids a push names, at the device's location, as (kind, id, document).
-- An id that is a document of another location or another tenant comes back as kind 'elsewhere'
-- with no document: the push gets `wrong_location` for it, and nothing of the other place is read.
-- p_shifts also takes the shifts that pushed payments and cash movements point at.
create function app.pos_push_documents(
  p_device_id uuid, p_orders uuid[], p_shifts uuid[], p_cash_movements uuid[], p_pin_sessions uuid[]
) returns table (kind text, id uuid, document text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'order', o.id, app.pos_order_document(t, o.id)::text
    from public.pos_order o where o.id = any (p_orders) and o.tenant_id = t and o.location_id = loc
    union all
    select 'shift', s.id, app.pos_shift_document(t, s.id)::text
    from public.pos_shift s where s.id = any (p_shifts) and s.tenant_id = t and s.location_id = loc
    union all
    select 'cash_movement', m.id, app.pos_cash_movement_document(t, m.id)::text
    from public.pos_cash_movement m where m.id = any (p_cash_movements) and m.tenant_id = t and m.location_id = loc
    union all
    select 'pin_session', s.id, app.pos_pin_session_document(t, s.id)::text
    from public.pos_pin_session s
    where s.id = any (p_pin_sessions) and s.tenant_id = t and s.location_id = loc
    union all
    select 'elsewhere', x.id, null::text from (
      select o.id from public.pos_order o
      where o.id = any (p_orders) and (o.tenant_id, o.location_id) is distinct from (t, loc)
      union all
      select s.id from public.pos_shift s
      where s.id = any (p_shifts) and (s.tenant_id, s.location_id) is distinct from (t, loc)
      union all
      select m.id from public.pos_cash_movement m
      where m.id = any (p_cash_movements) and (m.tenant_id, m.location_id) is distinct from (t, loc)
      union all
      select s.id from public.pos_pin_session s
      where s.id = any (p_pin_sessions) and (s.tenant_id, s.location_id) is distinct from (t, loc)
    ) x;
end
$$;

-- What the flags need to know, as (kind, id, value):
--   menu_item    an id of p_menu_items the catalog has: active, not an imported modifier, of every
--                location or of this one (else `unknown_menu_item`);
--   staff        every active person with a POS role linked to the location, value = the role (the
--                permissions are tamal_contracts.permissions; else `unknown_staff`);
--   pin          of those people, the sealed pin key, base64 (02-data-model.md section 3.6): the
--                backend opens it to check proofs;
--   pin_session  the device's own PIN sessions that started from p_from to p_to, value = the
--                document (what can stand behind the people a push names).
create function app.pos_push_context(
  p_device_id uuid, p_menu_items uuid[], p_from timestamptz, p_to timestamptz
) returns table (kind text, id uuid, value text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'menu_item', i.id, null::text
    from public.menu_item i
    where i.tenant_id = t and i.id = any (p_menu_items) and i.is_active and i.kind <> 'modifier'
      and (i.location_id is null or i.location_id = loc)
    union all
    select 'staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin', s.id, encode(s.pin_key_sealed, 'base64')
    from public.staff s
    where s.tenant_id = t and s.is_active and s.pos_role is not null and s.pin_key_sealed is not null
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
    union all
    select 'pin_session', ps.id, app.pos_pin_session_document(t, ps.id)::text
    from public.pos_pin_session ps
    where ps.tenant_id = t and ps.device_id = p_device_id
      and ps.started_at >= p_from and ps.started_at <= p_to;
end
$$;

-- 4. Writes ---------------------------------------------------------------------------------------------
-- Each takes the device and one whole merged document, as tamal_pos_core.merge_push returns it, and
-- writes it with an audit_log row. The caller writes each document in a savepoint and rejects that
-- document alone when it raises:
--   23505 with constraint pos_push_id_elsewhere: the document's id is another location's document;
--   23505 with constraint pos_push_id_taken: an id inside it (a check, a line, a payment, an
--         event) belongs to another document. Checked before the writes and again after them, so
--         a push of another location that stored the same id meanwhile is caught too;
--   42501: a document of another location (the merge never returns one).
-- A row new to the server takes the pushing device as its device_id, never the one in the body:
-- what a device brings for the first time is its own (contract 03 section 5.3). The merge's copy
-- already says so (push_apply stamps it); this keeps it true whatever the caller sends.
--
-- Set-once facts (a line's sent_at and void, a payment's reversal, a shift's close) are written as
-- the merge decided: the earliest stands. app.guard_fact_update (pos_tables, part 3) lets an
-- earlier one replace a later one and refuses only a later one or a clearing, which the merge
-- never sends.

-- Every refusal that a document earns carries SQLSTATE 42501 and the constraint name
-- pos_document_refused. The push answers `rejected` for that document alone. Any other 42501 (a
-- missing grant after a deploy) is not the document's fault and fails the whole push, so the
-- tablets send it again. The two guards below are those of 20261202100000_pos_tables.sql (the
-- live guard_fact_update is the second one there), unchanged except for the constraint name.
create or replace function app.guard_fact_update() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  allowed text[] := array['updated_at', 'version'] || string_to_array(tg_argv[0], ',');
  earliest text[] := '{}';
  instant text;
  cols text[];
  col text;
begin
  for i in 1 .. tg_nargs - 1 loop
    instant := split_part(tg_argv[i], ':', 1);
    cols := string_to_array(split_part(tg_argv[i], ':', 2), ',');
    if jsonb_typeof(o -> instant) = 'null'
       or (jsonb_typeof(n -> instant) <> 'null'
           and (n ->> instant)::timestamptz <= (o ->> instant)::timestamptz) then
      allowed := allowed || cols;
    else
      earliest := earliest || cols;
    end if;
  end loop;
  select k into col from jsonb_object_keys(n) k
  where (o -> k) is distinct from (n -> k) and not (k = any (allowed))
  order by k collate "C" limit 1;
  if col = any (earliest) then
    raise exception '%.% is kept: only an earlier one replaces it, and it is never cleared', tg_table_name, col
      using errcode = '42501', constraint = 'pos_document_refused';
  elsif col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  return new;
end
$$;

create or replace function app.guard_fixed_columns() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  col text;
begin
  select c into col from unnest(tg_argv) c
  where (o -> c) is distinct from (n -> c)
  order by c collate "C" limit 1;
  if col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  return new;
end
$$;

-- The audit row of one written document.
create function app.pos_push_audit(
  p_tenant_id uuid, p_device_id uuid, p_entity text, p_id uuid, p_before jsonb, p_after jsonb
) returns void
language sql set search_path = ''
as $$
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  select p_tenant_id, 'system'::app.actor_kind, 'pos'::app.channel,
         p_entity || case when p_before is null then '.push_applied' else '.push_merged' end,
         p_entity, p_id, nullif(d -> 'before', 'null'),
         coalesce(d -> 'after', '{}') || jsonb_build_object('_pushed_by_device', p_device_id)
  from app.pos_document_diff(p_before, p_after) d
$$;

create function app.pos_push_refuse_elsewhere(p_location_id uuid, p_doc jsonb) returns void
language plpgsql immutable set search_path = ''
as $$
begin
  if (p_doc ->> 'location_id')::uuid is distinct from p_location_id then
    raise exception 'pos push: document % is of another location', p_doc ->> 'id' using errcode = '42501', constraint = 'pos_document_refused';
  end if;
end
$$;

-- Every id of an order document is this order's, or new: else raise 23505 (see above).
create function app.pos_push_order_ids_free(p_tenant_id uuid, p_location_id uuid, p_doc jsonb)
returns void
language plpgsql stable set search_path = ''
as $$
declare
  t constant uuid := p_tenant_id;
  oid constant uuid := (p_doc ->> 'id')::uuid;
  clash uuid;
begin
  if exists (select 1 from public.pos_order o
             where o.id = oid and (o.tenant_id, o.location_id) is distinct from (t, p_location_id)) then
    raise exception 'pos push: order % belongs to another location', oid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  select x.id into clash from (
    select c.id from public.pos_check c
    where c.id in (select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'checks') j)
      and (c.tenant_id, c.order_id) is distinct from (t, oid)
    union all
    select l.id from public.pos_order_line l
    where l.id in (select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'lines') j)
      and (l.tenant_id, l.order_id) is distinct from (t, oid)
    union all
    select p.id from public.pos_payment p
    where p.id in (select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'payments') j)
      and (p.tenant_id, p.order_id) is distinct from (t, oid)
    union all
    select e.id from public.pos_order_event e
    where e.id in (select (j ->> 'id')::uuid from jsonb_array_elements(p_doc -> 'events') j)
      and (e.tenant_id, e.order_id) is distinct from (t, oid)
  ) x limit 1;
  if clash is not null then
    raise exception 'pos push: id % of order % already belongs to another document', clash, oid
      using errcode = '23505', constraint = 'pos_push_id_taken';
  end if;
end
$$;

create function app.pos_push_write_order(p_device_id uuid, p_doc jsonb) returns void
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
    id, tenant_id, location_id, order_id, check_id, menu_item_id, name, short_name, qty, price, tax_rate,
    modifiers, note, seat, station_id, created_at_device, created_by, device_id, sent_at, void_at,
    void_by, void_authorized_by, void_authorization_proof, void_reason_code, void_note,
    void_was_prepared, replaces_line_id, superseded_by, discount, check_changed_at,
    discount_changed_at, gross, discount_total, net, tax)
  select (j ->> 'id')::uuid, t, loc, oid, (j ->> 'check_id')::uuid, (j ->> 'menu_item_id')::uuid,
         j ->> 'name', j ->> 'short_name', (j ->> 'qty')::numeric, (j ->> 'price')::bigint,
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

  -- A payment never changes except its reversal.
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
    reversal_at = excluded.reversal_at, reversal_by = excluded.reversal_by,
    reversal_authorized_by = excluded.reversal_authorized_by,
    reversal_authorization_proof = excluded.reversal_authorization_proof,
    reversal_reason_code = excluded.reversal_reason_code, reversal_note = excluded.reversal_note
  where p.tenant_id = t and p.order_id = oid
    and (p.reversal_at, p.reversal_by, p.reversal_authorized_by, p.reversal_authorization_proof,
         p.reversal_reason_code, p.reversal_note)
        is distinct from
        (excluded.reversal_at, excluded.reversal_by, excluded.reversal_authorized_by,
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

create function app.pos_push_write_shift(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  sid constant uuid := (p_doc ->> 'id')::uuid;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  perform app.pos_push_refuse_elsewhere(loc, p_doc);
  if exists (select 1 from public.pos_shift s
             where s.id = sid and (s.tenant_id, s.location_id) is distinct from (t, loc)) then
    raise exception 'pos push: shift % already belongs to another location', sid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  before := app.pos_shift_document(t, sid);
  insert into public.pos_shift as s (
    id, tenant_id, location_id, device_id, business_date, opened_at, opened_by, opening_float, status,
    closed_at, closed_by, counted, counted_cash, device_expected_cash, close_note, flags,
    client_updated_at, change_seq)
  select sid, t, loc, p_device_id, (d ->> 'business_date')::date,
         (d ->> 'opened_at')::timestamptz, (d ->> 'opened_by')::uuid, (d ->> 'opening_float')::bigint,
         (d ->> 'status')::app.shift_status, (d -> 'close' ->> 'at')::timestamptz,
         (d -> 'close' ->> 'by')::uuid, nullif(d -> 'close' -> 'counted', 'null'),
         (d -> 'close' ->> 'counted_cash')::bigint, (d -> 'close' ->> 'expected_cash')::bigint,
         d -> 'close' ->> 'note', array(select jsonb_array_elements_text(d -> 'flags')),
         (d ->> 'updated_at')::timestamptz, 0
  from (select p_doc as d) doc
  on conflict (id) do update set
    status = excluded.status, closed_at = excluded.closed_at, closed_by = excluded.closed_by,
    counted = excluded.counted, counted_cash = excluded.counted_cash,
    device_expected_cash = excluded.device_expected_cash, close_note = excluded.close_note,
    flags = excluded.flags, client_updated_at = excluded.client_updated_at
  where s.tenant_id = t and s.location_id = loc;
  if not found then  -- the row is another location's: stored meanwhile by another lock's push
    raise exception 'pos push: shift % already belongs to another location', sid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  -- TODO: the server's expected_cash and difference of the shift (contract 5.1 rule 6, the shift
  -- report) are not computed here; the shift report endpoint works them out from the documents.
  -- Its payments are those of this location only: a payment's shift_id is stored as sent and
  -- can name another location's shift (see push_apply, "payments into another place's shift").
  perform app.pos_push_audit(t, p_device_id, 'pos_shift', sid, before, app.pos_shift_document(t, sid));
end
$$;

-- A cash movement and a PIN session are append-only: the merge only returns new ones.
create function app.pos_push_write_cash_movement(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  mid constant uuid := (p_doc ->> 'id')::uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if exists (select 1 from public.pos_shift s
             where s.id = (p_doc ->> 'shift_id')::uuid
               and (s.tenant_id, s.location_id) is distinct from (t, loc)) then
    raise exception 'pos push: the shift of cash movement % belongs to another location', mid
      using errcode = '23505', constraint = 'pos_push_id_elsewhere';
  end if;
  insert into public.pos_cash_movement (
    id, tenant_id, location_id, shift_id, kind, amount, reason_code, note, expense_category_id,
    corrects_id, created_at_device, created_by, authorized_by, authorization_proof, device_id, flags,
    change_seq)
  select mid, t, loc, (d ->> 'shift_id')::uuid, (d ->> 'kind')::app.cash_movement_kind,
         (d ->> 'amount')::bigint, d ->> 'reason_code', d ->> 'note', (d ->> 'expense_category_id')::uuid,
         (d ->> 'corrects_id')::uuid, (d ->> 'created_at')::timestamptz, (d ->> 'created_by')::uuid,
         (d ->> 'authorized_by')::uuid, d ->> 'authorization_proof', p_device_id,
         array(select jsonb_array_elements_text(d -> 'flags')), 0
  from (select p_doc as d) doc;
  perform app.pos_push_audit(t, p_device_id, 'pos_cash_movement', mid, null,
                             app.pos_cash_movement_document(t, mid));
end
$$;

create function app.pos_push_write_pin_session(p_device_id uuid, p_doc jsonb) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  sid constant uuid := (p_doc ->> 'id')::uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if (p_doc ->> 'device_id')::uuid is distinct from p_device_id then
    raise exception 'pos push: PIN session % is of another device', sid
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  insert into public.pos_pin_session (id, tenant_id, location_id, staff_id, device_id, started_at, proof, flags)
  values (sid, t, loc, (p_doc ->> 'staff_id')::uuid, p_device_id, (p_doc ->> 'started_at')::timestamptz,
          p_doc ->> 'proof', array(select jsonb_array_elements_text(p_doc -> 'flags')));
  perform app.pos_push_audit(t, p_device_id, 'pos_pin_session', sid, null,
                             app.pos_pin_session_document(t, sid));
end
$$;

-- duplicate_folio (contract 5.2): the merge sees one order, so the push asks here, after it wrote its
-- new orders, which other orders of the location share their folio and business date, and flags
-- both. Returns every order that holds the flag now and did not before.
create function app.pos_push_folio_twins(p_device_id uuid, p_orders uuid[]) returns setof uuid
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  twin uuid;
  before jsonb;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  for twin in
    select distinct o.id
    from public.pos_order n
    join public.pos_order o on o.tenant_id = n.tenant_id and o.location_id = n.location_id
      and o.business_date = n.business_date and o.folio = n.folio
    where n.tenant_id = t and n.location_id = loc and n.id = any (p_orders)
      and exists (select 1 from public.pos_order x
                  where x.tenant_id = n.tenant_id and x.location_id = n.location_id
                    and x.business_date = n.business_date and x.folio = n.folio and x.id <> n.id)
      and not ('duplicate_folio' = any (o.flags))
    order by o.id
  loop
    before := app.pos_order_document(t, twin);
    update public.pos_order o set flags = app.in_flag_order(o.flags || 'duplicate_folio'::text)
    where o.tenant_id = t and o.id = twin;
    perform app.pos_push_audit(t, p_device_id, 'pos_order', twin, before, app.pos_order_document(t, twin));
    return next twin;
  end loop;
end
$$;

-- 5. Idempotency-Key --------------------------------------------------------------------------------
-- The answer a key of the device stands for, while it is kept (72 hours). Read after
-- app.pos_push_begin: the lock makes a second push with the same key wait for the first one's answer.
create function app.pos_push_key_find(p_device_id uuid, p_key_hash text)
returns table (fingerprint text, response text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select k.fingerprint, k.response::text from public.pos_push_key k
    where k.tenant_id = t and k.device_id = p_device_id and k.key_hash = p_key_hash and k.expires_at > now();
end
$$;

-- Keeps a key with the answer it got. The device's expired keys go first (a key may be used again
-- once forgotten).
create function app.pos_push_key_keep(p_device_id uuid, p_key_hash text, p_fingerprint text, p_response jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  delete from public.pos_push_key k
  where k.tenant_id = t and k.device_id = p_device_id and k.expires_at <= now();
  insert into public.pos_push_key (tenant_id, location_id, device_id, key_hash, fingerprint, response)
  values (t, loc, p_device_id, p_key_hash, p_fingerprint, p_response);
end
$$;

-- Who may run what -------------------------------------------------------------------------------------
-- The document builders are SECURITY INVOKER: they read what their caller may read (the pull will
-- use them as the backend). The rest is only reachable through the definer functions above.
revoke all on function
  app.pos_order_document(uuid, uuid), app.pos_shift_document(uuid, uuid),
  app.pos_cash_movement_document(uuid, uuid), app.pos_pin_session_document(uuid, uuid),
  app.pos_document_diff(jsonb, jsonb), app.in_flag_order(text[]),
  app.pos_push_begin(uuid), app.pos_push_device(uuid),
  app.pos_push_documents(uuid, uuid[], uuid[], uuid[], uuid[]),
  app.pos_push_context(uuid, uuid[], timestamptz, timestamptz),
  app.pos_push_audit(uuid, uuid, text, uuid, jsonb, jsonb), app.pos_push_refuse_elsewhere(uuid, jsonb),
  app.pos_push_order_ids_free(uuid, uuid, jsonb),
  app.pos_push_write_order(uuid, jsonb), app.pos_push_write_shift(uuid, jsonb),
  app.pos_push_write_cash_movement(uuid, jsonb), app.pos_push_write_pin_session(uuid, jsonb),
  app.pos_push_folio_twins(uuid, uuid[]),
  app.pos_push_key_find(uuid, text), app.pos_push_key_keep(uuid, text, text, jsonb)
  from public;
grant execute on function
  app.pos_order_document(uuid, uuid), app.pos_shift_document(uuid, uuid),
  app.pos_cash_movement_document(uuid, uuid), app.pos_pin_session_document(uuid, uuid),
  app.pos_push_begin(uuid), app.pos_push_documents(uuid, uuid[], uuid[], uuid[], uuid[]),
  app.pos_push_context(uuid, uuid[], timestamptz, timestamptz),
  app.pos_push_write_order(uuid, jsonb), app.pos_push_write_shift(uuid, jsonb),
  app.pos_push_write_cash_movement(uuid, jsonb), app.pos_push_write_pin_session(uuid, jsonb),
  app.pos_push_folio_twins(uuid, uuid[]),
  app.pos_push_key_find(uuid, text), app.pos_push_key_keep(uuid, text, text, jsonb)
  to service_role;
