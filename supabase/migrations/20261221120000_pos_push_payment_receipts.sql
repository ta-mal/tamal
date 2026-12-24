-- #1334 (proposed, recommended default): the server's own receipt of a payment and of its
-- reversal. The push merge bounds a no-PIN "Deshacer cobro" by the gap between the two
-- (`tamal_pos_core.undo_charge.unvouched_undos`): the tablet's dates alone cannot vouch for it.
--   pos_payment.created_at         when the row was first stored (already there; the tablet's own
--                                  date is `created_at_device`)
--   pos_payment.reversal_received_at  when the reversal was first stored: set by the trigger below
--                                  with the transaction's clock, once, and never by a device

alter table public.pos_payment add column reversal_received_at timestamptz;

create function app.pos_payment_stamp_reversal_received() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- Set with the reversal, and again whenever another reversal replaces it (the merge keeps the
  -- earliest, which the server then holds as new): the receipt is of the reversal the row holds.
  -- `guard_fact_update` runs before this trigger (by name) and sees the column unchanged; a
  -- device's own value is overwritten here.
  if new.reversal_at is null then
    new.reversal_received_at := null;
  elsif tg_op = 'INSERT' or old.reversal_received_at is null
      or (old.reversal_at, old.reversal_by, old.reversal_authorized_by, old.reversal_authorization_proof,
          old.reversal_reason_code, old.reversal_note)
         is distinct from
         (new.reversal_at, new.reversal_by, new.reversal_authorized_by, new.reversal_authorization_proof,
          new.reversal_reason_code, new.reversal_note) then
    new.reversal_received_at := now();
  else
    new.reversal_received_at := old.reversal_received_at;
  end if;
  return new;
end
$$;
create trigger stamp_reversal_received before insert or update on public.pos_payment
  for each row execute function app.pos_payment_stamp_reversal_received();

-- Reversals stored before this migration: no receipt was kept, so the payment's own (a gap of 0:
-- they stay as the feature shipped; `updated_at` moves on any write, so it says no more).
-- No sync trigger runs: tablets do not pull these orders again for it.
alter table public.pos_payment disable trigger guard_fact_update;
alter table public.pos_payment disable trigger stamp_reversal_received;
alter table public.pos_payment disable trigger touch_sync_order_upd;
update public.pos_payment set reversal_received_at = created_at where reversal_at is not null;
alter table public.pos_payment enable trigger touch_sync_order_upd;
alter table public.pos_payment enable trigger stamp_reversal_received;
alter table public.pos_payment enable trigger guard_fact_update;

-- When the server first stored each payment of the orders a push names, and its reversal, by its
-- own clock. Same scope as `pos_push_documents`: the device's own tenant and location, nothing else.
create function app.pos_push_payment_receipts(p_device_id uuid, p_orders uuid[])
returns table (id uuid, received_at timestamptz, reversal_received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select y.id, y.created_at, y.reversal_received_at
    from public.pos_payment y
    where y.order_id = any (p_orders) and y.tenant_id = t and y.location_id = loc;
end
$$;

revoke all on function app.pos_push_payment_receipts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_payment_receipts(uuid, uuid[]) to service_role;
