-- TM-184: the simple Inventario. Goods in, waste and a count are one step each, and a preparation has no stock.
--
-- 1. Only bought ingredients have stock. app.explode_to_bought is the one walk from a dish, a preparation or an option's effect to
--    the bought ingredients inside, at any depth, as app.recipe_cost prices them: qty_base x 100 / yield of a bought line, each
--    sub-recipe through its recipe of record that day over its yield_qty. A sale (app.deplete_sale_line) and the waste of a dish or a
--    preparation both take that. A yield of 0, a sub-recipe with no yield or none in effect raises: the job parks the line, waste is
--    422. Voids mirror the movements stored, so a line depleted before this migration gives back the preparation it took. Old rows
--    of preparations stay in the ledger. app.create_production_batch only refuses now (23001 = 409).
-- 2. app.create_receipt (`POST /v1/inventory/receipts`, purchasing.write): a confirmed purchase of one line, its 'purchase' movement
--    and today's price = paid / (1.16 with IVA) / qty in the base unit, rounded once. paid 0 is a gift: no price. The price's source
--    is 'manual': a person typed it and no document backs it, so a dish's cost stays 'estimated' (confirmed asks for a CFDI, or a
--    note marked confirmed).
--    app.reverse_purchase (`POST /v1/purchases/{id}/reverse`): a second document, 'purchase_reversal' movements, and the receipt's
--    price row is deleted, so the price of record is the one there would be without it, whatever came before or after.
-- 3. app.create_waste / app.undo_waste (inventory.waste) and app.create_quick_count / app.undo_stock_count (inventory.write).
--    An undo writes the opposite movements on the business day of the ones it undoes, so the income statement's waste and shortage
--    of that day go back, and deletes the entry or the count.
-- 4. `unit_cost` on an ingredient's create and update writes today's price (source manual), not for a prepared one.
--
-- All of them: an account session (never a PIN) whose role holds the permission in the claims and in the membership (42501), the
-- location in the member's scope (P0002 = 404), app.inventory_lock, one audit row. app.finance_actor is that check for any
-- permission. A client `id` already stored answers the stored document. HINT is the Spanish sentence for the person. A movement's
-- business day is the location's (its cutoff counts: what is counted after closing belongs to the night that ended).

alter table public.ingredient add column buys_with_iva boolean not null default false;
comment on column public.ingredient.buys_with_iva is 'The last receipt''s total included 16 % IVA: the form starts ticked';

