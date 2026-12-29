-- TM-2069: purchase orders ("por recibir") and their partial deliveries (docs/tamal/03-api-contract.md, `/v1/purchase-orders`).
--
-- 1. purchase_order and purchase_order_line: what was asked for. An order moves no stock, no price and no money.
-- 2. A delivery is a confirmed purchase whose lines name the order lines they bring (purchase_line.purchase_order_line_id). It goes in
--    through app.enter_goods, the body of app.create_receipt taken out so that both share it: stock, today's price, the IVA box.
-- 3. What came in, what is pending and the order's status are never stored: they are read from the deliveries that stand, so reversing
--    one (app.reverse_purchase) puts its quantity back to pending with nothing else to write.
-- 4. A delivery whose invoice arrives later is reversed by it (`same_goods`). purchase_doc.replaced_by_purchase_id names that invoice, and
--    while it stands the order counts what the invoice brought (purchase_line.invoiced_qty_base), not what was typed.
-- 5. IVA is per line (purchase_line.includes_iva): one delivery can bring goods with and without it.
--
-- Every write: an account session with purchasing.write, the location in the member's scope (P0002 = 404), app.inventory_lock (so two
-- deliveries, or a delivery and a cancellation, go one after the other) and one audit row. HINT is the Spanish sentence for the person.

create table public.purchase_order (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  supplier_id uuid,
  created_by uuid not null,
  cancelled_at timestamptz,
  cancelled_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, id),
  constraint purchase_order_cancelled_by_someone check ((cancelled_at is null) = (cancelled_by is null)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, supplier_id) references public.supplier (tenant_id, id) on delete restrict
);
create index purchase_order_supplier_idx on public.purchase_order (tenant_id, supplier_id);
select app.finish_table('public.purchase_order', 'location', 'location_id');
select app.require_permission('public.purchase_order', 'purchasing.read');

create table public.purchase_order_line (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  purchase_order_id uuid not null,
  ingredient_id uuid not null,
  qty numeric(18, 6) not null check (qty > 0),
  unit text not null check (char_length(unit) <= 120),
  qty_base numeric(18, 6) not null check (qty_base > 0),  -- as the pack was when it was ordered
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, purchase_order_id, ingredient_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, location_id, purchase_order_id) references public.purchase_order (tenant_id, location_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict
);
create index purchase_order_line_order_idx on public.purchase_order_line (tenant_id, location_id, purchase_order_id);
create index purchase_order_line_ingredient_idx on public.purchase_order_line (tenant_id, ingredient_id);
select app.tag('public.purchase_order_line', 'unit=quantity', array['qty', 'qty_base']);
select app.tag('public.purchase_order_line', 'values not yet specified', array['unit']);
select app.finish_table('public.purchase_order_line', 'location', 'location_id');
select app.require_permission('public.purchase_order_line', 'purchasing.read');

alter table public.purchase_doc
  add column replaced_by_purchase_id uuid,
  add foreign key (tenant_id, replaced_by_purchase_id) references public.purchase_doc (tenant_id, id) on delete restrict;
create index purchase_doc_replaced_by_idx on public.purchase_doc (tenant_id, replaced_by_purchase_id);
comment on column public.purchase_doc.replaced_by_purchase_id is
  'A reversed purchase typed by hand: the invoice of the same goods, which counts for the order while it stands';

alter table public.purchase_line
  add column purchase_order_line_id uuid,
  add column includes_iva boolean,
  add column invoiced_qty_base numeric(18, 6) check (invoiced_qty_base >= 0),
  add foreign key (tenant_id, purchase_order_line_id) references public.purchase_order_line (tenant_id, id) on delete restrict;
create index purchase_line_order_line_idx on public.purchase_line (tenant_id, purchase_order_line_id);
select app.tag('public.purchase_line', 'unit=quantity', array['invoiced_qty_base']);
comment on column public.purchase_line.purchase_order_line_id is
  'The line of the order it delivers; on an invoice, only of what it brought and the delivery it replaced did not say';
comment on column public.purchase_line.includes_iva is 'Typed by hand: what was paid included 16 % IVA; null = an invoice, or from before TM-2069';

-- What is missing of what was ordered (negative = it came over). A pack received in parts leaves a trace of rounding, which is not goods:
-- up to a hundred-thousandth of the order, and never more than 0.01 of the base unit. No search_path, so that it is inlined.
create function app.order_gap(p_ordered numeric, p_received numeric) returns numeric
language sql immutable
as $$
  select case when abs(p_ordered - p_received) <= least(p_ordered * 0.00001, 0.01) then 0 else p_ordered - p_received end
