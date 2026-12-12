-- TM-183: the back office records a production batch of a sub-recipe (`POST /v1/inventory/production`).
--
-- app.create_production_batch(doc, request_id) is a definer for an account session with `inventory.write` (app.inventory_writer: else
-- 42501 = 403). It takes the tenant's inventory lock and, in one transaction, writes a `production_batch`, one 'production_out'
-- `stock_movement` per ingredient of the recipe and one 'production_in' of the prepared ingredient (source_type 'production',
-- source_id the batch).
--   recipe_id must be a confirmed sub-recipe in effect today (app.tenant_today, as recipes are authored) (else 22023, detail recipe_id); its yield_qty must be > 0.
--   location outside the writer's scope or not there: P0002 = 404. produced > 0 (22023, detail produced.qty), in a unit that
--   converts to the prepared ingredient's base unit (app.unit_factor, detail produced.unit).
--   produced_at defaults to now(); the business day is the location's (app.menu_business_day).
--   n = max(1, round(produced_base / yield_qty)) whole batches; expected_qty = n x yield_qty. The recipe is consumed in FULL, n times
--   (the gap between produced and expected is the batch's loss: no waste_entry). A bought ingredient is taken gross, qty_base x 100 /
--   its yield (line override, else the ingredient's; a yield of 0 or null is 22023), as the sale depletion does; a sub-recipe line is
--   taken as the prepared ingredient it produces. One movement per ingredient, summed; source_line_id is a uuid derived from the batch
--   and the ingredient (the ledger's unique key). unit_cost of each is app.ingredient_cost that day.
--   The batch's unit cost = value consumed / produced_base, pesos per base unit, in production_batch_cost, only when every consumed
--   ingredient has a cost; the production_in movement carries it. Recipe costs do not change.
--   produced_at more than 5 minutes ahead is 22023 (detail produced_at); an archived prepared ingredient is 22023 (detail recipe_id).
-- One audit row (`production.recorded`). Stock may go below zero.

create function app.create_production_batch(p_doc jsonb, p_request_id text default null, out batch_id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c record;
  loc uuid;
  r public.recipe;
  prep public.ingredient;
  at_ timestamptz;
  day date;
  produced numeric;
  n numeric;
  expected numeric;
  total bigint;
  priced int;
  lines int;
  unit_cost_ numeric;
  note text;
begin
  w := app.inventory_writer();
  c := app.api_caller();
  perform app.inventory_lock(w.tenant_id);
  if jsonb_typeof(p_doc) is distinct from 'object' then
    raise exception 'the batch is an object' using errcode = '22023';
  end if;
  begin
    loc := (p_doc ->> 'location_id')::uuid;
  exception when invalid_text_representation then
    raise exception 'location_id is not an id' using errcode = '22023', detail = 'location_id';
  end;
  if loc is null or not app.menu_in_scope(w.tenant_id, w.all_locations, w.location_ids, loc) then
    raise exception 'location % not found', loc using errcode = 'P0002';
  end if;
  begin
    at_ := coalesce((p_doc ->> 'produced_at')::timestamptz, now());
  exception when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then
    raise exception 'produced_at is not a date and time' using errcode = '22023', detail = 'produced_at';
  end;
  if at_ > now() + interval '5 minutes' then
    raise exception 'produced_at is in the future' using errcode = '22023', detail = 'produced_at';
  end if;
  begin
    select * into r from public.recipe x where x.id = (p_doc ->> 'recipe_id')::uuid and x.tenant_id = w.tenant_id;
  exception when invalid_text_representation then
    raise exception 'recipe_id is not an id' using errcode = '22023', detail = 'recipe_id';
  end;
  day := app.menu_business_day(w.tenant_id, loc, at_);
  if r.id is null or r.produces_ingredient_id is null or r.status <> 'confirmed'
     or (r.effective_from is not null and r.effective_from > app.tenant_today(w.tenant_id))
     or (r.effective_to is not null and r.effective_to < app.tenant_today(w.tenant_id)) then
    raise exception 'recipe is not a confirmed sub-recipe in effect' using errcode = '22023', detail = 'recipe_id';
  end if;
  if coalesce(r.yield_qty, 0) <= 0 then
    raise exception 'the sub-recipe has no yield' using errcode = '22023', detail = 'recipe_id';
  end if;
  select * into prep from public.ingredient i where i.id = r.produces_ingredient_id and i.tenant_id = w.tenant_id;
  if not prep.is_active then
    raise exception 'the prepared ingredient is archived' using errcode = '22023', detail = 'recipe_id';
  end if;
  if jsonb_typeof(p_doc -> 'produced') is distinct from 'object' then
    raise exception 'produced is needed' using errcode = '22023', detail = 'produced';
  end if;
  produced := app.inv_num(p_doc -> 'produced', 'qty', 0, 1000000000000, true);
  if produced is null then
    raise exception 'produced.qty is needed' using errcode = '22023', detail = 'produced.qty';
  end if;
  produced := round(produced * app.unit_factor(prep.id, p_doc -> 'produced' ->> 'unit', 'produced.unit'), 6);
  if produced <= 0 then
    raise exception 'produced.qty is too small' using errcode = '22023', detail = 'produced.qty';
  end if;
  note := app.inv_text(p_doc, 'note', 500);
  if exists (select 1 from public.recipe_line rl
             join public.ingredient i on i.tenant_id = rl.tenant_id and i.id = rl.ingredient_id
             where rl.tenant_id = r.tenant_id and rl.recipe_id = r.id
               and coalesce(coalesce(rl.yield_override_pct, i.default_yield_pct), 0) <= 0) then
    raise exception 'recipe has a bought ingredient with no yield' using errcode = '22023', detail = 'recipe_id';
  end if;
  n := greatest(1, round(produced / r.yield_qty));
  expected := n * r.yield_qty;
  batch_id := app.uuid_v7();

  insert into public.production_batch (id, tenant_id, location_id, recipe_id, ingredient_id, produced_qty, expected_qty,
                                       produced_at, created_by, note)
  values (batch_id, w.tenant_id, loc, r.id, prep.id, produced, expected, at_, c.user_id, note);

  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by, note)
  select w.tenant_id, loc, s.ingredient_id, 'production_out', - s.q, k.cost,
         case when k.cost is not null then round(- s.q * k.cost * 100)::bigint end,
         at_, day, 'production', batch_id, md5(batch_id::text || s.ingredient_id::text)::uuid, c.user_id, note
  from (
    select need.ingredient_id, round(sum(need.q) * n, 6) as q
    from (
      select coalesce(rl.ingredient_id, sr.produces_ingredient_id) as ingredient_id,
             case when rl.ingredient_id is not null
               then rl.qty_base * 100 / coalesce(rl.yield_override_pct, bi.default_yield_pct)
               else rl.qty_base end as q
      from public.recipe_line rl
      left join public.ingredient bi on bi.tenant_id = rl.tenant_id and bi.id = rl.ingredient_id
      left join public.recipe sr on sr.tenant_id = rl.tenant_id and sr.id = rl.sub_recipe_id
      where rl.tenant_id = r.tenant_id and rl.recipe_id = r.id) need
    group by need.ingredient_id) s
  join public.ingredient i on i.tenant_id = w.tenant_id and i.id = s.ingredient_id
  cross join lateral (select app.ingredient_cost(i.id, i.is_prepared, day) as cost) k
  where s.q > 0;

  select count(*), count(m.value), sum(- m.value) into lines, priced, total
  from public.stock_movement m
  where m.tenant_id = w.tenant_id and m.source_type = 'production' and m.source_id = batch_id and m.kind = 'production_out';
  if lines = 0 then
    raise exception 'the sub-recipe has no lines' using errcode = '22023', detail = 'recipe_id';
  end if;
  if priced = lines then
    unit_cost_ := round(total / 100.0 / produced, 6);
    insert into public.production_batch_cost (tenant_id, location_id, production_batch_id, unit_cost)
    values (w.tenant_id, loc, batch_id, unit_cost_);
  end if;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id, created_by, note)
  values (w.tenant_id, loc, prep.id, 'production_in', produced, unit_cost_,
          case when unit_cost_ is not null then round(produced * unit_cost_ * 100)::bigint end,
          at_, day, 'production', batch_id, batch_id, c.user_id, note);

  perform app.api_audit('production.recorded', 'production_batch', batch_id, null,
                        jsonb_build_object('location_id', loc, 'recipe_id', r.id, 'produced_qty', trim_scale(produced)::text,
                                           'expected_qty', trim_scale(expected)::text), p_request_id);
end
$$;

revoke all on function app.create_production_batch(jsonb, text) from public, anon, service_role;
grant execute on function app.create_production_batch(jsonb, text) to authenticated;