-- Who typed the price in the back office (a receipt, an ingredient's cost); null for an import or a proposal.
alter table public.ingredient_price add column entered_by uuid;

-- A receipt does not say who sold it.
alter table public.purchase_doc
  drop constraint purchase_doc_supplier_unless_draft,
  add constraint purchase_doc_supplier_unless_draft check (status = 'draft' or supplier_id is not null or kind = 'manual');

-- A purchase unit's name has up to 120 characters ('costal de harina de 25 kg').
alter table public.waste_entry
  drop constraint waste_entry_unit_check,
  add constraint waste_entry_unit_check check (char_length(unit) <= 120);

-- Prices ----------------------------------------------------------------------------------------------------

-- As 20261022090000_costing_engine.sql, but among prices that start the same day the last one a person typed in the back office
-- comes first: "what I just paid" becomes today's price even when an invoice of today was imported.
create or replace function app.price_of_record(ingredient uuid, on_date date)
returns table (unit_price_net numeric, source app.ingredient_price_source, effective_from date, confidence text)
language sql stable set search_path = ''
as $$
  select p.unit_price_net, p.source, p.effective_from, p.confidence
  from public.ingredient_price p
  where p.ingredient_id = ingredient
    and p.effective_from <= on_date and (p.effective_to is null or p.effective_to >= on_date)
  order by p.source = 'benchmark',
           p.effective_from desc,
           p.entered_by is null,
           array_position(array['cfdi', 'nota', 'sr_import', 'manual', 'benchmark']::app.ingredient_price_source[], p.source),
           p.created_at desc
  limit 1
$$;

-- The day a typed price starts: the earliest business day among the locations, so every one of them sees it at once.
create function app.price_today(p_tenant uuid) returns date
language sql stable set search_path = ''
as $$
  select coalesce(min(app.menu_business_day(l.tenant_id, l.id)), app.tenant_today(p_tenant))
  from public.location l where l.tenant_id = p_tenant
$$;

-- The cost snapshots of the dishes that use the ingredient, from p_from to today (at most 400 days, the engine's limit).
create function app.recost_ingredient(p_tenant uuid, p_ingredient uuid, p_from date) returns void
language plpgsql set search_path = ''
as $$
declare
  last_day constant date := (app.tenant_days(p_tenant)).last_day;
begin
  if p_from <= last_day then
    perform app.lock_dish_costs(p_tenant);
    perform app.compute_dish_costs_for(p_tenant, app.dish_cost_items_using(p_tenant, p_ingredient),
                                       greatest(p_from, last_day - 399), last_day);
  end if;
end
$$;

-- A typed price from today on. created_at is the clock, not the transaction's start: the last one written wins.
create function app.set_ingredient_price(p_tenant uuid, p_ingredient uuid, p_price numeric, p_ref text default null) returns void
language plpgsql set search_path = ''
as $$
declare
  day constant date := app.price_today(p_tenant);
begin
  insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source, source_ref, entered_by, created_at)
  values (p_tenant, p_ingredient, p_price, day, 'manual', p_ref, (app.api_caller()).user_id, clock_timestamp());
  perform app.recost_ingredient(p_tenant, p_ingredient, day);
end
$$;

-- `unit_cost` of the document as stored (6 decimals), null when absent or null; 22023 when it is not above 0.
create function app.typed_unit_cost(p_values jsonb) returns numeric
language plpgsql immutable set search_path = ''
as $$
declare
  n constant numeric := round(app.inv_num(p_values, 'unit_cost', 0, null, true), 6);
begin
  if n = 0 then
    raise exception 'unit_cost is too small' using errcode = '22023', detail = 'unit_cost';
  end if;
  return n;
end
$$;

-- As 20261213090000_ingredient_writes.sql, with `unit_cost`.
create or replace function app.create_ingredient(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  base text := kept ->> 'base_unit';
  supplier uuid;
  doc jsonb;
  cost numeric;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  if base is null or base not in ('g', 'ml', 'pza') then
    raise exception 'base_unit is g, ml or pza' using errcode = '22023', detail = 'base_unit';
  end if;
  supplier := case when jsonb_typeof(kept -> 'default_supplier_id') = 'string'
                   then (kept ->> 'default_supplier_id')::uuid end;
  perform app.inv_check_supplier(w.tenant_id, supplier);
  cost := app.typed_unit_cost(kept);
  doc := jsonb_build_object(
    'purchase_units', app.ingredient_units(coalesce(kept -> 'purchase_units', '[]'), base),
    'levels', app.ingredient_levels(w.tenant_id, w.all_locations, w.location_ids, coalesce(kept -> 'levels', '[]')));
  insert into public.ingredient (tenant_id, name, base_unit, category, default_yield_pct, default_supplier_id)
  values (w.tenant_id, app.floor_name(kept, 'name', 120), base::app.base_unit, app.inv_text(kept, 'category', 120),
          coalesce(app.inv_num(kept, 'yield_pct', 0, 100, true), 100), supplier)
  returning ingredient.id into id;
  perform app.ingredient_write_children(w.tenant_id, id, base, w.all_locations, w.location_ids, doc, true, true);
  if cost is not null then
    perform app.set_ingredient_price(w.tenant_id, id, cost);
  end if;
  perform app.api_audit('ingredient.created', 'ingredient', id, null,
                        app.ingredient_doc(w.tenant_id, id, w.all_locations, w.location_ids)
                        || case when cost is null then '{}' else jsonb_build_object('unit_cost', trim_scale(cost)::text) end,
                        p_request_id);
end
$$;

-- As 20261213090000_ingredient_writes.sql, with `unit_cost` (the same at every location, like the name).
create or replace function app.update_ingredient(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  i public.ingredient;
  keys constant text[] := array['name', 'category', 'purchase_units', 'yield_pct', 'default_supplier_id', 'levels',
                                'is_active', 'unit_cost'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
  supplier uuid;
  n numeric;
  cost numeric;
  old_cost record;
begin
  w := app.inventory_writer();
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.inventory_lock(w.tenant_id);
  select * into i from public.ingredient x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'ingredient % not found', p_id using errcode = 'P0002';
  end if;
  version := i.version;
  if p_version is not null and p_version <> i.version then
    outcome := 'stale';
    return;
  end if;
  cur := app.ingredient_doc(w.tenant_id, p_id, w.all_locations, w.location_ids);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'category' then
    nw := nw || jsonb_build_object('category', app.inv_text(p_changes, 'category', 120));
  end if;
  if p_changes ? 'yield_pct' then
    n := app.inv_num(p_changes, 'yield_pct', 0, 100, true);
    if n is null then
      raise exception 'yield_pct is needed' using errcode = '22023', detail = 'yield_pct';
    end if;
    nw := nw || jsonb_build_object('yield_pct', n);
  end if;
  if p_changes ? 'default_supplier_id' then
    supplier := case when jsonb_typeof(p_changes -> 'default_supplier_id') = 'string'
                     then (p_changes ->> 'default_supplier_id')::uuid end;
    perform app.inv_check_supplier(w.tenant_id, supplier);
    nw := nw || jsonb_build_object('default_supplier_id', supplier);
  end if;
  if p_changes ? 'purchase_units' then
    nw := nw || jsonb_build_object('purchase_units',
                                   app.ingredient_units(p_changes -> 'purchase_units', i.base_unit::text));
  end if;
  if p_changes ? 'levels' then
    nw := nw || jsonb_build_object('levels', app.ingredient_levels(w.tenant_id, w.all_locations, w.location_ids,
                                                                    p_changes -> 'levels'));
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  d := app.floor_diff(cur, nw);
  cost := app.typed_unit_cost(p_changes);
  if cost is not null then
    if i.is_prepared then
      raise exception 'the cost of a prepared ingredient is its recipe''s' using errcode = '22023', detail = 'unit_cost',
        hint = 'El costo de una preparación sale de su receta.';
    end if;
    select * into old_cost from app.price_of_record(p_id, app.price_today(w.tenant_id));
    if old_cost.unit_price_net = cost and old_cost.source <> 'benchmark' then
      cost := null;  -- the form sends the cost it was shown
    end if;
  end if;
  if d.now_is = '{}' and cost is null then
    outcome := 'same';
    return;
  end if;
  if d.now_is ?| array['name', 'category', 'yield_pct', 'default_supplier_id', 'is_active', 'purchase_units'] or cost is not null then
    perform app.ingredient_check_all(w.tenant_id, w.all_locations, w.location_ids);
  end if;
  if i.is_active and not (nw ->> 'is_active')::boolean then
    perform app.ingredient_check_unused(w.tenant_id, p_id);
  end if;
  if d.now_is <> '{}' then
    update public.ingredient x
    set name = nw ->> 'name', category = nw ->> 'category', default_yield_pct = (nw ->> 'yield_pct')::numeric,
        default_supplier_id = (nw ->> 'default_supplier_id')::uuid, is_active = (nw ->> 'is_active')::boolean
    where x.tenant_id = w.tenant_id and x.id = p_id
    returning x.version into version;
    perform app.ingredient_write_children(w.tenant_id, p_id, i.base_unit::text, w.all_locations, w.location_ids, nw,
                                          d.now_is ? 'purchase_units', d.now_is ? 'levels');
  end if;
  if cost is not null then
    perform app.set_ingredient_price(w.tenant_id, p_id, cost);
    d.was := d.was || jsonb_build_object('unit_cost', trim_scale(old_cost.unit_price_net)::text);
    d.now_is := d.now_is || jsonb_build_object('unit_cost', trim_scale(cost)::text);
  end if;
  perform app.api_audit('ingredient.updated', 'ingredient', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- From a dish or a preparation to what was bought ----------------------------------------------------------------

-- The bought ingredients in p_qty (signed) of a recipe (portions of a dish, base units of a sub-recipe) or, with a null p_recipe,
-- of an ingredient (a bought one is itself, as stated). Unrounded, and an ingredient may come more than once: the caller sums.
create function app.explode_to_bought(p_tenant uuid, p_recipe uuid, p_ingredient uuid, p_qty numeric, p_day date, p_depth int default 0)
returns table (ingredient_id uuid, qty numeric)
language plpgsql stable set search_path = ''
as $$
declare
  r public.recipe;
  l record;
  rid uuid := p_recipe;
begin
  if p_depth > 8 then
    raise exception 'recipe % nests more than 8 levels', p_recipe using errcode = '54001';
  end if;
  if rid is null then
    if not exists (select 1 from public.ingredient i where i.tenant_id = p_tenant and i.id = p_ingredient and i.is_prepared) then
      return query select p_ingredient, p_qty;
      return;
    end if;
    rid := app.recipe_of_record(null, p_ingredient, p_day);
  end if;
  select * into r from public.recipe x where x.tenant_id = p_tenant and x.id = rid;
  if not found then
    raise exception 'the preparation % has no recipe in effect', p_ingredient using errcode = '22023',
      hint = 'Una preparación no tiene receta vigente: captúrala primero.';
  end if;
  if coalesce(r.yield_qty, case when r.produces_ingredient_id is null then 1 end, 0) <= 0 then
    raise exception 'recipe % has no yield', rid using errcode = '22023',
      hint = 'Una receta no dice cuánto rinde: corrígela primero.';
  end if;
  for l in
    select rl.ingredient_id as bought, p_qty * rl.qty_base / coalesce(r.yield_qty, 1) as q,
           coalesce(rl.yield_override_pct, i.default_yield_pct) as yield_pct,
           -- a line saved before its ingredient got a sub-recipe names the ingredient, not the recipe
           coalesce(sr.produces_ingredient_id, case when i.is_prepared then i.id end) as made
    from public.recipe_line rl
    left join public.ingredient i on i.tenant_id = rl.tenant_id and i.id = rl.ingredient_id
    left join public.recipe sr on sr.tenant_id = rl.tenant_id and sr.id = rl.sub_recipe_id
    where rl.tenant_id = p_tenant and rl.recipe_id = rid
  loop
    if l.made is not null then
      rid := app.recipe_of_record(null, l.made, p_day);
      if rid is null then
        raise exception 'the preparation % has no recipe in effect', l.made using errcode = '22023',
          hint = 'Una preparación no tiene receta vigente: captúrala primero.';
      end if;
      return query select x.ingredient_id, x.qty from app.explode_to_bought(p_tenant, rid, l.made, l.q, p_day, p_depth + 1) x;
    elsif coalesce(l.yield_pct, 0) <= 0 then
      raise exception 'recipe % has a bought ingredient with no yield', r.id using errcode = '22023',
        hint = 'Un ingrediente de la receta tiene 0 % de aprovechamiento: corrígelo primero.';
    else
      ingredient_id := l.bought;
      qty := l.q * 100 / l.yield_pct;
      return next;
    end if;
  end loop;
end
$$;

-- As 20261213180000_sale_depletion.sql, through app.explode_to_bought (an option's prepared ingredient too).
create or replace function app.deplete_sale_line(p_line uuid, p_recipe uuid, p_day date) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  n int;
begin
  select * into l from public.pos_order_line x where x.id = p_line;
  with need as (
    select x.ingredient_id, x.qty as q from app.explode_to_bought(l.tenant_id, p_recipe, null, l.qty, p_day) x
    union all
    select x.ingredient_id, x.qty
    from jsonb_array_elements(l.modifiers) m
    join public.modifier_option_effect e
      on e.tenant_id = l.tenant_id and e.option_id = (m.value ->> 'option_id')::uuid
    cross join lateral app.explode_to_bought(l.tenant_id, null, e.ingredient_id,
                                             e.qty_delta * coalesce((m.value ->> 'qty')::numeric, 1) * l.qty, p_day) x
  ), summed as (
    select s.ingredient_id, round(sum(s.q), 6) as q from need s group by s.ingredient_id having round(sum(s.q), 6) > 0
  ), ins as (
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id)
    select l.tenant_id, l.location_id, s.ingredient_id, 'sale', - s.q, c.cost,
           case when c.cost is not null then round(- s.q * c.cost * 100)::bigint end,
           l.sent_at, p_day, 'order_line', l.order_id, l.id
    from summed s
    join public.ingredient i on i.tenant_id = l.tenant_id and i.id = s.ingredient_id
    cross join lateral (select app.ingredient_cost(i.id, i.is_prepared, p_day) as cost) c
    on conflict (tenant_id, source_type, source_line_id, kind, ingredient_id) do nothing
    returning 1)
  select count(*) into n from ins;
  return n;
end
$$;

create or replace function app.create_production_batch(p_doc jsonb, p_request_id text default null, out batch_id uuid)
language plpgsql security definer set search_path = ''
as $$
begin
  perform app.inventory_writer();
  raise exception 'a preparation has no stock of its own' using errcode = '23001',
    hint = 'Las preparaciones no llevan existencias: al vender se descuentan sus ingredientes.';
end
$$;

-- Goods in ------------------------------------------------------------------------------------------------------

-- `p_doc` is the contract's ReceiptCreate.
create function app.create_receipt(p_doc jsonb, p_request_id text default null, out purchase_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  with_iva constant boolean := coalesce((p_doc ->> 'includes_iva')::boolean, false);
  paid constant bigint := (p_doc ->> 'paid')::bigint;
  -- the total without IVA, in centavos, as a fraction: rounded once wherever it is used
  divisor constant numeric := case when with_iva then 1.16 else 1 end;
  ing public.ingredient;
  known public.purchase_doc;
  day date;
  qty numeric;
  base numeric;
  net bigint;
  price numeric;
  line uuid;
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
  select * into ing from public.ingredient i where i.tenant_id = w.tenant_id and i.id = (p_doc ->> 'ingredient_id')::uuid;
  if not found then
    raise exception 'ingredient % not found', p_doc ->> 'ingredient_id' using errcode = 'P0002';
  end if;
  if ing.is_prepared then
    raise exception 'a prepared ingredient is not bought' using errcode = '22023', detail = 'ingredient_id',
      hint = 'Una preparación no se compra: registra la entrada de sus ingredientes.';
  end if;
  if not ing.is_active then
    raise exception 'the ingredient is archived' using errcode = '22023', detail = 'ingredient_id',
      hint = 'Este ingrediente está archivado: actívalo primero.';
  end if;
  qty := app.inv_num(p_doc, 'qty', 0, 1000000000000, true);
  base := round(qty * app.unit_factor(ing.id, p_doc ->> 'unit'), 6);
  if qty is null or round(qty, 6) = 0 or base = 0 then
    raise exception 'qty is needed, above 0' using errcode = '22023', detail = 'qty';
  end if;
  if paid is null or paid < 0 then
    raise exception 'paid is needed, 0 or more' using errcode = '22023', detail = 'paid';
  end if;
  net := round(paid / divisor);
  price := round(paid / (divisor * 100 * base), 6);
  day := app.menu_business_day(w.tenant_id, loc);

  insert into public.purchase_doc (id, tenant_id, location_id, kind, status, document_date, received_at, subtotal, tax, total,
                                   created_by, confirmed_by, confirmed_at)
  values (coalesce((p_doc ->> 'id')::uuid, app.uuid_v7()), w.tenant_id, loc, 'manual', 'confirmed', day, now(), net, paid - net, paid,
          who, who, now())
  returning id into purchase_id;
  insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit, unit_price_net, ingredient_id, qty_base,
                                    line_total, match)
  values (w.tenant_id, purchase_id, ing.name, qty, p_doc ->> 'unit', round(paid / (divisor * 100 * qty), 6), ing.id, base, net, 'matched')
  returning id into line;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by)
  values (w.tenant_id, loc, ing.id, 'purchase', base, price, net, now(), day, 'purchase', purchase_id, line, who);
  if price > 0 then
    perform app.set_ingredient_price(w.tenant_id, ing.id, price, 'purchase:' || purchase_id);
  end if;
  update public.ingredient i set buys_with_iva = with_iva
  where i.tenant_id = w.tenant_id and i.id = ing.id and i.buys_with_iva <> with_iva;
  perform app.api_audit('receipt.recorded', 'purchase', purchase_id, null,
                        jsonb_build_object('location_id', loc, 'ingredient_id', ing.id, 'qty_base', trim_scale(base)::text,
                                           'paid', paid, 'includes_iva', with_iva, 'unit_cost', trim_scale(price)::text), p_request_id);
end
$$;

-- `reversal_id` is the new document. Both end 'reversed', so no reader of confirmed purchases counts either.
create function app.reverse_purchase(p_id uuid, p_request_id text default null, out reversal_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  d public.purchase_doc;
  p record;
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
  insert into public.purchase_doc (tenant_id, location_id, supplier_id, kind, status, document_date, received_at, subtotal, tax, total,
                                   currency, created_by, confirmed_by, confirmed_at, reverses_purchase_id)
  values (d.tenant_id, d.location_id, d.supplier_id, d.kind, 'reversed', app.menu_business_day(d.tenant_id, d.location_id), now(),
          d.subtotal, d.tax, d.total, d.currency, who, who, now(), d.id)
  returning id into reversal_id;
  insert into public.purchase_line (tenant_id, purchase_doc_id, description, qty, unit, unit_price_net, ingredient_id, qty_base,
                                    line_total, match)
  select l.tenant_id, reversal_id, l.description, l.qty, l.unit, l.unit_price_net, l.ingredient_id, l.qty_base, l.line_total, l.match
  from public.purchase_line l where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id;
  -- source_line_id is the undone movement's id, as in the undo of a waste
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by)
  select m.tenant_id, m.location_id, m.ingredient_id, 'purchase_reversal', - m.qty_delta, m.unit_cost, - m.value, now(),
         app.menu_business_day(d.tenant_id, d.location_id), 'purchase', reversal_id, m.id, who
  from public.stock_movement m
  where m.tenant_id = d.tenant_id and m.source_type = 'purchase' and m.source_id = d.id and m.kind = 'purchase';
  update public.purchase_doc x set status = 'reversed' where x.tenant_id = d.tenant_id and x.id = d.id;
  -- the box goes back to what the last standing receipt said
  update public.ingredient i set buys_with_iva = coalesce((
    select x.tax > 0 from public.purchase_doc x
    join public.purchase_line y on y.tenant_id = x.tenant_id and y.purchase_doc_id = x.id
    where x.tenant_id = d.tenant_id and x.kind = 'manual' and x.status = 'confirmed' and y.ingredient_id = i.id
    order by x.created_at desc limit 1), false)
  where i.tenant_id = d.tenant_id
    and i.id in (select l.ingredient_id from public.purchase_line l where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id);
  for p in
    delete from public.ingredient_price x
    where x.tenant_id = d.tenant_id and x.source_ref = 'purchase:' || d.id and x.entered_by is not null
      and x.ingredient_id in (select l.ingredient_id from public.purchase_line l
                              where l.tenant_id = d.tenant_id and l.purchase_doc_id = d.id)
    returning x.ingredient_id, x.effective_from, x.unit_price_net
  loop
    perform app.recost_ingredient(d.tenant_id, p.ingredient_id, p.effective_from);
  end loop;
  perform app.api_audit('purchase.reversed', 'purchase', d.id, jsonb_build_object('status', d.status),
                        jsonb_build_object('status', 'reversed', 'reversal_id', reversal_id), p_request_id);
end
$$;

-- Waste ---------------------------------------------------------------------------------------------------------

-- `p_doc` is the contract's WasteCreate. `entry` is its WasteEntry without `value`: a cashier records waste and reads none, and the
-- API adds the value under the caller's own row-level security (waste_entry_cost, costing.read).
create function app.create_waste(p_doc jsonb, p_request_id text default null, out entry jsonb)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  subject constant uuid := (p_doc ->> 'subject_id')::uuid;
  is_dish constant boolean := p_doc ->> 'subject_kind' = 'menu_item';
  at_ constant timestamptz := coalesce((p_doc ->> 'occurred_at')::timestamptz, now());
  reason constant text := p_doc ->> 'reason_code';
  note constant text := app.inv_text(p_doc, 'note', 500);
  waste uuid;
  today date;
  day date;
  recipe uuid;
  qty numeric;
  base numeric;
  moved int;
  total bigint;
begin
  w := app.finance_actor('inventory.waste');
  perform app.inventory_lock(w.tenant_id);
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  select e.id into waste from public.waste_entry e where e.tenant_id = w.tenant_id and e.id = (p_doc ->> 'id')::uuid;
  if found then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids,
                                  (select e.location_id from public.waste_entry e where e.id = waste));
    entry := app.waste_doc(w.tenant_id, waste);
    return;
  end if;
  if at_ > now() + interval '5 minutes' then
    raise exception 'occurred_at is in the future' using errcode = '22023', detail = 'occurred_at';
  end if;
  if reason is null or (reason <> 'other' and not exists (
       select 1 from public.tenant t, jsonb_array_elements(app.settings_view(t.settings) -> 'waste_reasons') r
       where t.id = w.tenant_id and r ->> 'code' = reason)) then
    raise exception 'no such waste reason' using errcode = '22023', detail = 'reason_code';
  end if;
  if p_doc ->> 'photo_file_id' is not null and not exists (
       select 1 from public.raw_file f where f.tenant_id = w.tenant_id and f.id = (p_doc ->> 'photo_file_id')::uuid) then
    raise exception 'no such file' using errcode = '22023', detail = 'photo_file_id';
  end if;
  qty := round(app.inv_num(p_doc, 'qty', 0, 1000000000000, true), 6);
  if qty is null or qty = 0 then
    raise exception 'qty is needed, above 0' using errcode = '22023', detail = 'qty';
  end if;
  today := app.menu_business_day(w.tenant_id, loc);
  day := app.menu_business_day(w.tenant_id, loc, at_);
  if is_dish then
    if not exists (select 1 from public.menu_item m where m.tenant_id = w.tenant_id and m.id = subject
                     and (m.location_id is null or m.location_id = loc)) then
      raise exception 'menu item % not found', subject using errcode = 'P0002';
    end if;
    if p_doc ->> 'unit' is distinct from 'pza' then
      raise exception 'a dish is wasted in pza' using errcode = '22023', detail = 'unit';
    end if;
    base := qty;
    recipe := app.recipe_of_record(subject, null, day);
    if recipe is null then
      raise exception 'menu item % has no recipe', subject using errcode = '22023', detail = 'subject_id',
        hint = 'Este platillo no tiene receta: captúrala, o registra la merma de sus ingredientes.';
    end if;
  else
    if not exists (select 1 from public.ingredient i where i.tenant_id = w.tenant_id and i.id = subject) then
      raise exception 'ingredient % not found', subject using errcode = 'P0002';
    end if;
    base := round(qty * app.unit_factor(subject, p_doc ->> 'unit'), 6);
  end if;

  insert into public.waste_entry (id, tenant_id, location_id, ingredient_id, menu_item_id, qty, unit, reason_code, note,
                                  photo_file_id, occurred_at, business_date, created_by, source)
  values (coalesce((p_doc ->> 'id')::uuid, app.uuid_v7()), w.tenant_id, loc, case when not is_dish then subject end,
          case when is_dish then subject end, qty, p_doc ->> 'unit', reason, note, (p_doc ->> 'photo_file_id')::uuid, at_, day, who, 'erp')
  returning id into waste;
  -- the recipe is the one of the day it was thrown away, the cost is today's
  with ins as (
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id, created_by, note)
    select w.tenant_id, loc, s.ingredient_id, 'waste', - s.q, c.cost, round(- s.q * c.cost * 100)::bigint, at_, day, 'waste',
           waste, waste, who, note
    from (select x.ingredient_id, round(sum(x.qty), 6) as q
          from app.explode_to_bought(w.tenant_id, recipe, case when not is_dish then subject end, base, day) x
          group by x.ingredient_id having round(sum(x.qty), 6) > 0) s
    join public.ingredient i on i.tenant_id = w.tenant_id and i.id = s.ingredient_id
    cross join lateral (select app.ingredient_cost(i.id, i.is_prepared, today) as cost) c
    returning value)
  select count(*), sum(- ins.value) into moved, total from ins;
  if moved = 0 then
    raise exception 'nothing to take from stock' using errcode = '22023', detail = case when is_dish then 'subject_id' else 'qty' end,
      hint = 'Esta merma no descuenta nada: revisa la cantidad y la receta.';
  end if;
  if total is not null then
    insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value) values (w.tenant_id, loc, waste, total);
  end if;
  entry := app.waste_doc(w.tenant_id, waste);
  perform app.api_audit('waste.recorded', 'waste_entry', waste, null, entry, p_request_id);
end
$$;

-- The contract's WasteEntry without `value`. A voided line's entry says 'portion' for what the contract calls 'pza'.
create function app.waste_doc(p_tenant uuid, p_id uuid) returns jsonb
language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'id', e.id, 'location_id', e.location_id, 'subject_kind', case when e.menu_item_id is null then 'ingredient' else 'menu_item' end,
    'subject_id', coalesce(e.menu_item_id, e.ingredient_id), 'subject_name', coalesce(m.name, i.name),
    'qty', trim_scale(e.qty)::text, 'unit', case when e.menu_item_id is null then e.unit else 'pza' end,
    'reason_code', e.reason_code, 'note', e.note, 'photo_file_id', e.photo_file_id, 'occurred_at', e.occurred_at,
    'business_date', e.business_date, 'created_by', e.created_by, 'source', e.source)
  from public.waste_entry e
  left join public.menu_item m on m.tenant_id = e.tenant_id and m.id = e.menu_item_id
  left join public.ingredient i on i.tenant_id = e.tenant_id and i.id = e.ingredient_id
  where e.tenant_id = p_tenant and e.id = p_id