$$;

-- The lines of the orders with what came of each, in the base unit: its deliveries that stand, or what the invoice saved over one says.
-- `documents`: those purchases, the reversed ones too, each with its invoice in its place while that one stands.
-- Each line looks its deliveries up by itself: joined as two whole sets, the planner could rescan one for every row of the other when its
-- statistics were behind.
create view app.v_order_line with (security_invoker = true) as
  select o.id, o.tenant_id, o.location_id, o.purchase_order_id, o.ingredient_id, o.qty, o.unit, o.qty_base, x.received,
         app.order_gap(o.qty_base, x.received) as gap, x.documents
  from public.purchase_order_line o
  cross join lateral (
    select coalesce(sum(case when d.status = 'confirmed' then l.qty_base when n.status = 'confirmed' then l.invoiced_qty_base end), 0) as received,
           array_agg(case when n.status = 'confirmed' then n.id else d.id end) as documents
    from public.purchase_line l
    join public.purchase_doc d on d.tenant_id = l.tenant_id and d.id = l.purchase_doc_id
    left join public.purchase_doc n on n.tenant_id = d.tenant_id and n.id = d.replaced_by_purchase_id
    where l.tenant_id = o.tenant_id and l.purchase_order_line_id = o.id) x;
revoke all on app.v_order_line from public, anon, authenticated, service_role;
grant select on app.v_order_line to authenticated;

-- The contract's PurchaseOrderStatus.
create function app.purchase_order_status(p_order uuid) returns text
language sql stable set search_path = ''
as $$
  select case when o.cancelled_at is not null then 'cancelled'
              when exists (select 1 from app.v_order_line l where l.tenant_id = o.tenant_id and l.purchase_order_id = o.id and l.gap > 0) then 'pending'
              else 'received' end
  from public.purchase_order o where o.id = p_order
$$;

