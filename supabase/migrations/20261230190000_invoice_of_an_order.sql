-- TM-2232: an invoice can be a delivery of an order, or stand for a part of a delivery typed by hand (docs/tamal/03-api-contract.md,
-- section 3, "Purchasing").
--
-- 1. app.link_invoice_order: the lines of an invoice saved in this transaction whose ingredient the order asked for name its line, as a
--    delivery's do. So what came, what is pending and the extra are read as always (app.v_order_line), and reversing the invoice gives
--    them back. The rest of its goods only enter the stock.
-- 2. app.split_delivery: what a delivery has and the invoice does not moves, as it is, to a purchase of its own (rest_of_purchase_id), and
--    the delivery keeps only what the invoice brings. Then it is reversed and replaced whole, as before (app.reverse_purchase,
--    app.replace_deliveries). Nothing of the rest moves: neither its stock, its price, its order nor its dates.
-- 3. The ledger is append-only, so the movement of a line that changed purchase still names the one that made it: app.reverse_purchase and
--    app.purchase_cancel_preview now find a purchase's movements by its lines (source_line_id), not by source_id.
--
-- Locks: every one of these takes app.inventory_lock first, as receiving, cancelling and reversing do, so they go one after the other.

alter table public.purchase_doc
  add column rest_of_purchase_id uuid,
  add foreign key (tenant_id, rest_of_purchase_id) references public.purchase_doc (tenant_id, id) on delete restrict;
create index purchase_doc_rest_of_idx on public.purchase_doc (tenant_id, rest_of_purchase_id);
comment on column public.purchase_doc.rest_of_purchase_id is
  'Typed by hand: the delivery it was a part of, until an invoice of only the other part replaced that one';

-- `p_order` is the contract's PurchaseConfirmOrder: the order and what had come of each of its lines when the person said yes. An order of
-- another restaurant, location or supplier is P0002, the same as one that does not exist. One that names no supplier can be of any, and
-- goes on naming none.
create function app.link_invoice_order(p_invoice uuid, p_order jsonb, p_request_id text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  d public.purchase_doc;
  o public.purchase_order;
  status text;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  select * into d from public.purchase_doc x
  where x.tenant_id = w.tenant_id and x.id = p_invoice and x.kind <> 'manual' and x.status = 'confirmed' and x.reverses_purchase_id is null for update;
  if not found then
    raise exception 'purchase % not found', p_invoice using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, d.location_id);
  o := app.purchase_order_of(w.tenant_id, w.all_locations, w.location_ids, (p_order ->> 'id')::uuid);
  if o.location_id <> d.location_id or (o.supplier_id is not null and o.supplier_id is distinct from d.supplier_id) then
    raise exception 'purchase order % not found', o.id using errcode = 'P0002';
  end if;
  if exists (select 1 from public.purchase_line l join public.purchase_order_line y on y.tenant_id = l.tenant_id and y.id = l.purchase_order_line_id
             where l.tenant_id = w.tenant_id and l.purchase_doc_id = d.id and y.purchase_order_id = o.id) then
    return;  -- the same save again, after its answer was lost
  end if;
  if d.confirmed_at <> now() then
    raise exception 'purchase % was already saved without this order', d.id using errcode = '23001',
      hint = 'Esta factura ya se había guardado sin este pedido. Revísala en Compras.';
  end if;
  if exists (select 1 from public.purchase_doc x join public.purchase_line l on l.tenant_id = x.tenant_id and l.purchase_doc_id = x.id
             where x.tenant_id = w.tenant_id and x.replaced_by_purchase_id = d.id and l.purchase_order_line_id is not null) then
    raise exception 'the delivery it replaces already counts for an order' using errcode = '22023', detail = 'purchase_order',
      hint = 'Lo que anotaste a mano ya cuenta para un pedido. Ábrela otra vez.';
  end if;
  status := app.purchase_order_status(o.id);
  if status = 'cancelled' then
    raise exception 'purchase order % is cancelled', o.id using errcode = '23001', hint = 'Este pedido se canceló mientras revisabas.';
  end if;
  if exists (select 1 from (select l.id, l.received from app.v_order_line l where l.tenant_id = w.tenant_id and l.purchase_order_id = o.id) x
             full join (select (e.value ->> 'line_id')::uuid as id, (e.value ->> 'received_base')::numeric as received
                        from jsonb_array_elements(p_order -> 'lines') e) seen on seen.id = x.id
             where x.received is distinct from seen.received) then
    raise exception 'purchase order % changed', o.id using errcode = '23001', hint = 'Este pedido cambió mientras revisabas.';
  end if;
  if status <> 'pending' then
    raise exception 'purchase order % is %', o.id, status using errcode = '23001', hint = 'Este pedido ya se recibió completo.';
  end if;
  update public.purchase_line l set purchase_order_line_id = y.id
  from public.purchase_order_line y
  where l.tenant_id = w.tenant_id and l.purchase_doc_id = d.id
    and y.tenant_id = l.tenant_id and y.purchase_order_id = o.id and y.ingredient_id = l.ingredient_id;
  if not found then
    raise exception 'the invoice brings nothing of the order' using errcode = '22023', detail = 'purchase_order',
      hint = 'Esta factura no trae nada de ese pedido.';
  end if;
  perform app.api_audit('purchase_order.received', 'purchase_order', o.id, jsonb_build_object('status', status),
                        jsonb_build_object('status', app.purchase_order_status(o.id), 'purchase_id', d.id), p_request_id);