$$;

-- Gives back what the entry took and deletes it (the body of app.unwaste_sale_line, 20261219120000).
create function app.unwaste_entry(p_tenant uuid, p_entry uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- source_line_id is the undone movement's id: unique per movement, so a second undo of a later entry never meets the first's rows;
  -- no `on conflict`: a clash would leave waste in the ledger with no entry behind it, so it raises
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select m.tenant_id, m.location_id, m.ingredient_id, 'waste', - m.qty_delta, m.unit_cost, - m.value,
         m.occurred_at, m.business_date, 'waste', p_entry, m.id
  from public.stock_movement m
  where m.tenant_id = p_tenant and m.source_type = 'waste' and m.source_id = p_entry and m.kind = 'waste' and m.qty_delta < 0;
  delete from public.waste_entry_cost where tenant_id = p_tenant and waste_entry_id = p_entry;
  delete from public.waste_entry where tenant_id = p_tenant and id = p_entry;
end
$$;

create or replace function app.unwaste_sale_line(p_tenant uuid, p_line uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
begin
  select e.id into w from public.waste_entry e where e.tenant_id = p_tenant and e.order_line_id = p_line and e.source = 'void';
  if w is null then
    return null;
  end if;
  perform app.unwaste_entry(p_tenant, w);
  return 'unwasted';
end
$$;

create function app.undo_waste(p_id uuid, p_request_id text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  e public.waste_entry;
  before jsonb;
begin
  w := app.finance_actor('inventory.waste');
  perform app.inventory_lock(w.tenant_id);
  select * into e from public.waste_entry x where x.tenant_id = w.tenant_id and x.id = p_id;
  if not found then
    raise exception 'waste entry % not found', p_id using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, e.location_id);
  if e.source <> 'erp' then
    raise exception 'waste entry % was not recorded in the back office', p_id using errcode = '23001',
      hint = 'Esta merma viene de un platillo cancelado en el punto de venta: no se deshace aquí.';
  end if;
  before := app.waste_doc(w.tenant_id, p_id);
  perform app.unwaste_entry(w.tenant_id, p_id);
  perform app.api_audit('waste.undone', 'waste_entry', p_id, before, null, p_request_id);
end
$$;

-- Counts --------------------------------------------------------------------------------------------------------

-- `p_doc` is the contract's QuickCountCreate: a count that starts and closes here. What is typed becomes the stock.
create function app.create_quick_count(p_doc jsonb, p_request_id text default null, out count_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  who constant uuid := (app.api_caller()).user_id;
  loc constant uuid := (p_doc ->> 'location_id')::uuid;
  known public.stock_count;
  day date;
  l jsonb;
  n bigint;
  e jsonb;
  k bigint;
  ing public.ingredient;
  seen uuid[] := '{}';
  one numeric;
  counted numeric;
  expected numeric;
  cost numeric;
  line uuid;
  written jsonb := '[]';
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, loc);
  select * into known from public.stock_count c where c.tenant_id = w.tenant_id and c.id = (p_doc ->> 'id')::uuid;
  if found then
    perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, known.location_id);
    count_id := known.id;
    return;
  end if;
  if jsonb_typeof(p_doc -> 'lines') is distinct from 'array' or jsonb_array_length(p_doc -> 'lines') = 0 then
    raise exception 'a count needs lines' using errcode = '22023', detail = 'lines';
  end if;
  day := app.menu_business_day(w.tenant_id, loc);
  insert into public.stock_count (id, tenant_id, location_id, status, started_at, started_by, closed_at, closed_by)
  values (coalesce((p_doc ->> 'id')::uuid, app.uuid_v7()), w.tenant_id, loc, 'closed', now(), who, now(), who)
  returning id into count_id;

  for l, n in select x.value, x.ordinality from jsonb_array_elements(p_doc -> 'lines') with ordinality x loop
    select * into ing from public.ingredient i where i.tenant_id = w.tenant_id and i.id = (l ->> 'ingredient_id')::uuid;
    -- an archived ingredient may still hold stock, as in an adjustment
    if not found or ing.is_prepared then
      raise exception 'line %: no such bought ingredient', n using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1),
        hint = case when ing.is_prepared then 'Las preparaciones no llevan existencias: cuenta sus ingredientes.' else '' end;
    end if;
    if ing.id = any (seen) then
      raise exception 'line %: the ingredient is already in this count', n
        using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1);
    end if;
    seen := seen || ing.id;
    if jsonb_typeof(l -> 'entries') is distinct from 'array' or jsonb_array_length(l -> 'entries') = 0 then
      raise exception 'line %: what was counted is needed', n using errcode = '22023', detail = format('lines[%s].entries', n - 1);
    end if;
    counted := 0;
    for e, k in select x.value, x.ordinality from jsonb_array_elements(l -> 'entries') with ordinality x loop
      one := app.inv_num(e, 'qty', 0, 1000000000000);
      if one is null then
        raise exception 'line %: qty is needed', n using errcode = '22023', detail = format('lines[%s].entries[%s].qty', n - 1, k - 1);
      end if;
      counted := counted + one * app.unit_factor(ing.id, e ->> 'unit', format('lines[%s].entries[%s].unit', n - 1, k - 1));
    end loop;
    counted := round(counted, 6);
    expected := coalesce((select s.on_hand from public.stock_level s
                          where s.tenant_id = w.tenant_id and s.location_id = loc and s.ingredient_id = ing.id), 0);
    cost := app.ingredient_cost(ing.id, false, day);
    insert into public.stock_count_line (tenant_id, location_id, count_id, ingredient_id, storage_area_id, counted_qty, entries,
                                         counted_by, counted_at)
    values (w.tenant_id, loc, create_quick_count.count_id, ing.id,
            (select il.storage_area_id from public.ingredient_location il
             where il.tenant_id = w.tenant_id and il.location_id = loc and il.ingredient_id = ing.id),
            counted, l -> 'entries', who, now())
    returning id into line;
    insert into public.stock_count_expected (tenant_id, location_id, count_line_id, expected_qty, unit_cost)
    values (w.tenant_id, loc, line, expected, cost);
    if counted <> expected then
      insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                         business_date, source_type, source_id, source_line_id, created_by)
      values (w.tenant_id, loc, ing.id, 'count_adjustment', counted - expected, cost, round((counted - expected) * cost * 100)::bigint,
              now(), day, 'stock_count', create_quick_count.count_id, line, who);
    end if;
    insert into public.stock_level as s (tenant_id, location_id, ingredient_id, last_counted_at)
    values (w.tenant_id, loc, ing.id, now())
    on conflict (tenant_id, location_id, ingredient_id) do update set last_counted_at = excluded.last_counted_at;
    written := written || jsonb_build_object('ingredient_id', ing.id, 'counted', trim_scale(counted)::text,
                                             'expected', trim_scale(expected)::text);
  end loop;
  perform app.api_audit('stock_count.closed', 'stock_count', count_id, null,
                        jsonb_build_object('location_id', loc, 'lines', written), p_request_id);
