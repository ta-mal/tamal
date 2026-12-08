-- TM-291: closed POS orders into the sales facts (docs/tamal/02-data-model.md section 3.3, "From
-- live orders to facts"; T9). The costing engine and the MermIA readers (app.v_daily_sales,
-- app.v_item_sales_daily, app.paid_tickets, the cancellation and discount details) read
-- sale_ticket, sale_line and payment of `applied` batches; a closed order lands there.
--
-- What an order becomes is decided in Python (apps/api/src/mermia_api/pos/sales_facts.py: the money
-- rules live there); app.pos_project_order writes it, right after the push wrote the order, in the
-- push's transaction (the location's sync lock is held), in a savepoint of its own:
--
-- - Source and batch: the tenant's one `mermia_pos` source (made on first use), and one live batch
--   per location and business date (`slice_key` mermia_pos:<location>:<date>, `applied`, quality
--   `push`). The business date is the stored order's, which never changes (pos_tables' guard), so a
--   ticket never moves between batches.
-- - Ids: md5(tenant, kind, POS id). Stable, so a re-push or a late fact updates the same rows; per
--   tenant, and not choosable by a device, so no POS id can land on an imported row or another
--   tenant's. external_id is the POS id (the order's, the line's, the payment's).
-- - Writes only what differs, and removes the lines and payments no longer in the facts (a line
--   superseded, a payment reversed). Null facts (an open, reopened or merged-away order) remove the
--   ticket. So projecting the same order twice writes nothing.
-- - A line whose menu item is not the tenant's is left out (sale_line.menu_item_id is a foreign
--   key); the answer is how many. An unknown waiter or voider projects as null.
-- - Nothing here has a sync trigger: no change_seq, no sync number (TM-161). A device never pulls a
--   fact.

create function app.pos_sales_fact_id(p_tenant_id uuid, p_kind text, p_pos_id uuid) returns uuid
language sql immutable set search_path = ''
as $$
  select md5('tamal_pos:' || p_tenant_id::text || ':' || p_kind || ':' || p_pos_id::text)::uuid
$$;

-- The tenant's POS source and the live batch of a location's business date, made when missing.
-- The batch is made under the location's sync lock (held by the push). The source is the tenant's:
-- two locations can make it at once, so it is made under a lock of the tenant, taken only when it
-- is missing.
create function app.pos_sales_batch(p_tenant_id uuid, p_location_id uuid, p_business_date date)
returns table (source_id uuid, batch_id uuid)
language plpgsql set search_path = ''
as $$
declare
  slice constant text := 'mermia_pos:' || p_location_id::text || ':' || p_business_date::text;
  src uuid;
  b uuid;
begin
  select ib.source_id, ib.id into src, b from public.import_batch ib
  where ib.tenant_id = p_tenant_id and ib.slice_key = slice and ib.status = 'applied';
  if b is not null then
    return query select src, b;
    return;
  end if;
  select s.id into src from public.source s
  where s.tenant_id = p_tenant_id and s.kind = 'mermia_pos' and s.location_id is null
  order by s.created_at, s.id limit 1;
  if src is null then
    perform pg_advisory_xact_lock(hashtextextended('app.pos_sales_source:' || p_tenant_id::text, 0));
    select s.id into src from public.source s
    where s.tenant_id = p_tenant_id and s.kind = 'mermia_pos' and s.location_id is null
    order by s.created_at, s.id limit 1;
    if src is null then
      insert into public.source (tenant_id, kind) values (p_tenant_id, 'mermia_pos') returning id into src;
    end if;
  end if;
  insert into public.import_batch (tenant_id, source_id, location_id, parser, slice_key, status, quality, applied_at)
  values (p_tenant_id, src, p_location_id, 'tamal_pos@v1', slice, 'applied', 'push', now())
  returning id into b;
  return query select src, b;
end
$$;

-- The lines of the facts whose menu item is the tenant's, with their fact ids; an unknown voider is
-- null.
create function app.pos_sales_lines(p_tenant_id uuid, p_facts jsonb)
returns table (id uuid, pos_id uuid, menu_item_id uuid, qty numeric, unit_price bigint, discount bigint,
               tax bigint, net bigint, is_void boolean, void_reason text, voided_by uuid)
language sql stable set search_path = ''
as $$
  select app.pos_sales_fact_id(p_tenant_id, 'line', (j ->> 'id')::uuid), (j ->> 'id')::uuid, m.id,
         (j ->> 'qty')::numeric, (j ->> 'unit_price')::bigint, (j ->> 'discount')::bigint,
         (j ->> 'tax')::bigint, (j ->> 'net')::bigint, (j ->> 'is_void')::boolean, j ->> 'void_reason',
         (select st.id from public.staff st
          where st.tenant_id = p_tenant_id and st.id = (j ->> 'voided_by')::uuid)
  from jsonb_array_elements(p_facts -> 'lines') j
  join public.menu_item m on m.tenant_id = p_tenant_id and m.id = (j ->> 'menu_item_id')::uuid
$$;