end
$$;

-- Leaves in the delivery only what the invoice saved in this transaction brings; the purchase with the rest, or null when it brings it all.
create function app.split_delivery(p_delivery uuid, p_invoice uuid, p_request_id text default null, out rest_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  d public.purchase_doc;
  rest record;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  select x.* into d from public.purchase_doc x
  join public.purchase_doc n on n.tenant_id = x.tenant_id and n.id = p_invoice and n.status = 'confirmed' and n.confirmed_at = now()
    and n.location_id = x.location_id
  where x.tenant_id = w.tenant_id and x.id = p_delivery and x.kind = 'manual' and x.status = 'confirmed' and x.reverses_purchase_id is null
  for update of x;
  if not found then
    raise exception 'purchase % not found', p_delivery using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, d.location_id);
  -- The IVA of a line is not stored: it is what was paid less its net, and what was paid comes back from the unit price, held within what
  -- rounds to that net (a cent off at most, and only in how the same total is split in two).
  select array_agg(x.id) filter (where not x.brought) as lines, count(*) filter (where x.brought) as brought,
         coalesce(sum(x.line_total) filter (where not x.brought), 0) as net,
         case when not coalesce(bool_or(x.includes_iva) filter (where x.brought), false) then d.tax
              else least(d.tax, coalesce(sum(x.iva) filter (where not x.brought and x.includes_iva), 0)) end as tax
  into rest
  from (select l.id, l.line_total, l.includes_iva,
               greatest(least(round(l.unit_price_net * l.qty * 116), floor((l.line_total + 0.5) * 1.16)), ceil((l.line_total - 0.5) * 1.16), l.line_total)
                 - l.line_total as iva,
               exists (select 1 from public.purchase_line i
                       where i.tenant_id = l.tenant_id and i.purchase_doc_id = p_invoice and i.ingredient_id = l.ingredient_id) as brought
        from public.purchase_line l where l.tenant_id = w.tenant_id and l.purchase_doc_id = d.id) x;
  if rest.brought = 0 then
    raise exception 'the invoice brings nothing of purchase %', d.id using errcode = '22023', detail = 'same_goods',
      hint = 'Lo que anotaste a mano no viene en esta factura. Ábrela otra vez.';
  end if;
  if rest.lines is null then
    return;
  end if;
  insert into public.purchase_doc (tenant_id, location_id, supplier_id, kind, status, document_date, received_at, subtotal, tax, total, currency,
                                   created_at, created_by, confirmed_by, confirmed_at, note, rest_of_purchase_id)
  values (d.tenant_id, d.location_id, d.supplier_id, d.kind, d.status, d.document_date, d.received_at, rest.net, rest.tax, rest.net + rest.tax,
          d.currency, d.created_at, d.created_by, d.confirmed_by, d.confirmed_at, d.note, d.id)
  returning id into rest_id;
  update public.ingredient_price p set source_ref = 'purchase:' || rest_id
  where p.tenant_id = d.tenant_id and p.source_ref = 'purchase:' || d.id
    and p.ingredient_id in (select l.ingredient_id from public.purchase_line l where l.tenant_id = d.tenant_id and l.id = any (rest.lines));
  update public.purchase_line l set purchase_doc_id = rest_id where l.tenant_id = d.tenant_id and l.id = any (rest.lines);
  update public.purchase_doc x set subtotal = d.subtotal - rest.net, tax = d.tax - rest.tax, total = d.total - rest.net - rest.tax
  where x.tenant_id = d.tenant_id and x.id = d.id;
  perform app.api_audit('purchase.split', 'purchase', d.id, jsonb_build_object('total', d.total),
                        jsonb_build_object('total', d.total - rest.net - rest.tax, 'rest_id', rest_id, 'invoice_id', p_invoice), p_request_id);