end
$$;

create function app.undo_stock_count(p_id uuid, p_request_id text default null) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c public.stock_count;
  lines jsonb;
begin
  w := app.inventory_writer();
  perform app.inventory_lock(w.tenant_id);
  select * into c from public.stock_count x where x.tenant_id = w.tenant_id and x.id = p_id;
  if not found then
    raise exception 'count % not found', p_id using errcode = 'P0002';
  end if;
  perform app.floor_check_scope(w.tenant_id, w.all_locations, w.location_ids, c.location_id);
  if c.status <> 'closed' then
    raise exception 'count % is open', p_id using errcode = '23001', hint = 'Este conteo sigue abierto: todavía no movió existencias.';
  end if;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by)
  select m.tenant_id, m.location_id, m.ingredient_id, 'count_adjustment', - m.qty_delta, m.unit_cost, - m.value, m.occurred_at,
         m.business_date, 'stock_count', p_id, m.id, (app.api_caller()).user_id
  from public.stock_movement m
  where m.tenant_id = w.tenant_id and m.source_type = 'stock_count' and m.source_id = p_id and m.kind = 'count_adjustment';
  select jsonb_agg(jsonb_build_object('ingredient_id', cl.ingredient_id, 'counted', trim_scale(cl.counted_qty)::text)) into lines
  from public.stock_count_line cl where cl.tenant_id = w.tenant_id and cl.count_id = p_id;
  -- the last count of each ingredient is the one before this one
  update public.stock_level s
  set last_counted_at = (
    select max(o.closed_at) from public.stock_count o
    join public.stock_count_line ol on ol.tenant_id = o.tenant_id and ol.count_id = o.id and ol.counted_qty is not null
    where o.tenant_id = s.tenant_id and o.location_id = s.location_id and o.status = 'closed' and o.id <> p_id
      and ol.ingredient_id = s.ingredient_id)
  from public.stock_count_line cl
  where cl.tenant_id = w.tenant_id and cl.count_id = p_id
    and s.tenant_id = cl.tenant_id and s.location_id = cl.location_id and s.ingredient_id = cl.ingredient_id;
  delete from public.stock_count_expected x using public.stock_count_line cl
  where cl.tenant_id = w.tenant_id and cl.count_id = p_id and x.tenant_id = cl.tenant_id and x.count_line_id = cl.id;
  delete from public.stock_count_line where tenant_id = w.tenant_id and count_id = p_id;
  delete from public.stock_count where tenant_id = w.tenant_id and id = p_id;
  perform app.api_audit('stock_count.undone', 'stock_count', p_id,
                        jsonb_build_object('location_id', c.location_id, 'closed_at', c.closed_at, 'lines', lines), null, p_request_id);
