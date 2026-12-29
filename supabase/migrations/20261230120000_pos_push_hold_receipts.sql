-- TM-2138 (proposed, recommended default, waiter loop r126): a dish of a take-out for later that
-- is still held from the kitchen ("Programado") is taken back with no manager's PIN. The push merge
-- decides it by the database's clock, never a tablet's (`tamal_pos_core.held_takeout`): the void
-- was stored before the order's fire time and before any "Mandar ya". It reads
--   pos_order_line.void_received_at  when the void the row holds was stored (already there,
--                                    20261226090000_pos_line_void_received.sql)
--   pos_order_event.created_at       when a `kitchen_fired` event was first stored (already there)
-- Nothing new is stored: this only reads them. Same scope as `pos_push_fold_receipts`: the
-- device's own tenant and location, nothing else.

create function app.pos_push_hold_receipts(p_device_id uuid, p_orders uuid[])
returns table (kind text, id uuid, received_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select 'void'::text, l.id, l.void_received_at
    from public.pos_order_line l
    where l.order_id = any (p_orders) and l.tenant_id = t and l.location_id = loc
      and l.void_received_at is not null
    union all
    select 'event'::text, e.id, e.created_at
    from public.pos_order_event e
    where e.order_id = any (p_orders) and e.tenant_id = t and e.location_id = loc
      and e.kind = 'kitchen_fired';
end
$$;

revoke all on function app.pos_push_hold_receipts(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_hold_receipts(uuid, uuid[]) to service_role;