-- `p_doc` is the contract's PurchaseOrderCreate.
create function app.create_purchase_order(p_doc jsonb, p_request_id text default null, out order_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  seller public.supplier;
  ing public.ingredient;
  l jsonb;
  qty numeric;
  base numeric;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  if p_doc ->> 'supplier_id' is not null then
    select * into seller from public.supplier s where s.tenant_id = w.tenant_id and s.id = (p_doc ->> 'supplier_id')::uuid;
    if not found then
      raise exception 'supplier % not found', p_doc ->> 'supplier_id' using errcode = 'P0002';
    end if;
    if not seller.is_active then
      raise exception 'the supplier is archived' using errcode = '22023', detail = 'supplier_id',
        hint = 'Este proveedor está archivado: actívalo primero.';
    end if;
  end if;
  if coalesce(jsonb_array_length(p_doc -> 'lines'), 0) = 0 then
    raise exception 'an order has lines' using errcode = '22023', detail = 'lines';
  end if;
  insert into public.purchase_order (tenant_id, location_id, supplier_id, created_by)
  values (w.tenant_id, loc, seller.id, (app.api_caller()).user_id)
  returning id into order_id;
  for l in select e.value from jsonb_array_elements(p_doc -> 'lines') with ordinality e order by e.ordinality loop
    ing := app.bought_ingredient(w.tenant_id, (l ->> 'ingredient_id')::uuid);
    qty := app.inv_num(l, 'qty', 0, 1000000000000, true);
    base := round(qty * app.unit_factor(ing.id, l ->> 'unit'), 6);
    if qty is null or round(qty, 6) = 0 or base = 0 then
      raise exception 'qty is needed, above 0' using errcode = '22023', detail = 'qty';
    end if;
    insert into public.purchase_order_line (tenant_id, location_id, purchase_order_id, ingredient_id, qty, unit, qty_base)
    values (w.tenant_id, loc, order_id, ing.id, qty, l ->> 'unit', base);
  end loop;
  perform app.api_audit('purchase_order.created', 'purchase_order', order_id, null,
                        jsonb_build_object('location_id', loc, 'supplier_id', seller.id, 'lines', p_doc -> 'lines'), p_request_id);
end
$$;

-- What is still pending will not come; what came in stays. Cancelling twice does nothing.
create function app.cancel_purchase_order(p_id uuid, p_request_id text default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  o public.purchase_order;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  o := app.purchase_order_of(w.tenant_id, w.all_locations, w.location_ids, p_id);
  if o.cancelled_at is not null then
    return p_id;
  end if;
  if app.purchase_order_status(p_id) = 'received' then
    raise exception 'purchase order % has nothing pending', p_id using errcode = '23001',
      hint = 'Este pedido ya se recibió completo: no queda nada por cancelar.';
  end if;
  update public.purchase_order x set cancelled_at = now(), cancelled_by = (app.api_caller()).user_id
  where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('purchase_order.cancelled', 'purchase_order', p_id, jsonb_build_object('status', 'pending'),
                        jsonb_build_object('status', 'cancelled'), p_request_id);
  return p_id;
end
$$;

-- P0002 unless the order is the tenant's and at a location in the writer's scope.
create function app.purchase_order_of(p_tenant uuid, p_all boolean, p_locations uuid[], p_id uuid) returns public.purchase_order
language plpgsql set search_path = ''
as $$
declare
  o public.purchase_order;
begin
  select * into o from public.purchase_order x where x.tenant_id = p_tenant and x.id = p_id for update;
  if not found then
    raise exception 'purchase order % not found', p_id using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(p_tenant, p_all, p_locations, o.location_id);
  return o;
end
$$;

-- An ingredient that can be bought now.
create function app.bought_ingredient(p_tenant uuid, p_id uuid) returns public.ingredient
language plpgsql stable set search_path = ''
as $$
declare
  ing public.ingredient;
begin
  select * into ing from public.ingredient i where i.tenant_id = p_tenant and i.id = p_id;
  if not found then
    raise exception 'ingredient % not found', p_id using errcode = 'P0002';
  end if;
  if ing.is_prepared then
    raise exception 'a prepared ingredient is not bought' using errcode = '22023', detail = 'ingredient_id',
      hint = '«' || left(ing.name, 40) || '» es una preparación y no se compra: registra la entrada de sus ingredientes.';
  end if;
  if not ing.is_active then
    raise exception 'the ingredient is archived' using errcode = '22023', detail = 'ingredient_id',
      hint = '«' || left(ing.name, 40) || '» está archivado: actívalo primero.';
  end if;
  return ing;
end
$$;

-- Goods in, typed by hand: one confirmed purchase, its stock and today's prices. The caller checked who and where, and holds
-- app.inventory_lock. `p_doc`: id, location_id, supplier_id, lines [{ingredient_id, qty, unit, paid, includes_iva, order_line_id}].
create function app.enter_goods(p_tenant uuid, p_doc jsonb) returns uuid
language plpgsql set search_path = ''
as $$
declare
  who constant uuid := (app.api_caller()).user_id;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  day constant date := app.menu_business_day(p_tenant, loc);
  purchase uuid;
  ing public.ingredient;
  l record;
  qty numeric;
  base numeric;
  net bigint;
  price numeric;
  line uuid;
begin
  insert into public.purchase_doc (id, tenant_id, location_id, supplier_id, kind, status, document_date, received_at, subtotal, tax, total,
                                   created_by, confirmed_by, confirmed_at)
  select coalesce((p_doc ->> 'id')::uuid, app.uuid_v7()), p_tenant, loc, (p_doc ->> 'supplier_id')::uuid, 'manual', 'confirmed', day, now(),
         sum(round(x.paid / x.divisor)), sum(x.paid - round(x.paid / x.divisor)), sum(x.paid), who, who, now()
  from (select (e.value ->> 'paid')::bigint as paid, case when (e.value ->> 'includes_iva')::boolean then 1.16 else 1 end as divisor
        from jsonb_array_elements(p_doc -> 'lines') e) x
  returning id into purchase;
  for l in
    select e.value as v, (e.value ->> 'paid')::bigint as paid, coalesce((e.value ->> 'includes_iva')::boolean, false) as with_iva,
           -- the total without IVA, in centavos, as a fraction: rounded once wherever it is used
           case when (e.value ->> 'includes_iva')::boolean then 1.16 else 1 end as divisor
    from jsonb_array_elements(p_doc -> 'lines') with ordinality e order by e.ordinality
  loop
    ing := app.bought_ingredient(p_tenant, (l.v ->> 'ingredient_id')::uuid);
    qty := app.inv_num(l.v, 'qty', 0, 1000000000000, true);
    base := round(qty * app.unit_factor(ing.id, l.v ->> 'unit'), 6);
    if qty is null or round(qty, 6) = 0 or base = 0 then
      raise exception 'qty is needed, above 0' using errcode = '22023', detail = 'qty';
    end if;
    if l.paid is null or l.paid < 0 then
      raise exception 'paid is needed, 0 or more' using errcode = '22023', detail = 'paid';
    end if;
    net := round(l.paid / l.divisor);
    price := round(l.paid / (l.divisor * 100 * base), 6);
    insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit, unit_price_net, ingredient_id, qty_base,
                                      line_total, match, includes_iva, purchase_order_line_id)
    values (p_tenant, purchase, ing.name, qty, l.v ->> 'unit', round(l.paid / (l.divisor * 100 * qty), 6), ing.id, base, net, 'matched',
            l.with_iva, (l.v ->> 'order_line_id')::uuid)
    returning id into line;
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id, created_by)
    values (p_tenant, loc, ing.id, 'purchase', base, price, net, now(), day, 'purchase', purchase, line, who);
    if price > 0 then
      perform app.set_ingredient_price(p_tenant, ing.id, price, 'purchase:' || purchase);
    end if;
    update public.ingredient i set buys_with_iva = l.with_iva
    where i.tenant_id = p_tenant and i.id = ing.id and i.buys_with_iva <> l.with_iva;
  end loop;
  return purchase;
