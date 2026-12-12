-- TM-181: the back office writes the stock ledger by hand on the real API (`POST /v1/inventory/adjustments`).
--
-- app.create_stock_adjustment(doc, request_id) is a definer for an account session with `inventory.write` (app.inventory_writer: else
-- 42501 = 403). It takes the tenant's inventory lock and writes one `stock_movement` per non-zero line (source_type
-- 'adjustment', one new source_id for the request, one new source_line_id per line; replays are the API's Idempotency-Key, not
-- the table's). Quantities go to the base unit with app.unit_factor (22023 with the field in DETAIL).
--   opening_balance: qty = what there is (>= 0, 0 writes nothing for that line); only for an ingredient with NO movement at the
--     location, else 23001 (409 "use an adjustment").
--   manual_adjustment: the signed change, never 0 (22023).
-- unit_cost is the ingredient's cost today (app.ingredient_cost); value = qty_delta x unit_cost in centavos. Stock may go below
-- zero: nothing is refused for it. A location outside the writer's scope is P0002 = 404. One audit row (`stock.adjusted`) when
-- something was written.
--
-- app.ingredient_cost(ingredient, prepared, day) is the ingredient's cost per base unit in pesos: app.price_of_record for a bought
-- one, its sub-recipe's cost per unit (centavos to pesos) for a prepared one; null when there is none. It runs as the caller, so
-- row-level security empties it for a role without `costing.read`: the reads call it too.

create function app.ingredient_cost(p_ingredient uuid, p_prepared boolean, p_day date) returns numeric
language sql stable set search_path = ''
as $$
  select case when p_prepared then (
      select round(rc.cost / 100, 6)
      from (select app.recipe_of_record(null, p_ingredient, p_day) as rid) r,
        lateral app.recipe_cost(r.rid, p_day) rc
      where r.rid is not null and rc.complete)
    else (select p.unit_price_net from app.price_of_record(p_ingredient, p_day) p)
  end
$$;

create function app.create_stock_adjustment(p_doc jsonb, p_request_id text default null, out adjustment_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c record;
  loc uuid;
  kind text;
  today date;
  note text;
  l jsonb;
  n bigint;
  ing public.ingredient;
  qty numeric;
  cost numeric;
  written jsonb := '[]';
  seen uuid[] := '{}';
begin
  w := app.inventory_writer();
  c := app.api_caller();
  perform app.inventory_lock(w.tenant_id);
  if jsonb_typeof(p_doc) is distinct from 'object' then
    raise exception 'the adjustment is an object' using errcode = '22023';
  end if;
  begin
    loc := (p_doc ->> 'location_id')::uuid;
  exception when invalid_text_representation then
    raise exception 'location_id is not an id' using errcode = '22023', detail = 'location_id';
  end;
  if loc is null or not app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, loc) then
    raise exception 'location % not found', loc using errcode = 'P0002';
  end if;
  kind := p_doc ->> 'kind';
  if kind is null or kind not in ('opening_balance', 'manual_adjustment') then
    raise exception 'kind is opening_balance or manual_adjustment' using errcode = '22023', detail = 'kind';
  end if;
  if jsonb_typeof(p_doc -> 'lines') is distinct from 'array' or jsonb_array_length(p_doc -> 'lines') = 0 then
    raise exception 'an adjustment needs lines' using errcode = '22023', detail = 'lines';
  end if;
  note := app.inv_text(p_doc, 'note', 500);
  today := app.business_today(loc);
  adjustment_id := gen_random_uuid();

  for l, n in select e.value, e.ordinality from jsonb_array_elements(p_doc -> 'lines') with ordinality e loop
    select * into ing from public.ingredient i
    where i.id = (l ->> 'ingredient_id')::uuid and i.tenant_id = w.tenant_id;
    -- an archived ingredient may still hold stock: a manual adjustment can correct it, an opening balance cannot
    if not found or (kind = 'opening_balance' and not ing.is_active) then
      raise exception 'line %: no such active ingredient', n using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1);
    end if;
    if ing.id = any (seen) then
      raise exception 'line %: the ingredient is already in this adjustment', n using errcode = '22023', detail = format('lines[%s].ingredient_id', n - 1);
    end if;
    seen := seen || ing.id;
    qty := app.inv_num(l, 'qty', -1000000000000, 1000000000000);
    if qty is null then
      raise exception 'line %: qty is needed', n using errcode = '22023', detail = format('lines[%s].qty', n - 1);
    end if;
    qty := round(qty * app.unit_factor(ing.id, l ->> 'unit', format('lines[%s].unit', n - 1)), 6);
    if kind = 'opening_balance' then
      if qty < 0 then
        raise exception 'line %: an opening balance is not negative', n using errcode = '22023', detail = format('lines[%s].qty', n - 1);
      end if;
      if exists (select 1 from public.stock_movement m
                 where m.tenant_id = w.tenant_id and m.location_id = loc and m.ingredient_id = ing.id) then
        raise exception 'line %: % already has movements here', n, ing.name using errcode = '23001';
      end if;
      continue when qty = 0;
    elsif qty = 0 then
      raise exception 'line %: an adjustment is not 0', n using errcode = '22023', detail = format('lines[%s].qty', n - 1);
    end if;
    cost := app.ingredient_cost(ing.id, ing.is_prepared, today);
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value,
                                       occurred_at, business_date, source_type, source_id, source_line_id, created_by, note)
    values (w.tenant_id, loc, ing.id, kind::app.stock_movement_kind, qty, cost,
            case when cost is not null then round(qty * cost * 100)::bigint end,
            now(), today, 'adjustment', adjustment_id, gen_random_uuid(), c.user_id, note);
    written := written || jsonb_build_object('ingredient_id', ing.id, 'qty_delta', trim_scale(qty)::text);
  end loop;

  if jsonb_array_length(written) > 0 then
    perform app.api_audit('stock.adjusted', 'stock_adjustment', adjustment_id, null,
                          jsonb_build_object('location_id', loc, 'kind', kind, 'lines', written), p_request_id);
  end if;
end
$$;

revoke all on function app.ingredient_cost(uuid, boolean, date) from public, anon, service_role;
grant execute on function app.ingredient_cost(uuid, boolean, date) to authenticated;
revoke all on function app.create_stock_adjustment(jsonb, text) from public, anon, service_role;
grant execute on function app.create_stock_adjustment(jsonb, text) to authenticated;
