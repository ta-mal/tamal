-- TM-1605: a dish made again ("Rehacer", a `line_remade` event, #1597) takes its ingredients from stock again, as waste.
--
-- The depletion job (20261213180000, 20261219120000) gets a third step. A remake the corte counts (`tamal_pos_core.remakes.remake_totals`:
-- it names, in canonical form, a sent line of its order that was not taken off) takes what the sale of that line takes (recipe,
-- preparations, yields, modifiers x qty), by the recipe and costs of the remake's own business day, as a waste_entry and its 'waste'
-- movements.
--   * Once per event: the entry's id IS the event's id. Its source is 'pos'; no `order_line_id`, which is the void's.
--   * A line taken off after its remake counts as its void only, as on the corte: the remake's waste is undone (app.unwaste_entry).
--   * app.keep_counted_stock already serves it: an entry with no order line left the shelf at its own `occurred_at`, the remake's.
--   * What cannot be worked out parks the line, as its sale does (one marker per line: the reasons are its recipe's).
--   * It looks at the remakes stored in the last 7 days, so the first run takes those of the week before this migration, as the job
--     did with sales when it was born. Older ones are not corrected: a new count is.
-- The sales facts and `cost_of_goods` do not see it: a remake is only in `waste_value`.

create index pos_order_event_remade_idx on public.pos_order_event (tenant_id, created_at) where kind = 'line_remade';

-- The bought ingredients one sold line takes: its recipe and its options, summed and rounded once; nothing at zero or less.
create function app.sale_line_takes(l public.pos_order_line, p_recipe uuid, p_day date)
returns table (ingredient_id uuid, qty numeric, unit_cost numeric)
language sql stable set search_path = ''
as $$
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
  )
  select s.ingredient_id, s.q, app.ingredient_cost(i.id, i.is_prepared, p_day)
  from summed s
  join public.ingredient i on i.tenant_id = l.tenant_id and i.id = s.ingredient_id
$$;

-- As 20261224160000_simple_inventory.sql, through app.sale_line_takes.
create or replace function app.deplete_sale_line(p_line uuid, p_recipe uuid, p_day date) returns int
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  n int;
begin
  select * into l from public.pos_order_line x where x.id = p_line;
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select l.tenant_id, l.location_id, s.ingredient_id, 'sale', - s.qty, s.unit_cost, round(- s.qty * s.unit_cost * 100)::bigint,
         l.sent_at, p_day, 'order_line', l.order_id, l.id
  from app.sale_line_takes(l, p_recipe, p_day) s
  on conflict (tenant_id, source_type, source_line_id, kind, ingredient_id) do nothing;
  get diagnostics n = row_count;
  return n;
end
$$;

create function app.waste_remake(p_event uuid, p_line uuid, p_recipe uuid, p_day date) returns void
language plpgsql security definer set search_path = ''
as $$
declare
  l public.pos_order_line;
  e public.pos_order_event;
  total bigint;
begin
  select * into e from public.pos_order_event x where x.id = p_event;
  select * into l from public.pos_order_line x where x.tenant_id = e.tenant_id and x.id = p_line;
  insert into public.waste_entry (id, tenant_id, location_id, menu_item_id, qty, unit, reason_code, note, occurred_at, business_date,
                                  source)
  values (e.id, l.tenant_id, l.location_id, l.menu_item_id, l.qty, 'portion', coalesce(e.reason_code, 'rehecho'), e.note, e.at, p_day,
          'pos');
  with ins as (
    insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                       business_date, source_type, source_id, source_line_id)
    select l.tenant_id, l.location_id, s.ingredient_id, 'waste', - s.qty, s.unit_cost, round(- s.qty * s.unit_cost * 100)::bigint,
           e.at, p_day, 'waste', e.id, e.id
    from app.sale_line_takes(l, p_recipe, p_day) s
    returning value)
  select sum(- ins.value) into total from ins;
  if total is not null then
    insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value) values (l.tenant_id, l.location_id, e.id, total);
  end if;
end
$$;

-- As 20261219120000_depletion_parks_failures_and_undoes_waste.sql, with the remakes (step 3 and `remade` in the answer).
create or replace function app.deplete_sales(p_batch int default 500, p_tenant uuid default null, p_since timestamptz default null) returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  cutoff constant timestamptz := coalesce(p_since, now() - interval '7 days');
  busy int := 0;
  t uuid;
  l record;
  sold int := 0;
  returned int := 0;
  wasted int := 0;
  unwasted int := 0;
  remade int := 0;
  parked int := 0;
  none int := 0;
  none_ids uuid[] := '{}';
  failed uuid[] := '{}';
  c int;
  tried int;
  what text;
  why text;