end
$$;

-- As 20261224160000_simple_inventory.sql, through app.enter_goods. `p_doc` is the contract's ReceiptCreate.
create or replace function app.create_receipt(p_doc jsonb, p_request_id text default null, out purchase_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  known public.purchase_doc;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  select * into known from public.purchase_doc d where d.tenant_id = w.tenant_id and d.id = (p_doc ->> 'id')::uuid;
  if found then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, known.location_id);
    purchase_id := known.id;
    return;
  end if;
  purchase_id := app.enter_goods(w.tenant_id, jsonb_build_object(
    'id', p_doc -> 'id', 'location_id', loc, 'lines', jsonb_build_array(p_doc - 'id' - 'location_id' - 'order_line_id')));
  perform app.api_audit('receipt.recorded', 'purchase', purchase_id, null,
                        (select jsonb_build_object('location_id', loc, 'ingredient_id', m.ingredient_id, 'qty_base', trim_scale(m.qty_delta)::text,
                                                   'paid', p_doc -> 'paid', 'includes_iva', coalesce((p_doc ->> 'includes_iva')::boolean, false),
                                                   'unit_cost', trim_scale(m.unit_cost)::text)
                         from public.stock_movement m
                         where m.tenant_id = w.tenant_id and m.source_type = 'purchase' and m.source_id = purchase_id), p_request_id);
end
$$;

