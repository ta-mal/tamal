-- TM-1475, TM-1485, TM-1487 (proposed, recommended default; contract v0.93.0): the waiter's cash
-- at the table, what the reviews of #1449 and #1474 left.
--
-- 1. pos_payment.reversal_device_id (tamal_contracts.pos.PaymentReversal.device_id): the device a
--    reversal was made on. The push's merge sets it (the pushing device, for a reversal the
--    server does not hold yet). Part of the reversal, so it joins the reversal's set-once group
--    of the guard. Null: a reversal from before v0.93.0. A device id has no unit: nothing to tag.
-- 2. pos_cash_movement.covers_payment_ids (CashMovement.covers_payment_ids): the payments a
--    waiter's receipt receives. Only with from_staff_id; null is a receipt from before v0.93.0,
--    an empty array one that covers no new payment. No foreign key: a push never refuses a fact
--    that already happened, and an id that is not her cash at the table counts for nothing. The
--    table is append-only: a column and its checks are all this does to it.
-- 3. app.pos_push_context answers the location's deactivated staff with a POS role
--    ('former_staff', their role): only a waiter's cash names them after they leave. An API from
--    before this skips an unknown kind (TM-922).
--
-- The document and writer functions are their latest definitions with small changes, made on
-- the text the database holds (`pg_get_functiondef`), as 20261225100000_pos_waiter_cash_handin.sql
-- did, so nothing else in them can drift; each raises if a patched text is not found.

-- 1. The reversal's device -----------------------------------------------------------------------

alter table public.pos_payment add column reversal_device_id uuid;
alter table public.pos_payment
  add constraint pos_payment_reversal_device_with_reversal
  check (reversal_device_id is null or reversal_at is not null);

-- As 20261217110000_card_numbers_masked.sql, plus the column in the reversal's group.
drop trigger guard_fact_update on public.pos_payment;
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    '',
    'mask:reference',
    'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_authorization_proof,reversal_reason_code,reversal_note,reversal_device_id');

-- 2. The payments a receipt covers ---------------------------------------------------------------

alter table public.pos_cash_movement add column covers_payment_ids uuid[];
alter table public.pos_cash_movement
  add constraint pos_cash_movement_covers_only_receipt
  check (covers_payment_ids is null or from_staff_id is not null),
  add constraint pos_cash_movement_covers_bound
  check (coalesce(cardinality(covers_payment_ids), 0) <= 500);

do $change$
declare
  doc text;
  src text;
begin
  -- the reversal in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''note'', p.reversal_note) end)',
                      '''note'', p.reversal_note, ''device_id'', p.reversal_device_id) end)');
  if doc = src then raise exception 'pos_order_document: the reversal part was not found'; end if;
  execute doc;

  -- the reversal as a push stores it
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  doc := replace(src, E'reversal_reason_code, reversal_note)\n  select (j ->> ''id'')::uuid,',
                      E'reversal_reason_code, reversal_note, reversal_device_id)\n  select (j ->> ''id'')::uuid,');
  if doc = src then raise exception 'pos_push_write_order: the reversal columns were not found'; end if;
  src := doc;
  doc := replace(src, E'j -> ''reversal'' ->> ''reason_code'', j -> ''reversal'' ->> ''note''\n',
                      E'j -> ''reversal'' ->> ''reason_code'', j -> ''reversal'' ->> ''note'',\n'
                      || E'         (j -> ''reversal'' ->> ''device_id'')::uuid\n');
  if doc = src then raise exception 'pos_push_write_order: the reversal values were not found'; end if;
  src := doc;
  doc := replace(src, E'reversal_reason_code = excluded.reversal_reason_code, reversal_note = excluded.reversal_note\n',
                      E'reversal_reason_code = excluded.reversal_reason_code, reversal_note = excluded.reversal_note,\n'
                      || E'    reversal_device_id = excluded.reversal_device_id\n');
  if doc = src then raise exception 'pos_push_write_order: the reversal update was not found'; end if;
  src := doc;
  doc := replace(src, 'p.reversal_authorization_proof, p.reversal_reason_code, p.reversal_note)',
                      'p.reversal_authorization_proof, p.reversal_reason_code, p.reversal_note, p.reversal_device_id)');
  if doc = src then raise exception 'pos_push_write_order: the stored reversal was not found'; end if;
  src := doc;
  doc := replace(src, 'excluded.reversal_authorization_proof, excluded.reversal_reason_code, excluded.reversal_note)',
                      'excluded.reversal_authorization_proof, excluded.reversal_reason_code, excluded.reversal_note, excluded.reversal_device_id)');
  if doc = src then raise exception 'pos_push_write_order: the pushed reversal was not found'; end if;
  execute doc;

  -- the receipt's payments in the cash movement's document
  src := pg_get_functiondef('app.pos_cash_movement_document(uuid, uuid)'::regprocedure);
  doc := replace(src, '''from_staff_id'', m.from_staff_id,',
                      '''from_staff_id'', m.from_staff_id, ''covers_payment_ids'', m.covers_payment_ids,');
  if doc = src then raise exception 'pos_cash_movement_document: the fields were not found'; end if;
  execute doc;

  -- and as a push stores it: a list (empty too) is kept, anything else is null
  src := pg_get_functiondef('app.pos_push_write_cash_movement(uuid, jsonb)'::regprocedure);
  doc := replace(src, 'corrects_id, from_staff_id, created_at_device,',
                      'corrects_id, from_staff_id, covers_payment_ids, created_at_device,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the columns were not found'; end if;
  src := doc;
  doc := replace(src, '(d ->> ''from_staff_id'')::uuid,',
                      '(d ->> ''from_staff_id'')::uuid, case when jsonb_typeof(d -> ''covers_payment_ids'') = ''array'' '
                      || 'then array(select jsonb_array_elements_text(d -> ''covers_payment_ids'')::uuid) end,');
  if doc = src then raise exception 'pos_push_write_cash_movement: the values were not found'; end if;
  execute doc;
end
$change$;

-- 3. Deactivated staff in the push's context: as 20261217130000_pos_push_context_tables.sql, plus
--    'former_staff' -----------------------------------------------------------------------------

create or replace function app.pos_push_context(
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
    select 'former_staff', s.id, s.pos_role::text
    from public.staff s
    where s.tenant_id = t and not s.is_active and s.pos_role is not null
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
      and ps.started_at >= p_from and ps.started_at <= p_to
    union all
    select 'table', dt.id, null::text
    from public.dining_table dt
    where dt.tenant_id = t and dt.location_id = loc;
end
$$;
