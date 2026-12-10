-- #481 (follow-up of #463, contract 03 section 5.1 `price_changed`): when a table merge copies an
-- emptied order's lines into the other order, each copy is a line the server has not received (a
-- line id belongs to one order, so a copy has a new id), and the push checked it against the menu:
-- after a same-day price rise an honest merge was held `price_changed`. Since #481 (proposed) a new
-- line that is the same as a line the server already holds in an order merged into this one (same
-- item, quantity, price, tax rate and options) is checked against that line instead of the menu
-- (`tamal_pos_core.merge_copies`).
--
-- app.pos_push_merge_sources gives the push, for the orders it names, the stored orders of the
-- device's location whose stored merged_into_order_id is one of them (pos_order_merged_into_idx), as
-- whole documents, as app.pos_push_documents does for the orders it names. Only orders with no end
-- (closed_at and cancelled_at empty): an ended order backs no copy. At most 200, the lowest ids: a
-- source left out backs nothing, so its copies are checked against the menu (the safe side), and
-- many orders pointed at one push's orders cost one bounded read. Runs as the backend, in the
-- push's transaction, which already holds the location's sync lock, so no other push changes those
-- orders meanwhile.
create function app.pos_push_merge_sources(p_device_id uuid, p_orders uuid[])
returns table (id uuid, document text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  return query
    select o.id, app.pos_order_document(t, o.id)::text
    from public.pos_order o
    where o.tenant_id = t and o.location_id = loc and o.merged_into_order_id = any (p_orders)
      and o.closed_at is null and o.cancelled_at is null
    order by o.id
    limit 200;
end
$$;
revoke all on function app.pos_push_merge_sources(uuid, uuid[]) from public, anon, authenticated;
grant execute on function app.pos_push_merge_sources(uuid, uuid[]) to service_role;