-- p_facts: TicketFacts.as_json() (sales_facts.py), or null for none.
create function app.pos_project_order(p_device_id uuid, p_order_id uuid, p_facts jsonb) returns integer
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  day date;
  tid uuid;
  src uuid;
  b uuid;
  lines uuid[];
  payments uuid[];
  left_out integer;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  select o.business_date into day from public.pos_order o
  where o.tenant_id = t and o.location_id = loc and o.id = p_order_id;
  if not found then
    raise exception 'pos facts: order % is not an order of this location', p_order_id
      using errcode = '42501', constraint = 'pos_document_refused';
  end if;
  tid := app.pos_sales_fact_id(t, 'order', p_order_id);

  if p_facts is null then
    delete from public.payment y where y.tenant_id = t and y.ticket_id = tid;
    delete from public.sale_line l where l.tenant_id = t and l.ticket_id = tid;
    delete from public.sale_ticket s where s.tenant_id = t and s.id = tid;
    return 0;
  end if;

  select x.source_id, x.batch_id into src, b from app.pos_sales_batch(t, loc, day) x;

  insert into public.sale_ticket as s (
    id, tenant_id, location_id, source_id, external_id, batch_id, business_date, opened_at, closed_at,
    channel, table_label, guests, staff_id, subtotal, discount, tax, tip, total, status, fiscal_status)
  select tid, t, loc, src, p_order_id::text, b, day, (f ->> 'opened_at')::timestamptz,
         (f ->> 'closed_at')::timestamptz, (f ->> 'channel')::app.sale_channel, f ->> 'table_label',
         (f ->> 'guests')::int,
         (select st.id from public.staff st where st.tenant_id = t and st.id = (f ->> 'staff_id')::uuid),
         (f ->> 'subtotal')::bigint, (f ->> 'discount')::bigint, (f ->> 'tax')::bigint,
         (f ->> 'tip')::bigint, (f ->> 'total')::bigint, (f ->> 'status')::app.ticket_status,
         (f ->> 'fiscal_status')::app.fiscal_status
  from (select p_facts as f) x
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, opened_at = excluded.opened_at,
    closed_at = excluded.closed_at, channel = excluded.channel, table_label = excluded.table_label,
    guests = excluded.guests, staff_id = excluded.staff_id, subtotal = excluded.subtotal,
    discount = excluded.discount, tax = excluded.tax, tip = excluded.tip, total = excluded.total,
    status = excluded.status, fiscal_status = excluded.fiscal_status
  where s.tenant_id = t
    and (s.source_id, s.batch_id, s.opened_at, s.closed_at, s.channel, s.table_label, s.guests,
         s.staff_id, s.subtotal, s.discount, s.tax, s.tip, s.total, s.status, s.fiscal_status)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.opened_at, excluded.closed_at, excluded.channel,
         excluded.table_label, excluded.guests, excluded.staff_id, excluded.subtotal, excluded.discount,
         excluded.tax, excluded.tip, excluded.total, excluded.status, excluded.fiscal_status);

  -- Lines whose menu item is the tenant's; the others are counted and left out.
  lines := array(select x.id from app.pos_sales_lines(t, p_facts) x);
  left_out := jsonb_array_length(p_facts -> 'lines') - cardinality(lines);

  delete from public.sale_line l where l.tenant_id = t and l.ticket_id = tid and l.id <> all (lines);
  insert into public.sale_line as l (
    id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, menu_item_id, qty,
    unit_price, discount, tax, net, is_void, void_reason, voided_by)
  select x.id, t, loc, src, x.pos_id::text, b, tid, x.menu_item_id, x.qty, x.unit_price, x.discount,
         x.tax, x.net, x.is_void, x.void_reason, x.voided_by
  from app.pos_sales_lines(t, p_facts) x
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, menu_item_id = excluded.menu_item_id,
    qty = excluded.qty, unit_price = excluded.unit_price, discount = excluded.discount, tax = excluded.tax,
    net = excluded.net, is_void = excluded.is_void, void_reason = excluded.void_reason,
    voided_by = excluded.voided_by
  where l.tenant_id = t and l.ticket_id = tid
    and (l.source_id, l.batch_id, l.menu_item_id, l.qty, l.unit_price, l.discount, l.tax, l.net,
         l.is_void, l.void_reason, l.voided_by)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.menu_item_id, excluded.qty, excluded.unit_price,
         excluded.discount, excluded.tax, excluded.net, excluded.is_void, excluded.void_reason,
         excluded.voided_by);

  payments := array(select app.pos_sales_fact_id(t, 'payment', (j ->> 'id')::uuid)
                    from jsonb_array_elements(p_facts -> 'payments') j);
  delete from public.payment y where y.tenant_id = t and y.ticket_id = tid and y.id <> all (payments);
  insert into public.payment as y (
    id, tenant_id, location_id, source_id, external_id, batch_id, ticket_id, method, amount, tip,
    provider_ref)
  select app.pos_sales_fact_id(t, 'payment', (j ->> 'id')::uuid), t, loc, src, j ->> 'id', b, tid,
         (j ->> 'method')::app.payment_method, (j ->> 'amount')::bigint, (j ->> 'tip')::bigint,
         j ->> 'provider_ref'
  from jsonb_array_elements(p_facts -> 'payments') j
  on conflict (id) do update set
    source_id = excluded.source_id, batch_id = excluded.batch_id, method = excluded.method,
    amount = excluded.amount, tip = excluded.tip, provider_ref = excluded.provider_ref
  where y.tenant_id = t and y.ticket_id = tid
    and (y.source_id, y.batch_id, y.method, y.amount, y.tip, y.provider_ref)
        is distinct from
        (excluded.source_id, excluded.batch_id, excluded.method, excluded.amount, excluded.tip,
         excluded.provider_ref);

  return left_out;
end
$$;

revoke all on function
  app.pos_sales_fact_id(uuid, text, uuid), app.pos_sales_batch(uuid, uuid, date),
  app.pos_sales_lines(uuid, jsonb), app.pos_project_order(uuid, uuid, jsonb)
  from public;
grant execute on function app.pos_project_order(uuid, uuid, jsonb) to service_role;
