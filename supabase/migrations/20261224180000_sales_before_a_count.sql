-- TM-1463: what was counted wins over what happened before it and arrived after it.
--
-- The depletion job takes a line from stock some seconds after it was sent, or days after when a tablet was offline. A count made in
-- between had already seen the food gone, so its adjustment holds the sale as a shortage, and the job took it out a second time.
--
-- Now every movement of a sold line (sale, sale_return, a void's waste and its undo) or of waste is followed by the opposite
-- 'count_adjustment' when a closed count of that ingredient at that location is later than the moment the food left the shelf: the
-- line's sent_at (the void's movements too: food not prepared never left), or the waste's occurred_at. The stock stays as counted, the
-- sale keeps its cost, and the shortage shrinks by the same quantity on the count's business day and at the count's cost; it may turn
-- into a surplus. The movement is written under the tenant's inventory lock, as a count is, so a count found here did not expect it.
--   * With several counts it is the FIRST one after that moment: it is the one that missed the food; the later ones started from it.
--   * A count of the very instant of the line is not after it.
--   * source_line_id is the movement answered, so a retry (which writes no movement) writes nothing here either.
--   * The row belongs to the count (source_id), so app.undo_stock_count takes it back with the count's own.
-- Movements written before this migration are not corrected: a new count is.

create function app.keep_counted_stock() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  line uuid := new.source_line_id;
  left_at timestamptz;
begin
  if new.source_type = 'waste' then
    select w.order_line_id into line from public.waste_entry w where w.tenant_id = new.tenant_id and w.id = new.source_id;
  end if;
  select l.sent_at into left_at from public.pos_order_line l where l.tenant_id = new.tenant_id and l.id = line;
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
revoke all on function app.keep_counted_stock() from public, anon, authenticated, service_role;

create trigger keep_counted_stock after insert on public.stock_movement
  for each row when (new.source_type in ('order_line', 'waste')) execute function app.keep_counted_stock();