begin
  if not pg_try_advisory_xact_lock(hashtextextended('tamal:sales_depletion', 0)) then
    return null;
  end if;
  for t in
    select tn.id from public.tenant tn
    where (p_tenant is null or tn.id = p_tenant)
      and (exists (select 1 from public.pos_order_line x where x.tenant_id = tn.id and x.sent_at is not null and x.updated_at >= cutoff)
           or exists (select 1 from public.pos_order_event e where e.tenant_id = tn.id and e.kind = 'line_remade' and e.created_at >= cutoff))
    order by tn.id
  loop
    -- the same key as app.inventory_lock; a tenant whose lock is held (an adjustment) waits for the next run, the others go on
    if not pg_try_advisory_xact_lock(hashtextextended('inventory:' || t::text, 0)) then
      busy := busy + 1;
      continue;
    end if;
    tried := 0;
    -- 1. lines to take from stock (a parked line waits: it takes no place in the batch)
    for l in
      select p.id, d.day, r.rid
      from public.pos_order_line p
      cross join lateral (select app.menu_business_day(p.tenant_id, p.location_id, p.sent_at) as day) d
      cross join lateral (select app.recipe_of_record(p.menu_item_id, null, d.day) as rid) r
      where p.tenant_id = t and p.sent_at is not null and p.updated_at >= cutoff and p.superseded_by is null
        and exists (select 1 from public.recipe rr where rr.tenant_id = p.tenant_id and rr.menu_item_id = p.menu_item_id)
        and (p.void_at is null or p.void_was_prepared)
        and not exists (select 1 from public.stock_movement m
                        where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id and m.kind = 'sale')
        and not exists (select 1 from public.sale_depletion_failure f
                        where f.tenant_id = p.tenant_id and f.line_id = p.id
                          and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at)
      order by p.sent_at, p.id
    loop
      if l.rid is null or not exists (select 1 from public.recipe_line rl where rl.tenant_id = t and rl.recipe_id = l.rid) then
        none := none + 1;
        if cardinality(none_ids) < 20 then none_ids := none_ids || l.id; end if;
        continue;
      end if;
      continue when tried >= p_batch;
      tried := tried + 1;
      begin
        c := app.deplete_sale_line(l.id, l.rid, l.day);
        sold := sold + (c > 0)::int;
        delete from public.sale_depletion_failure f where f.tenant_id = t and f.line_id = l.id;
      exception when others then
        get stacked diagnostics why = message_text;
        failed := failed || l.id;
        insert into public.sale_depletion_failure as f (tenant_id, line_id, reason)
        values (t, l.id, left(why, 300))
        on conflict (tenant_id, line_id) do update
          set reason = excluded.reason, attempts = f.attempts + 1, failed_at = now(), updated_at = now();
      end;
    end loop;
    -- 2. voided lines that were depleted: given back or wasted, or a waste undone when the void turned out not prepared
    for l in
      select p.id, p.void_was_prepared from public.pos_order_line p
      where p.tenant_id = t and p.sent_at is not null and p.updated_at >= cutoff and p.void_at is not null
        and exists (select 1 from public.stock_movement m
                    where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id and m.kind = 'sale')
        and case when p.void_was_prepared
              then not exists (select 1 from public.waste_entry w where w.tenant_id = p.tenant_id and w.order_line_id = p.id)
              else (not exists (select 1 from public.stock_movement m
                                where m.tenant_id = p.tenant_id and m.source_type = 'order_line' and m.source_line_id = p.id
                                  and m.kind = 'sale_return')
                    or exists (select 1 from public.waste_entry w where w.tenant_id = p.tenant_id and w.order_line_id = p.id)) end
        and not exists (select 1 from public.sale_depletion_failure f
                        where f.tenant_id = p.tenant_id and f.line_id = p.id
                          and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at)
      order by p.void_at, p.id
      limit p_batch
    loop
      begin
        if l.void_was_prepared then
          what := app.void_sale_line(l.id);
        else
          what := app.unwaste_sale_line(t, l.id);
          if what is null then
            what := app.void_sale_line(l.id);
          end if;
        end if;
        returned := returned + (what in ('returned', 'wasted'))::int;
        wasted := wasted + (what = 'wasted')::int;
        unwasted := unwasted + (what = 'unwasted')::int;
        delete from public.sale_depletion_failure f where f.tenant_id = t and f.line_id = l.id;
      exception when others then
        get stacked diagnostics why = message_text;
        failed := failed || l.id;
        insert into public.sale_depletion_failure as f (tenant_id, line_id, reason)
        values (t, l.id, left(why, 300))
        on conflict (tenant_id, line_id) do update
          set reason = excluded.reason, attempts = f.attempts + 1, failed_at = now(), updated_at = now();
      end;
    end loop;
    -- 3. remakes: taken as waste (a recipe), or that waste undone when the dish was taken off after (none)
    for l in
      (select p.id, e.id as event_id, d.day, r.rid
       from public.pos_order_event e
       join public.pos_order_line p on p.tenant_id = e.tenant_id and p.order_id = e.order_id and p.id::text = lower(e.data ->> 'line_id')
       cross join lateral (select app.menu_business_day(e.tenant_id, e.location_id, e.at) as day) d
       cross join lateral (select app.recipe_of_record(p.menu_item_id, null, d.day) as rid) r
       where e.tenant_id = t and e.kind = 'line_remade' and e.created_at >= cutoff and p.sent_at is not null and p.void_at is null
         and exists (select 1 from public.recipe_line rl where rl.tenant_id = t and rl.recipe_id = r.rid)
         and not exists (select 1 from public.waste_entry w where w.tenant_id = t and w.id = e.id)
         and not exists (select 1 from public.sale_depletion_failure f
                         where f.tenant_id = t and f.line_id = p.id
                           and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at)
       order by e.at, e.id
       limit p_batch)
      union all
      (select p.id, e.id, null, null
       from public.pos_order_line p
       join public.pos_order_event e on e.tenant_id = p.tenant_id and e.order_id = p.order_id and e.kind = 'line_remade'
        and lower(e.data ->> 'line_id') = p.id::text
       join public.waste_entry w on w.tenant_id = e.tenant_id and w.id = e.id
       where p.tenant_id = t and p.sent_at is not null and p.updated_at >= cutoff and p.void_at is not null
         and not exists (select 1 from public.sale_depletion_failure f
                         where f.tenant_id = t and f.line_id = p.id
                           and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at)
       order by p.void_at, e.id
       limit p_batch)
    loop
      begin
        if l.rid is null then
          perform app.unwaste_entry(t, l.event_id);
          unwasted := unwasted + 1;
        else
          perform app.waste_remake(l.event_id, l.id, l.rid, l.day);
          remade := remade + 1;
        end if;
        delete from public.sale_depletion_failure f where f.tenant_id = t and f.line_id = l.id;
      exception when others then
        get stacked diagnostics why = message_text;
        failed := failed || l.id;
        insert into public.sale_depletion_failure as f (tenant_id, line_id, reason)
        values (t, l.id, left(why, 300))
        on conflict (tenant_id, line_id) do update
          set reason = excluded.reason, attempts = f.attempts + 1, failed_at = now(), updated_at = now();
      end;
    end loop;
    -- a marker of a line that left the window, with no remake in it, is forgotten; `parked` counts those now waiting out their hour
    delete from public.sale_depletion_failure f using public.pos_order_line p
    where f.tenant_id = t and p.tenant_id = f.tenant_id and p.id = f.line_id and p.updated_at < cutoff
      and not exists (select 1 from public.pos_order_event e
                      where e.tenant_id = t and e.order_id = p.order_id and e.kind = 'line_remade' and e.created_at >= cutoff
                        and lower(e.data ->> 'line_id') = p.id::text);
    select parked + count(*) into parked
    from public.sale_depletion_failure f
    join public.pos_order_line p on p.tenant_id = f.tenant_id and p.id = f.line_id
    where f.tenant_id = t and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at;
  end loop;
  return jsonb_build_object('sold', sold, 'returned', returned - wasted, 'wasted', wasted, 'unwasted', unwasted,
                            'remade', remade, 'parked', parked,
                            'no_recipe', none, 'no_recipe_ids', to_jsonb(none_ids), 'failed_ids', to_jsonb(failed),
                            'busy_tenants', busy);
