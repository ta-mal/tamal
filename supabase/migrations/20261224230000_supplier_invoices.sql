-- TM-202: a supplier's CFDI becomes a purchase (docs/tamal/03-api-contract.md, v0.86.0). The API reads the XML, which is not kept.
--
-- 1. app.import_purchase saves the invoice as a draft: nothing moves. An invoice (cfdi_uuid) has one standing purchase: a draft is read
--    again in place, a confirmed one is answered, a reversed one no longer counts. `issuer_*` is who sold it, kept because a supplier
--    we do not know is created only when a person confirms.
-- 2. app.confirm_purchase takes every line once, as an ingredient, an expense or neither (it counts in the total and stays in the income
--    statement's "compras sin insumo"). Stock enters now, as a receipt's. An ingredient has one price per invoice: its paid lines' total
--    without IVA over their quantity, rounded once, from the invoice's date (today if that is later), source 'cfdi' and no `entered_by`:
--    a newer cost stays, and so does what a person typed for the same day. An expense goes through app.create_expense and points at its line.
-- 3. app.reverse_purchase also deletes those expenses, through app.delete_expense, and the prices with this purchase's source_ref.
--    app.purchase_cancel_preview says what it would change. What a count found after the purchase stands (app.keep_counted_stock).
-- 4. What a supplier's text means (ingredient_alias) is an ingredient, with the pack of the very ClaveUnidad it came in, or an expense
--    category. In doubt it is asked: a text answered in two ways in one invoice, or left out, is forgotten, and so is what a purchase
--    taught when it is cancelled, unless a later one taught it again.

alter table public.purchase_doc
  add column folio text check (char_length(folio) <= 80),
  add column issuer_name text,
  add column issuer_rfc text,
  drop constraint purchase_doc_tenant_id_cfdi_uuid_key;
create unique index purchase_doc_cfdi_uuid_key on public.purchase_doc (tenant_id, cfdi_uuid) where status <> 'reversed';
select app.add_text_checks('public.purchase_doc');

alter table public.purchase_line
  add column expense_category_id uuid,
  add column unit_code text,
  add foreign key (tenant_id, expense_category_id) references public.expense_category (tenant_id, id) on delete restrict,
  add constraint purchase_line_one_kind check (ingredient_id is null or expense_category_id is null);
create index purchase_line_expense_category_idx on public.purchase_line (tenant_id, expense_category_id);

alter table public.expense
  add column purchase_line_id uuid,
  add foreign key (tenant_id, purchase_line_id) references public.purchase_line (tenant_id, id) on delete restrict,
  add constraint expense_purchase_line_key unique (tenant_id, purchase_line_id);

alter table public.ingredient_alias
  alter column ingredient_id drop not null,
  add column expense_category_id uuid,
  add column unit_code text,
  add column purchase_doc_id uuid,
  add foreign key (tenant_id, expense_category_id) references public.expense_category (tenant_id, id) on delete restrict,
  add foreign key (tenant_id, purchase_doc_id) references public.purchase_doc (tenant_id, id) on delete restrict,
  add constraint ingredient_alias_one_kind check (num_nonnulls(ingredient_id, expense_category_id) = 1);
create index ingredient_alias_expense_category_idx on public.ingredient_alias (tenant_id, expense_category_id);
create index ingredient_alias_purchase_doc_idx on public.ingredient_alias (tenant_id, purchase_doc_id);
comment on column public.purchase_line.unit_code is 'The SAT ClaveUnidad of the invoice, as written; `unit` is how a person says it, and several codes share one';
comment on column public.ingredient_alias.unit_code is 'The ClaveUnidad the pack is of; null = not known (from before TM-202)';
comment on column public.ingredient_alias.purchase_doc_id is 'The last purchase that taught it: cancelling that one forgets it';
select app.add_text_checks('public.purchase_line');
select app.add_text_checks('public.ingredient_alias');

-- As 20261214150000_expenses_api.sql: what suppliers' texts taught about the category, and drafts that suggest it, do not keep it.
create or replace function app.delete_expense_category(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c public.expense_category;
begin
  w := app.finance_actor('finance.write');
  perform app.inventory_lock(w.tenant_id);  -- before the finances', as a purchase takes them
  perform app.finance_lock(w.tenant_id);
  select * into c from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'expense category % not found', p_id using errcode = 'P0002';
  end if;
  if exists (select 1 from public.expense e where e.tenant_id = w.tenant_id and e.category_id = p_id)
     or exists (select 1 from public.recurring_expense r where r.tenant_id = w.tenant_id and r.category_id = p_id)
     or exists (select 1 from public.purchase_line l join public.purchase_doc d on d.tenant_id = l.tenant_id and d.id = l.purchase_doc_id
                where l.tenant_id = w.tenant_id and l.expense_category_id = p_id and d.status <> 'draft') then
    raise exception 'expense category % has expenses; deactivate it instead', p_id using errcode = '23001';
  end if;
  delete from public.ingredient_alias a where a.tenant_id = w.tenant_id and a.expense_category_id = p_id;
  update public.purchase_line l set expense_category_id = null, match = 'unmatched'
  where l.tenant_id = w.tenant_id and l.expense_category_id = p_id;
  delete from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id;
  changed := true;
  perform app.api_audit('expense_category.deleted', 'expense_category', p_id,
                        jsonb_build_object('name', c.name, 'kind', c.kind, 'is_active', c.is_active), null, p_request_id);
end
$$;

-- `p_doc` is the invoice as the API read and matched it (v1/purchases.py).
create function app.import_purchase(p_doc jsonb, p_request_id text default null, out purchase_id uuid, out already_saved boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  known public.purchase_doc;
  ids uuid[] := '{}';
  today date;
  l record;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  already_saved := false;
  select * into known from public.purchase_doc d
  where d.tenant_id = w.tenant_id and d.cfdi_uuid = (p_doc ->> 'cfdi_uuid')::uuid and d.status <> 'reversed' for update;
  if found then
    if known.location_id is null then
      raise exception 'the invoice was imported before Tamal' using errcode = '23001', hint = 'Esta factura ya está registrada.';
    end if;
    if not app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, known.location_id) then
      raise exception 'the invoice is at another location' using errcode = '23001', hint = 'Esta factura ya se subió en otra sucursal.';
    end if;
    purchase_id := known.id;
    if known.status = 'confirmed' then
      already_saved := true;
      return;
    end if;
  end if;
  today := app.price_today(w.tenant_id);
  if (p_doc ->> 'document_date')::date > today + 1 then  -- a day of grace, for a supplier's clock
    raise exception 'the invoice is of the future' using errcode = '22023', detail = 'file',
      hint = 'Esta factura es de una fecha que todavía no llega. Revisa el archivo con tu proveedor.';
  end if;
  if (p_doc ->> 'document_date')::date < today - interval '5 years' then
    raise exception 'the invoice is too old' using errcode = '22023', detail = 'file',
      hint = 'Esta factura tiene más de 5 años y ya no se puede guardar como compra.';
  end if;
  if known.id is not null then
    ids := array(select x.id from public.purchase_line x where x.tenant_id = w.tenant_id and x.purchase_doc_id = known.id order by x.id);
    delete from public.purchase_line x where x.tenant_id = w.tenant_id and x.purchase_doc_id = known.id;
  else
    insert into public.purchase_doc (tenant_id, kind, status, cfdi_uuid, created_by)
    values (w.tenant_id, 'cfdi', 'draft', (p_doc ->> 'cfdi_uuid')::uuid, (app.api_caller()).user_id)
    returning id into purchase_id;
  end if;
  update public.purchase_doc d
  set location_id = loc, supplier_id = (p_doc ->> 'supplier_id')::uuid, issuer_name = p_doc ->> 'issuer_name',
      issuer_rfc = p_doc ->> 'issuer_rfc', folio = p_doc ->> 'folio', issued_at = (p_doc ->> 'issued_at')::timestamptz,
      document_date = (p_doc ->> 'document_date')::date, subtotal = (p_doc ->> 'subtotal')::bigint, tax = (p_doc ->> 'tax')::bigint,
      total = (p_doc ->> 'total')::bigint
  where d.tenant_id = w.tenant_id and d.id = purchase_id;
  -- one by one: a line's id is its place in the invoice, and reading the invoice again keeps it
  for l in select e.value as v, e.ordinality as n from jsonb_array_elements(p_doc -> 'lines') with ordinality e order by e.ordinality loop
    insert into public.purchase_line (id, tenant_id, purchase_doc_id, description, qty, unit, unit_code, unit_price_net, line_total,
                                      ingredient_id, qty_base, expense_category_id, match)
    values (coalesce(ids[l.n], app.uuid_v7()), w.tenant_id, purchase_id, l.v ->> 'description', (l.v ->> 'qty')::numeric, l.v ->> 'unit',
            l.v ->> 'unit_code', (l.v ->> 'unit_price')::numeric, (l.v ->> 'line_total')::bigint, (l.v ->> 'ingredient_id')::uuid,
            (l.v ->> 'qty_base')::numeric, (l.v ->> 'expense_category_id')::uuid, l.v ->> 'match');
  end loop;
  perform app.api_audit('purchase.imported', 'purchase', purchase_id, null,
                        jsonb_build_object('location_id', loc, 'cfdi_uuid', p_doc -> 'cfdi_uuid', 'total', p_doc -> 'total'), p_request_id);
end
$$;

-- purchase_match._key: a text with no plain letters is itself.
create function app.invoice_text_key(p_text text) returns text
language sql immutable set search_path = ''
as $$ select coalesce(nullif(app.normalize_name(p_text), ''), lower(p_text)) $$;

-- `p_doc` is the contract's PurchaseConfirm; null = as the draft says, when it knows every line.
create function app.confirm_purchase(p_id uuid, p_doc jsonb, p_request_id text default null) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  d public.purchase_doc;
  said jsonb := p_doc -> 'lines';
  l record;
  ing public.ingredient;
  supplier uuid;
  day date;
  price_day date;
  per numeric;
  base numeric;
  spent uuid;
  priced uuid[];
  taught jsonb := '[]';
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  select * into d from public.purchase_doc x where x.tenant_id = w.tenant_id and x.id = p_id and x.location_id is not null for update;
  if not found then
    raise exception 'purchase % not found', p_id using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, d.location_id);
  if d.status = 'reversed' then
    raise exception 'purchase % is reversed', p_id using errcode = '23001', hint = 'Esta compra se canceló. Sube la factura otra vez.';
  end if;
  if d.status = 'confirmed' then
    return p_id;
  end if;

  if jsonb_typeof(said) is distinct from 'array' then
    if exists (select 1 from public.purchase_line x where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_id
               and (x.match <> 'matched' or (x.ingredient_id is not null and x.qty_base is null))) then
      raise exception 'purchase % has lines a person must match', p_id using errcode = '23001', hint = 'Falta decir qué es cada producto de la factura.';
    end if;
    select jsonb_agg(jsonb_build_object('line_id', x.id, 'ingredient_id', x.ingredient_id, 'qty_per_unit', x.qty_base / x.qty,
                                        'expense_category_id', x.expense_category_id)) into said
    from public.purchase_line x where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_id;
  end if;
  if (select array_agg((e.value ->> 'line_id')::uuid order by (e.value ->> 'line_id')::uuid) from jsonb_array_elements(said) e)
     is distinct from (select array_agg(x.id order by x.id) from public.purchase_line x where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_id) then
    raise exception 'every line of the draft goes once' using errcode = '22023', detail = 'lines',
      hint = 'La factura cambió mientras la revisabas. Ábrela otra vez.';
  end if;
  if exists (select 1 from jsonb_array_elements(said) e where e.value ->> 'expense_category_id' is not null) then
    if not app.has_permission('finance.write') then
      raise exception 'an expense needs finance.write' using errcode = '42501',
        hint = 'Tu cuenta no puede guardar gastos. Deja fuera esas líneas o pide a quien lleva las finanzas que guarde la factura.';
    end if;
    if p_doc ->> 'payment_method' is null then
      raise exception 'an expense needs a payment method' using errcode = '22023', detail = 'payment_method',
        hint = 'Elige cómo pagaste la factura.';
    end if;
  end if;

  -- who sold it: by RFC first. One the draft found by name, if it has no RFC of its own yet, gets this one.
  select s.id into supplier from public.supplier s
  where s.tenant_id = w.tenant_id and upper(btrim(s.rfc)) = upper(btrim(d.issuer_rfc)) order by s.id = d.supplier_id desc, s.created_at, s.id limit 1;
  if supplier is null then
    select s.id into supplier from public.supplier s
    where s.tenant_id = w.tenant_id and s.id = d.supplier_id and (d.issuer_rfc is null or nullif(btrim(s.rfc), '') is null);
  end if;
  if supplier is null then
    insert into public.supplier (tenant_id, name, rfc, kind) values (w.tenant_id, d.issuer_name, d.issuer_rfc, 'cfdi') returning id into supplier;
    perform app.api_audit('supplier.created', 'supplier', supplier, null, jsonb_build_object('purchase_id', p_id), p_request_id);
  else
    update public.supplier s set rfc = d.issuer_rfc where s.tenant_id = w.tenant_id and s.id = supplier and nullif(btrim(s.rfc), '') is null and d.issuer_rfc is not null;
  end if;

  day := app.menu_business_day(w.tenant_id, d.location_id);
  price_day := least(d.document_date, app.price_today(w.tenant_id));
  for l in
    select x.*, coalesce(x.line_total, round(x.qty * x.unit_price_net * 100)::bigint) as net, '«' || left(x.description, 40) || '»' as named,
           (e.value ->> 'ingredient_id')::uuid as say_ingredient, (e.value ->> 'expense_category_id')::uuid as say_category, e.value as say
    from public.purchase_line x
    join jsonb_array_elements(said) e on (e.value ->> 'line_id')::uuid = x.id
    where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_id order by x.id
  loop
    if l.say_ingredient is not null and l.say_category is not null then
      raise exception 'a line is an ingredient or an expense' using errcode = '22023', detail = 'lines';
    end if;
    if l.say_ingredient is not null then
      select * into ing from public.ingredient i where i.tenant_id = w.tenant_id and i.id = l.say_ingredient;
      if not found then
        raise exception 'ingredient % not found', l.say_ingredient using errcode = 'P0002';
      end if;
      if ing.is_prepared then
        raise exception 'a prepared ingredient is not bought' using errcode = '22023', detail = 'ingredient_id',
          hint = '«' || left(ing.name, 40) || '» es una preparación y no se compra. Elige otro insumo para ' || l.named || '.';
      end if;
      if not ing.is_active then
        raise exception 'the ingredient is archived' using errcode = '22023', detail = 'ingredient_id',
          hint = '«' || left(ing.name, 40) || '» está archivado. Actívalo o elige otro insumo para ' || l.named || '.';
      end if;
      per := (l.say ->> 'qty_per_unit')::numeric;
      if per is null then
        begin
          per := app.unit_factor(ing.id, l.unit);
        exception when invalid_parameter_value then
          raise exception 'qty_per_unit is needed' using errcode = '22023', detail = 'qty_per_unit',
            hint = 'Falta decir cuánto trae cada ' || l.unit || ' de ' || l.named || '.';
        end;
      end if;
      base := round(l.qty * per, 6);
      if base <= 0 or base >= 1000000000000 then  -- NaN is above every number
        raise exception 'qty_per_unit is out of range' using errcode = '22023', detail = 'qty_per_unit',
          hint = 'Revisa cuánto trae cada ' || l.unit || ' de ' || l.named || '.';
      end if;
      update public.purchase_line x set ingredient_id = ing.id, expense_category_id = null, qty_base = base, match = 'matched'
      where x.tenant_id = w.tenant_id and x.id = l.id;
      insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                         business_date, source_type, source_id, source_line_id, created_by)
      values (w.tenant_id, d.location_id, ing.id, 'purchase', base, round(l.net / (100 * base), 6), l.net, now(), day, 'purchase', p_id, l.id, who);
      -- a kilo or a liter needs no pack; anything else keeps what one holds
      if (l.unit, ing.base_unit::text, per) in (('kg', 'g', 1000), ('g', 'g', 1), ('l', 'ml', 1000), ('ml', 'ml', 1)) then
        per := null;
      end if;
      taught := taught || jsonb_build_object('text', l.description, 'ingredient', ing.id, 'pack', round(per, 6), 'unit', ing.base_unit, 'code', l.unit_code);
    elsif l.say_category is not null then
      if not exists (select 1 from public.expense_category c where c.tenant_id = w.tenant_id and c.id = l.say_category and c.is_active) then
        raise exception 'no such active category' using errcode = '22023', detail = 'expense_category_id',
          hint = 'La categoría de ' || l.named || ' ya no está disponible. Elige otra.';
      end if;
      update public.purchase_line x set ingredient_id = null, expense_category_id = l.say_category, qty_base = null, match = 'matched'
      where x.tenant_id = w.tenant_id and x.id = l.id;
      if l.net > 0 then  -- a free line has nothing to subtract
        spent := app.create_expense(jsonb_build_object(
          'location_id', d.location_id, 'category_id', l.say_category, 'amount', l.net, 'business_date', d.document_date,
          'payment_method', p_doc ->> 'payment_method', 'description', l.description,
          'supplier_id', (select s.id from public.supplier s where s.tenant_id = w.tenant_id and s.id = supplier and s.is_active)), p_request_id);
        update public.expense x set purchase_line_id = l.id where x.tenant_id = w.tenant_id and x.id = spent;
      end if;
      taught := taught || jsonb_build_object('text', l.description, 'category', l.say_category);
    else
      update public.purchase_line x set ingredient_id = null, expense_category_id = null, qty_base = null, match = 'unmatched'
      where x.tenant_id = w.tenant_id and x.id = l.id;
      taught := taught || jsonb_build_object('text', l.description);
    end if;
  end loop;

  -- what each text means now, compared as the API does (purchase_match.py): one answer, or none is kept
  delete from public.ingredient_alias a
  where a.tenant_id = w.tenant_id and a.supplier_id = supplier
    and app.invoice_text_key(a.source_text) in (select app.invoice_text_key(e.value ->> 'text') from jsonb_array_elements(taught) e);
  insert into public.ingredient_alias (tenant_id, supplier_id, source_text, ingredient_id, expense_category_id, pack_qty, pack_unit, unit_code,
                                       purchase_doc_id, confirmed_by)
  select w.tenant_id, supplier, min(e.value ->> 'text'), (x.says ->> 'ingredient')::uuid, (x.says ->> 'category')::uuid, (x.says ->> 'pack')::numeric,
         case when x.says ->> 'pack' is not null then x.says ->> 'unit' end, x.says ->> 'code', p_id, who
  from jsonb_array_elements(taught) e cross join lateral (select e.value - 'text' as says) x
  where app.invoice_text_key(e.value ->> 'text') in (
    select app.invoice_text_key(o.value ->> 'text') from jsonb_array_elements(taught) o group by 1 having count(distinct o.value - 'text') = 1)
    and x.says <> '{}'
  group by app.invoice_text_key(e.value ->> 'text'), x.says;

  with paid as (
    -- a free line adds stock and leaves the price, as a receipt of $0
    select x.ingredient_id, round(sum(coalesce(x.line_total, round(x.qty * x.unit_price_net * 100))) / (100 * sum(x.qty_base)), 6) as price
    from public.purchase_line x
    where x.tenant_id = w.tenant_id and x.purchase_doc_id = p_id and x.ingredient_id is not null
      and coalesce(x.line_total, round(x.qty * x.unit_price_net * 100)) > 0
    group by x.ingredient_id
  ), ins as (
    insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source, source_ref, created_at)
    select w.tenant_id, p.ingredient_id, p.price, price_day, 'cfdi', 'purchase:' || p_id, clock_timestamp() from paid p where p.price > 0
    returning ingredient_id)
  select coalesce(array_agg(i.ingredient_id), '{}') into priced from ins i;
  perform app.recost_import(w.tenant_id, '{}', priced, price_day);

  update public.purchase_doc x
  set status = 'confirmed', supplier_id = supplier, received_at = now(), confirmed_by = who, confirmed_at = now()
  where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('purchase.confirmed', 'purchase', p_id, jsonb_build_object('status', 'draft'),
                        jsonb_build_object('status', 'confirmed', 'supplier_id', supplier, 'lines', said, 'payment_method', p_doc -> 'payment_method'),
                        p_request_id);
  return p_id;
