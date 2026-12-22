-- TM-1312: a prepared partial void wastes only the units voided (follow-up of #1309).
--
-- Voiding some units of a sent line voids the whole line and adds a line of the units that stay (contract 5.3 rule 2), which the
-- job depletes as a sale of its own. So the voided line still gives back all it took ('sale_return', as before), and only the share
-- of the voided units is waste: waste_entry.qty, its movements and its cost. The line of the units that stay is found by the rule of
-- `tamal_pos_core.voided_qty`: same order, sent_at, round and dish, made at the void's instant by the one who voided. Units taken =
-- the voided qty less that line's, both whole; otherwise (no such line, a weight) the whole line. The undo (app.unwaste_sale_line)
-- reverses the entry's own movements, so it returns exactly this share. Entries already written are not touched.
create or replace function app.void_sale_line(p_line uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  day date;
  waste uuid;
  total bigint;
  kept numeric;
  taken numeric;
  returned int;
begin
  select * into l from public.pos_order_line x where x.id = p_line;
  day := app.menu_business_day(l.tenant_id, l.location_id, l.void_at);
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select m.tenant_id, m.location_id, m.ingredient_id, 'sale_return', - m.qty_delta, m.unit_cost, - m.value,
         l.void_at, day, 'order_line', l.order_id, l.id
  from public.stock_movement m
  where m.tenant_id = l.tenant_id and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale'
  on conflict (tenant_id, source_type, source_line_id, kind, ingredient_id) do nothing;
  get diagnostics returned = row_count;
  if not l.void_was_prepared then
    return 'returned';
  end if;
  select r.qty into kept
  from public.pos_order_line r
  where r.tenant_id = l.tenant_id and r.order_id = l.order_id and r.id <> l.id and r.menu_item_id = l.menu_item_id
    and r.sent_at = l.sent_at and r.round_id is not distinct from l.round_id
    and r.created_by = l.void_by and r.created_at_device = l.void_at
  order by r.id
  limit 1;
  taken := case when kept = trunc(kept) and l.qty = trunc(l.qty) and kept <= l.qty then l.qty - kept else l.qty end;
  -- the line that stays is as big as the voided one: nothing was thrown away (no tablet writes this). With no entry the job looks
  -- at the line again each run; it writes nothing more and counts nothing ('unchanged': a null would null the job's counts)
  if taken = 0 then
    return case when returned > 0 then 'returned' else 'unchanged' end;
  end if;
  insert into public.waste_entry (tenant_id, location_id, menu_item_id, qty, unit, reason_code, note, occurred_at, business_date,
                                  source, order_line_id)
  values (l.tenant_id, l.location_id, l.menu_item_id, taken, 'portion', l.void_reason_code, l.void_note, l.void_at, day,
          'void', l.id)
  returning id into waste;
  with ins as (
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id)
    select m.tenant_id, m.location_id, m.ingredient_id, 'waste', round(m.qty_delta * taken / l.qty, 6), m.unit_cost,
           round(m.value * taken / l.qty)::bigint, l.void_at, day, 'waste', waste, waste
    from public.stock_movement m
    where m.tenant_id = l.tenant_id and m.source_type = 'order_line' and m.source_line_id = l.id and m.kind = 'sale'
    returning value)
  select sum(- ins.value) into total from ins;
  if total is not null then
    insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value) values (l.tenant_id, l.location_id, waste, total);
  end if;
  return 'wasted';
end
$$;

-- create or replace keeps the grants; stated again so this file says who may call it
revoke all on function app.void_sale_line(uuid) from public, anon, authenticated, service_role;
