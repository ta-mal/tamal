-- TM-190: the margin of a dish after the card fee, in app.dish_costs.
--
-- margin_after_card_fee = price_net - cost - fee, fee = price (with IVA, the menu price) x the tenant's
-- `card_fee_pct` setting / 100 x app.card_fee_iva_factor(), rounded once to the centavo. As if every
-- sale were paid by card; one fee for the whole tenant. Null when the cost is null.
-- app.dish_costs gains a column, so it is dropped and created again (nothing depends on it).

create function app.card_fee_pct(p_tenant uuid) returns numeric
language sql stable set search_path = ''
as $$
  select coalesce((select (t.settings ->> 'card_fee_pct')::numeric from public.tenant t where t.id = p_tenant), 3.5)
$$;

create function app.card_fee_iva_factor() returns numeric
language sql immutable set search_path = ''
as $$ select 1.16::numeric $$;  -- the bank charges IVA (16 %) on its fee; change here if that changes

drop function app.dish_costs(uuid, date, uuid);

create function app.dish_costs(p_loc uuid, p_on date, p_item uuid default null)
returns table (menu_item_id uuid, name text, category_id uuid, price bigint, price_net bigint, cost bigint,
               food_cost_pct numeric, margin bigint, target numeric, over_target boolean,
               suggested_price bigint, confidence text, recipe_id uuid, margin_after_card_fee bigint)
language sql stable set search_path = ''
as $$
  with loc as (
    select l.tenant_id, app.food_cost_target(l.tenant_id) as target, app.card_fee_pct(l.tenant_id) as fee_pct from public.location l where l.id = p_loc
  ), r as (
    select m.id, m.name, m.category_id, pr.price_gross, pr.tax_rate,
           s.cost as snap_cost, s.price_net as snap_net, s.confidence::text as snap_confidence,
           app.recipe_of_record(m.id, null, p_on) as recipe_id
    from loc
    -- shortcut: a dish with no category is left out (the contract's DishCost.category_id is not null and
    -- the importer can make such dishes); lift it when the contract allows a null category.
    join public.menu_item m on m.tenant_id = loc.tenant_id and m.is_active and m.category_id is not null
                           and (p_item is null or m.id = p_item)
    cross join lateral app.menu_price_row(m.id, p_loc, p_on) pr
    left join public.dish_cost_snapshot s
      on s.tenant_id = m.tenant_id and s.menu_item_id = m.id and s.location_id = p_loc and s.date = p_on
  ), c as (
    select r.*, coalesce(r.snap_net, r.price_gross - round(r.price_gross * r.tax_rate / (1 + r.tax_rate))::bigint) as net,
           coalesce(r.snap_cost, lv.live_cost) as cost_c,
           coalesce(r.snap_confidence, case when lv.live_cost is null then 'missing'
                                            when lv.live_firm then 'confirmed' else 'estimated' end) as conf
    from r
    -- strict: with no snapshot cost and a recipe the engine's cost is read; otherwise no call
    left join lateral app.dish_cost_live(case when r.snap_cost is null then r.recipe_id end, p_on) lv on true
  ), p as (
    select c.*, -- numeric(7,4) in the contract: a near-free dish (cost over ~10x its net price) has no food cost %,
    -- as the engine's snapshot rule
    case when c.net > 0 and c.cost_c is not null and round(100.0 * c.cost_c / c.net, 4) < 1000
         then round(100.0 * c.cost_c / c.net, 4) end as pct
    from c
  )
  select p.id, p.name, p.category_id, p.price_gross, p.net, p.cost_c, p.pct,
         case when p.cost_c is not null then p.net - p.cost_c end,
         loc.target, coalesce(p.pct > loc.target, false),
         case when p.pct > loc.target then app.suggested_price(p.cost_c, loc.target, p.tax_rate) end,
         case when p.cost_c is null then 'missing' else p.conf end, p.recipe_id,
         case when p.cost_c is not null
              then p.net - p.cost_c - round(p.price_gross * loc.fee_pct / 100 * app.card_fee_iva_factor())::bigint end
  from p cross join loc
$$;


revoke all on function app.card_fee_pct(uuid), app.card_fee_iva_factor(), app.dish_costs(uuid, date, uuid)
  from public, anon, service_role;
grant execute on function app.card_fee_pct(uuid), app.card_fee_iva_factor(), app.dish_costs(uuid, date, uuid)
  to authenticated;