end
$$;

-- As 20261224160000_simple_inventory.sql, for an invoice too: its expenses go, and its prices, which nobody typed.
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
    select x.tax > 0 from public.purchase_doc x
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

-- The contract's CancelPreview, read as the caller. The order is app.price_of_record's: what is left when this purchase's prices go.
create function app.purchase_cancel_preview(p_purchase uuid) returns jsonb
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
                            from (select m.location_id, m.ingredient_id, sum(m.qty_delta) as qty from public.stock_movement m
                                  where m.source_type = 'purchase' and m.source_id = p_purchase and m.kind = 'purchase'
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

-- As 20261224180000_sales_before_a_count.sql, and a cancelled purchase too: it left when it came in, so the first count after that
-- moment already saw what there really was. The stock stays as counted and that count's shortage shrinks by the purchase.
create or replace function app.keep_counted_stock() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  line uuid := new.source_line_id;
  left_at timestamptz;
begin
  if new.kind = 'purchase_reversal' then
    select m.occurred_at into left_at from public.stock_movement m where m.tenant_id = new.tenant_id and m.id = new.source_line_id;
  else
    if new.source_type = 'waste' then
      select w.order_line_id into line from public.waste_entry w where w.tenant_id = new.tenant_id and w.id = new.source_id;
    end if;
    select l.sent_at into left_at from public.pos_order_line l where l.tenant_id = new.tenant_id and l.id = line;
  end if;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select new.tenant_id, new.location_id, new.ingredient_id, 'count_adjustment', - new.qty_delta, x.unit_cost,
         round(- new.qty_delta * x.unit_cost * 100)::bigint, c.closed_at,
         app.menu_business_day(new.tenant_id, new.location_id, c.closed_at), 'stock_count', c.id, new.id
  from public.stock_count c
  join public.stock_count_line cl on cl.tenant_id = c.tenant_id and cl.count_id = c.id
  left join public.stock_count_expected x on x.tenant_id = cl.tenant_id and x.count_line_id = cl.id
  where c.tenant_id = new.tenant_id and c.location_id = new.location_id and c.status = 'closed'
    and c.closed_at > coalesce(left_at, new.occurred_at)
    and cl.ingredient_id = new.ingredient_id and cl.counted_qty is not null
  order by c.closed_at, c.id
  limit 1;
  return null;
end
$$;
drop trigger keep_counted_stock on public.stock_movement;
create trigger keep_counted_stock after insert on public.stock_movement
  for each row when (new.source_type in ('order_line', 'waste') or new.kind = 'purchase_reversal') execute function app.keep_counted_stock();

-- As 20261224120000_income_statement_every_left_out.sql, but for the purchase lines saved as an expense.
create or replace function app.income_statement_gaps(p_tenant uuid, p_locs uuid[], p_start date, p_end date)
returns table (day date, gap text, ref uuid, amount bigint)
language sql stable security definer set search_path = ''
as $$
  with facts as (
    -- the orders whose sales are facts, as app.income_statement_days reads them
    select o.id as order_id, o.location_id, o.business_date as day
    from public.sale_ticket t
    join public.import_batch b on b.tenant_id = t.tenant_id and b.id = t.batch_id and b.status = 'applied'
    join public.source sr on sr.tenant_id = t.tenant_id and sr.id = t.source_id and sr.kind = 'mermia_pos'
    join public.pos_order o on o.tenant_id = t.tenant_id and o.location_id = t.location_id
     and o.id = (case when t.external_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then t.external_id::uuid end)
    where t.tenant_id = p_tenant and t.location_id = any (p_locs) and t.business_date between p_start and p_end
      and t.status = 'paid' and not t.voids_only and o.status = 'closed'
  ), moves as (
    -- a sale and its return by the order's day, waste and counts by their own
    select f.location_id, f.day, m.ingredient_id, 'sale' as grp, m.qty_delta, m.value
    from facts f
    join public.stock_movement m on m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_id = f.order_id
     and m.kind in ('sale', 'sale_return')
    union all
    select m.location_id, m.business_date, m.ingredient_id, m.kind::text, m.qty_delta, m.value
    from public.stock_movement m
    where m.tenant_id = p_tenant and m.location_id = any (p_locs) and m.kind in ('waste', 'count_adjustment')
      and m.business_date between p_start and p_end
  )
  select x.day, 'no_price', x.ingredient_id, null::bigint
  from moves x
  where x.value is null
  group by x.location_id, x.day, x.ingredient_id, x.grp
  having sum(x.qty_delta) <> 0
  union all
  select f.day, 'not_depleted', l.id, null::bigint
  from facts f
  join public.pos_order_line l on l.tenant_id = p_tenant and l.order_id = f.order_id and l.superseded_by is null
   and (l.void_at is null or l.void_was_prepared)
  join public.sale_depletion_failure x on x.tenant_id = p_tenant and x.line_id = l.id
  where not exists (select 1 from public.stock_movement m
                    where m.tenant_id = p_tenant and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale')
  union all
  -- a draft, a reversed purchase and the document that reverses one are not purchases
  select p.document_date, 'unlinked_purchase', pl.id,
         coalesce(pl.line_total, round(pl.qty * pl.unit_price_net * 100))::bigint
  from public.purchase_doc p
  join public.purchase_line pl on pl.tenant_id = p.tenant_id and pl.purchase_doc_id = p.id and pl.ingredient_id is null
  where p.tenant_id = p_tenant and p.location_id = any (p_locs) and p.document_date between p_start and p_end
    and p.status = 'confirmed' and p.reverses_purchase_id is null
    -- TM-202: a line saved as an expense is in the expenses (if that is deleted, it is said again)
    and not exists (select 1 from public.expense e where e.tenant_id = pl.tenant_id and e.purchase_line_id = pl.id)
    and not exists (select 1 from public.purchase_doc r where r.tenant_id = p_tenant and r.reverses_purchase_id = p.id)
  union all
  -- closed and with no ticket that counts (a change of a counted order keeps its last clean facts): held for review, or left
  -- out by the sales projection. One row per order in pos_sales_gap, so a bill is in one of the two only. A left-out bill
  -- carries its total unless no bill can be that large (app.pos_sales_bounds: 100000000)
  select g.business_date, case when g.reason like 'held: %' then 'held_order' else 'left_out_order' end, g.order_id,
         case when g.reason in ('refused', 'out_of_window') and o.total <= 100000000 then o.total end
  from public.pos_sales_gap g
  join public.pos_order o on o.tenant_id = g.tenant_id and o.id = g.order_id and o.status = 'closed'
  where g.tenant_id = p_tenant and g.location_id = any (p_locs) and g.business_date between p_start and p_end
    and (g.reason like 'held: %'
         or (g.reason in ('refused', 'out_of_window', 'out_of_bounds')
             -- emptied into another bill: its lines are sold there
             and not (o.merged_into_order_id is not null and not app.pos_order_live(o.tenant_id, o.id))))
    and not exists (select 1 from public.sale_ticket t
                    where t.tenant_id = p_tenant and t.location_id = g.location_id and t.business_date = g.business_date
                      and t.external_id = g.order_id::text and t.status = 'paid' and not t.voids_only)
$$;

revoke all on function app.invoice_text_key(text) from public, anon, authenticated, service_role;
revoke all on function app.import_purchase(jsonb, text), app.confirm_purchase(uuid, jsonb, text), app.purchase_cancel_preview(uuid)
  from public, anon, service_role;
grant execute on function app.import_purchase(jsonb, text), app.confirm_purchase(uuid, jsonb, text), app.purchase_cancel_preview(uuid)
  to authenticated;
