-- #1334 (proposed, recommended default): when the server first stored each payment of the orders a
-- push names, by its own clock (`pos_payment.created_at`; `created_at_device` is the tablet's).
-- The push merge bounds a no-PIN "Deshacer cobro" that arrives in a later push than its payment
-- by it (`tamal_pos_core.undo_charge.late_undo`): the tablet's dates alone cannot vouch for it.
-- Same scope as `pos_push_documents`: the device's own tenant and location, nothing else.
create function app.pos_push_payment_receipts(p_device_id uuid, p_orders uuid[])
returns table (id uuid, received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select y.id, y.created_at
    from public.pos_payment y
    where y.order_id = any (p_orders) and y.tenant_id = t and y.location_id = loc;
end
$$;

revoke all on function app.pos_push_payment_receipts(uuid, uuid[]) from public;
grant execute on function app.pos_push_payment_receipts(uuid, uuid[]) to service_role;