end
$$;

-- As 20261230102059_purchase_orders.sql, but the movements it undoes are those of its lines.
create or replace function app.reverse_purchase(p_id uuid, p_request_id text default null, out reversal_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  d public.purchase_doc;
  p record;
  e uuid;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  -- a purchase imported before Tamal has no location and moved no stock: there is nothing to reverse
  select * into d from public.purchase_doc x where x.tenant_id = w.tenant_id and x.id = p_id and x.location_id is not null for update;
  if not found then
    raise exception 'purchase % not found', p_id using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, d.location_id);
  if d.status = 'draft' then
    raise exception 'purchase % is a draft', p_id using errcode = '23001', hint = 'Esta compra es un borrador: todavía no movió existencias.';
  end if;
  if d.status = 'reversed' or d.reverses_purchase_id is not null
     or exists (select 1 from public.purchase_doc x where x.tenant_id = w.tenant_id and x.reverses_purchase_id = p_id) then
    raise exception 'purchase % is already reversed', p_id using errcode = '23001', hint = 'Esta compra ya se deshizo.';
  end if;
  if not app.has_permission('finance.write') and exists (
       select 1 from public.expense x join public.purchase_line l on l.tenant_id = x.tenant_id and l.id = x.purchase_line_id
       where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id) then
    raise exception 'purchase % made expenses', p_id using errcode = '42501',
      hint = 'Esta compra guardó gastos y tu cuenta no puede quitarlos. Pide a quien lleva las finanzas que la cancele.';
  end if;
  for e in
    select x.id from public.expense x join public.purchase_line l on l.tenant_id = x.tenant_id and l.id = x.purchase_line_id
    where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id order by x.id
  loop
    perform app.delete_expense(e, p_request_id);  -- what it refuses, refuses the whole reversal
  end loop;
  insert into public.purchase_doc (tenant_id, location_id, supplier_id, kind, status, document_date, received_at, subtotal, tax, total, folio,
                                   currency, created_by, confirmed_by, confirmed_at, reverses_purchase_id)
  values (d.tenant_id, d.location_id, d.supplier_id, d.kind, 'reversed', app.menu_business_day(d.tenant_id, d.location_id), now(),
          d.subtotal, d.tax, d.total, d.folio, d.currency, who, who, now(), d.id)
  returning id into reversal_id;
  insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit, unit_price_net, ingredient_id, qty_base,
                                    line_total, match, expense_category_id)
  select l.tenant_id, reversal_id, l.description, l.qty, l.unit, l.unit_price_net, l.ingredient_id, l.qty_base, l.line_total, l.match, l.expense_category_id
  from public.purchase_line l where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id;
  -- source_line_id is the undone movement's id, as in the undo of a waste
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by)
  select m.tenant_id, m.location_id, m.ingredient_id, 'purchase_reversal', - m.qty_delta, m.unit_cost, - m.value, now(),
         app.menu_business_day(d.tenant_id, d.location_id), 'purchase', reversal_id, m.id, who
  from public.purchase_line l
  join public.stock_movement m on m.tenant_id = l.tenant_id and m.source_type = 'purchase' and m.source_line_id = l.id and m.kind = 'purchase'
  where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id;
  update public.purchase_doc x set status = 'reversed' where x.tenant_id = d.tenant_id and x.id = d.id;
  delete from public.ingredient_alias a where a.tenant_id = d.tenant_id and a.purchase_doc_id = d.id;  -- what it taught is asked again
  -- the box goes back to what the last standing receipt said
  update public.ingredient i set buys_with_iva = coalesce((
    select coalesce(y.includes_iva, x.tax > 0) from public.purchase_doc x
    join public.purchase_line y on y.tenant_id = x.tenant_id and y.purchase_doc_id = x.id
    where x.tenant_id = d.tenant_id and x.kind = 'manual' and x.status = 'confirmed' and y.ingredient_id = i.id
    order by x.created_at desc limit 1), false)
  where d.kind = 'manual' and i.tenant_id = d.tenant_id
    and i.id in (select l.ingredient_id from public.purchase_line l where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id);
  with gone as (
    delete from public.ingredient_price x
    where x.tenant_id = d.tenant_id and x.source_ref = 'purchase:' || d.id
      and x.ingredient_id in (select l.ingredient_id from public.purchase_line l
                              where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id)
    returning x.ingredient_id, x.effective_from)
  select coalesce(array_agg(g.ingredient_id), '{}') as ingredients, min(g.effective_from) as day into p from gone g;
  if p.day is not null then
    perform app.recost_import(d.tenant_id, '{}', p.ingredients, p.day);
  end if;
  perform app.api_audit('purchase.reversed', 'purchase', d.id, jsonb_build_object('status', d.status),
                        jsonb_build_object('status', 'reversed', 'reversal_id', reversal_id), p_request_id);
