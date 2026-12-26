-- #1597 (proposed, recommended default "rehacer-libre"; contract v0.129.0): "Rehacer" on a sent dish, a
-- remake with no manager's PIN and no price change.
--
-- 1. A new value of app.order_event_kind, `line_remade`, last, where tamal_contracts.pos.OrderEventKind
--    has it. Its `data` is `{line_id, station_id}`, its `note` what changes, its `reason_code` an optional
--    quick reason. Nothing in this migration uses it (an enum value added in a transaction cannot be used
--    in the same one).
-- 2. `pos_order_event.waste_cost`: what the dish thrown away cost (`OrderEvent.waste_cost`), in centavos,
--    worked out by tamal_pos_core (`remakes.with_waste_costs`) from the dish's recipe cost and written with
--    the event. The table is append-only (no_row_mutation), so it is set once and never changes; what a
--    device sends is ignored by the merge before it reaches here. Null: no cost (every event stored before
--    this migration). Tagged `unit=centavos` (docs/tamal/02-data-model.md 3.4).
-- 3. `app.pos_order_document` answers the cost and `app.pos_push_write_order` stores it with a new event:
--    their latest definitions with one small change each, made on the text the database holds
--    (`pg_get_functiondef`) as 20261226030000_pos_order_event_unproven.sql did; each raises unless the text
--    it patches is found exactly once.
-- 4. `app.pos_push_dish_costs(device, items, days)`: each dish's recipe cost per portion at the device's
--    location on each day, as the costing routes read it (`app.dish_costs`: the day's snapshot, else the
--    engine's live cost; a dish with no recipe or an unpriced line has none and is left out). The push
--    runs as service_role, which may not call app.dish_costs (costing data, `costing.read`): this definer
--    answers only the dishes a push names, of the device's own location and tenant, and only their cost.

alter type app.order_event_kind add value if not exists 'line_remade';

alter table public.pos_order_event add column waste_cost bigint;
alter table public.pos_order_event
  add constraint pos_order_event_waste_cost_range
  check (waste_cost is null or waste_cost between 0 and 9007199254740991);
select app.tag('public.pos_order_event', 'unit=centavos', array['waste_cost']);

do $change$
declare
  doc text;
  src text;
  pat text;
begin
  -- the event's cost in the order's document
  src := pg_get_functiondef('app.pos_order_document(uuid, uuid)'::regprocedure);
  pat := '''data'', e.data, ''unproven'', e.unproven)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_order_document: the event part was not found once';
  end if;
  execute replace(src, pat, '''data'', e.data, ''unproven'', e.unproven, ''waste_cost'', e.waste_cost)');

  -- the event's cost as a push stores a new event
  src := pg_get_functiondef('app.pos_push_write_order(uuid, jsonb)'::regprocedure);
  pat := 'reason_code, note, data, unproven)';
  if (length(src) - length(replace(src, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_push_write_order: the event columns were not found once';
  end if;
  doc := replace(src, pat, 'reason_code, note, data, unproven, waste_cost)');
  pat := 'coalesce((j ->> ''unproven'')::boolean, false)';
  if (length(doc) - length(replace(doc, pat, ''))) / length(pat) <> 1 then
    raise exception 'pos_push_write_order: the event values were not found once';
  end if;
  execute replace(doc, pat,
    'coalesce((j ->> ''unproven'')::boolean, false), (j ->> ''waste_cost'')::bigint');
end
$change$;

-- The recipe cost of each (dish, day) pair a push's new remakes need, at the pushing device's own
-- location (`app.dish_costs` reads only that location's tenant's active dishes, so another
-- tenant's ids give nothing). Pairs, not every dish on every day, and at most 200 of them: the
-- backend asks for fewer (`mermia_api.pos.remake_costs.MAX_PAIRS`); a pair past that gets no cost.
create function app.pos_push_dish_costs(p_device_id uuid, p_menu_items uuid[], p_days date[])
returns table (item_id uuid, on_day date, cost bigint)
language plpgsql stable security definer set search_path = ''
as $$
declare
  loc uuid;
begin
  select d.location_id into loc from app.pos_push_device(p_device_id) d;
  if loc is null then
    return;
  end if;
  return query
    select c.menu_item_id, w.day, c.cost
    from (
      select distinct u.id, u.day
      from unnest(p_menu_items[1:200], p_days[1:200]) u(id, day)
      where u.id is not null and u.day is not null
    ) w
    cross join lateral app.dish_costs(loc, w.day, w.id) c
    where c.cost is not null;
end
$$;
revoke all on function app.pos_push_dish_costs(uuid, uuid[], date[]) from public, anon, authenticated;
grant execute on function app.pos_push_dish_costs(uuid, uuid[], date[]) to service_role;