-- A delivery: what came of some of the order's lines, and what was paid for it. More than what was ordered goes in too; an order with
-- nothing pending takes no more, so the same delivery typed by two people enters once. `p_doc` is the contract's PurchaseOrderReceipt.
create function app.receive_purchase_order(p_id uuid, p_doc jsonb, p_request_id text default null, out purchase_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  o public.purchase_order;
  status text;
  goods jsonb;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  o := app.purchase_order_of(w.tenant_id, w.all_locations, w.location_ids, p_id);
  status := app.purchase_order_status(p_id);
  if status <> 'pending' then
    raise exception 'purchase order % is %', p_id, status using errcode = '23001',
      hint = case status when 'cancelled' then 'Este pedido se canceló: registra la mercancía sin pedido.'
                         else 'Este pedido ya se recibió completo.' end;
  end if;
  select jsonb_agg(e.value - 'line_id' || jsonb_build_object('ingredient_id', l.ingredient_id, 'order_line_id', l.id) order by e.ordinality)
    into goods
  from jsonb_array_elements(p_doc -> 'lines') with ordinality e
  join public.purchase_order_line l on l.tenant_id = w.tenant_id and l.purchase_order_id = p_id and l.id = (e.value ->> 'line_id')::uuid;
  if goods is null or jsonb_array_length(goods) <> jsonb_array_length(p_doc -> 'lines')
     or (select count(distinct g.value ->> 'order_line_id') from jsonb_array_elements(goods) g) <> jsonb_array_length(goods) then
    raise exception 'each line is one of the order''s, once' using errcode = '22023', detail = 'lines',
      hint = 'Esos productos no son los de este pedido. Ábrelo otra vez.';
  end if;
  purchase_id := app.enter_goods(w.tenant_id, jsonb_build_object('location_id', o.location_id, 'supplier_id', o.supplier_id, 'lines', goods));
  perform app.api_audit('purchase_order.received', 'purchase_order', p_id, jsonb_build_object('status', status),
                        jsonb_build_object('status', app.purchase_order_status(p_id), 'purchase_id', purchase_id, 'lines', p_doc -> 'lines'),
                        p_request_id);
end
$$;

-- The invoice saved in this transaction stands for what had been typed by hand (`same_goods`), reversed now or before. What it says came is
-- what came: its quantity of each ingredient is shared among those deliveries in the proportion they had. What nobody typed counts for the
-- line that ordered it, the first one still pending (of a cancelled order nothing is). A delivery that another standing invoice already took stays with it.
create function app.replace_deliveries(p_deliveries uuid[], p_invoice uuid, p_request_id text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  taken uuid[];
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  update public.purchase_doc d set replaced_by_purchase_id = n.id
  from public.purchase_doc n
  where d.tenant_id = w.tenant_id and d.id = any (p_deliveries) and d.kind = 'manual' and d.status = 'reversed' and d.reverses_purchase_id is null
    and n.tenant_id = d.tenant_id and n.id = p_invoice and n.status = 'confirmed' and n.confirmed_at = now() and n.location_id = d.location_id
    and app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, d.location_id)
    and not exists (select 1 from public.purchase_doc x
                    where x.tenant_id = d.tenant_id and x.id = d.replaced_by_purchase_id and x.status = 'confirmed');
  taken := array(select d.id from public.purchase_doc d where d.tenant_id = w.tenant_id and d.replaced_by_purchase_id = p_invoice order by d.id);
  if taken = '{}' then
    return;
  end if;
  update public.purchase_line x set invoiced_qty_base = share.qty
  from (
    select l.id, round(l.qty_base / sum(l.qty_base) over (partition by l.ingredient_id)
                       * coalesce((select sum(i.qty_base) from public.purchase_line i
                                   where i.tenant_id = w.tenant_id and i.purchase_doc_id = p_invoice and i.ingredient_id = l.ingredient_id), 0), 6) as qty
    from public.purchase_line l
    where l.tenant_id = w.tenant_id and l.purchase_doc_id = any (taken)) share
  where x.tenant_id = w.tenant_id and x.id = share.id;
  update public.purchase_line x set purchase_order_line_id = (
    select o.id from app.v_order_line o
    join public.purchase_order p on p.tenant_id = o.tenant_id and p.id = o.purchase_order_id
    where o.tenant_id = w.tenant_id and o.ingredient_id = x.ingredient_id and o.purchase_order_id in (
      select y.purchase_order_id from public.purchase_line l
      join public.purchase_order_line y on y.tenant_id = l.tenant_id and y.id = l.purchase_order_line_id
      where l.tenant_id = w.tenant_id and l.purchase_doc_id = any (taken))
    order by (o.gap > 0 and p.cancelled_at is null) desc, o.purchase_order_id limit 1)
  where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_invoice and x.ingredient_id is not null
    and not exists (select 1 from public.purchase_line l
                    where l.tenant_id = w.tenant_id and l.purchase_doc_id = any (taken) and l.ingredient_id = x.ingredient_id);
  perform app.api_audit('purchase.replaced_deliveries', 'purchase', p_invoice, null, jsonb_build_object('deliveries', taken), p_request_id);
end
$$;

-- As 20261224230000_supplier_invoices.sql, but the IVA box goes back to what the last standing line said, not its whole purchase.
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
  from public.stock_movement m
  where m.tenant_id = d.tenant_id and m.source_type = 'purchase' and m.source_id = d.id and m.kind = 'purchase';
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

revoke all on function app.purchase_order_of(uuid, boolean, uuid[], uuid), app.bought_ingredient(uuid, uuid), app.enter_goods(uuid, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function app.order_gap(numeric, numeric), app.purchase_order_status(uuid), app.create_purchase_order(jsonb, text),
  app.cancel_purchase_order(uuid, text), app.receive_purchase_order(uuid, jsonb, text), app.replace_deliveries(uuid[], uuid, text)
  from public, anon, service_role;
grant execute on function app.order_gap(numeric, numeric), app.purchase_order_status(uuid), app.create_purchase_order(jsonb, text),
  app.cancel_purchase_order(uuid, text), app.receive_purchase_order(uuid, jsonb, text), app.replace_deliveries(uuid[], uuid, text)
  to authenticated;
