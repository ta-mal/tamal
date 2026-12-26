-- TM-1464: a price a person approved (pending_change) counts as one a person typed. Before, one approved after a receipt of the
-- same day lost to it. Among those prices the last one written wins, whatever its source; the rest as before
-- (20261224160000_simple_inventory.sql).
create or replace function app.price_of_record(ingredient uuid, on_date date)
returns table (unit_price_net numeric, source app.ingredient_price_source, effective_from date, confidence text)
language sql stable set search_path = ''
as $$
  select p.unit_price_net, p.source, p.effective_from, p.confidence
  from public.ingredient_price p
  cross join lateral (select p.entered_by is not null or p.pending_change_id is not null as by_person) w
  where p.ingredient_id = ingredient
    and p.effective_from <= on_date and (p.effective_to is null or p.effective_to >= on_date)
  order by p.source = 'benchmark',
           p.effective_from desc,
           not w.by_person,
           case when not w.by_person then
             array_position(array['cfdi', 'nota', 'sr_import', 'manual', 'benchmark']::app.ingredient_price_source[], p.source) end,
           p.created_at desc
  limit 1
$$;