end
$$;

-- As 20261224230000_supplier_invoices.sql, but `below_zero` reads the movements of its lines.
create or replace function app.purchase_cancel_preview(p_purchase uuid) returns jsonb
language sql stable set search_path = ''
as $$
  with bought as (
    select distinct i.id, i.name, i.base_unit
    from public.purchase_doc d
    join public.purchase_line l on l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id
    join public.ingredient i on i.tenant_id = l.tenant_id and i.id = l.ingredient_id
    where d.id = p_purchase
  ), costs as (
    select b.*, (select p.unit_price_net from app.price_of_record(b.id, app.business_today()) p) as now_is,
           (select p.unit_price_net from public.ingredient_price p
            where p.ingredient_id = b.id and p.source_ref is distinct from 'purchase:' || p_purchase
              and p.effective_from <= app.business_today() and (p.effective_to is null or p.effective_to >= app.business_today())
            order by p.source = 'benchmark', p.effective_from desc, p.entered_by is null,
                     array_position(array['cfdi', 'nota', 'sr_import', 'manual', 'benchmark']::app.ingredient_price_source[], p.source),
                     p.created_at desc
            limit 1) as after
    from bought b
  )
  select jsonb_build_object(
    'costs', coalesce((select jsonb_agg(jsonb_build_object('ingredient_id', c.id, 'name', c.name, 'base_unit', c.base_unit,
                                                           'unit_cost', trim_scale(c.after)::text) order by c.name, c.id)
                       from costs c where c.now_is is distinct from c.after), '[]'),
    -- the reversal takes out what came in, but for what was counted since (app.keep_counted_stock)
    'below_zero', coalesce((select jsonb_agg(i.name order by i.name, i.id)
                            from (select m.location_id, m.ingredient_id, sum(m.qty_delta) as qty from public.purchase_line l
                                  join public.stock_movement m on m.tenant_id = l.tenant_id and m.source_type = 'purchase'
                                    and m.source_line_id = l.id and m.kind = 'purchase'
                                  where l.purchase_doc_id = p_purchase
                                    and not exists (
                                      select 1 from public.stock_count c
                                      join public.stock_count_line cl on cl.tenant_id = c.tenant_id and cl.count_id = c.id
                                      where c.tenant_id = m.tenant_id and c.location_id = m.location_id and c.status = 'closed'
                                        and c.closed_at > m.occurred_at and cl.ingredient_id = m.ingredient_id and cl.counted_qty is not null)
                                  group by m.location_id, m.ingredient_id) x
                            join public.ingredient i on i.id = x.ingredient_id
                            left join public.stock_level s on s.location_id = x.location_id and s.ingredient_id = x.ingredient_id
                            where coalesce(s.on_hand, 0) - x.qty < 0), '[]'),
    'expenses', case when app.has_permission('finance.read') then coalesce((
      select jsonb_agg(jsonb_build_object('category_name', c.name, 'amount', e.amount) order by c.name, e.id)
      from public.purchase_line l
      join public.expense e on e.tenant_id = l.tenant_id and e.purchase_line_id = l.id
      join public.expense_category c on c.tenant_id = e.tenant_id and c.id = e.category_id
      where l.purchase_doc_id = p_purchase), '[]') end)
$$;

revoke all on function app.link_invoice_order(uuid, jsonb, text), app.split_delivery(uuid, uuid, text) from public, anon, service_role;
grant execute on function app.link_invoice_order(uuid, jsonb, text), app.split_delivery(uuid, uuid, text) to authenticated;