end
$$;

revoke all on function app.price_today(uuid), app.recost_ingredient(uuid, uuid, date),
  app.set_ingredient_price(uuid, uuid, numeric, text), app.typed_unit_cost(jsonb),
  app.explode_to_bought(uuid, uuid, uuid, numeric, date, int), app.waste_doc(uuid, uuid), app.unwaste_entry(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function app.create_receipt(jsonb, text), app.reverse_purchase(uuid, text), app.create_waste(jsonb, text),
  app.undo_waste(uuid, text), app.create_quick_count(jsonb, text), app.undo_stock_count(uuid, text)
  from public, anon, service_role;
grant execute on function app.create_receipt(jsonb, text), app.reverse_purchase(uuid, text), app.create_waste(jsonb, text),
  app.undo_waste(uuid, text), app.create_quick_count(jsonb, text), app.undo_stock_count(uuid, text)
  to authenticated;

-- kg -> g and l -> ml hold for every tenant: only the demo's seed wrote those rows, so a new restaurant could not count in kilos.
-- The ingredient's or the tenant's own rows still win.
create or replace function app.unit_factor(p_ingredient uuid, p_unit text, p_field text default 'unit') returns numeric
language plpgsql stable security definer set search_path = ''
as $$
declare
  i public.ingredient;
  f numeric;
begin
  select * into i from public.ingredient x where x.id = p_ingredient;
  if not found then
    raise exception 'ingredient % not found', p_ingredient using errcode = 'P0002';
  end if;
  if p_unit = i.base_unit::text then
    return 1;
  end if;
  select u.factor into f from public.unit_conversion u
  where u.tenant_id = i.tenant_id and u.from_unit = p_unit and u.to_unit = i.base_unit::text
    and (u.ingredient_id = p_ingredient or u.ingredient_id is null)
  order by u.ingredient_id is null limit 1;
  if found then
    return f;
  end if;
  if (p_unit, i.base_unit::text) in (('kg', 'g'), ('l', 'ml')) then
    return 1000;
  end if;
  raise exception 'the unit % does not convert to %', p_unit, i.base_unit using errcode = '22023', detail = p_field;
end
$$;