end
$$;

-- Two functions of others, one small change each on the text the database holds (as 20261226110000_pos_line_remade.sql did):
--   * a price taken back leaves a remake the cost of its own day (it may arrive days late), not of the day it was written down;
--   * the refusal to undo a remake's waste in the back office says what it is.
do $$
declare
  c record;
  def text;
begin
  for c in values
    ('app.recost_movements()',
     'app.menu_business_day(m.tenant_id, m.location_id, coalesce((',
     '(select m.business_date from public.waste_entry w where w.tenant_id = m.tenant_id and w.id = m.source_id and w.source = ''pos''),
        app.menu_business_day(m.tenant_id, m.location_id, coalesce(('),
    ('app.undo_waste(uuid, text)', 'un platillo cancelado en el punto de venta', 'un platillo cancelado o rehecho en el punto de venta')
  loop
    def := pg_get_functiondef(c.column1::regprocedure);
    if (length(def) - length(replace(def, c.column2, ''))) <> length(c.column2) then
      raise exception '% is not as expected', c.column1;
    end if;
    execute replace(def, c.column2, c.column3);
  end loop;
end
$$;

revoke all on function app.sale_line_takes(public.pos_order_line, uuid, date), app.waste_remake(uuid, uuid, uuid, date)
  from public, anon, authenticated, service_role;
