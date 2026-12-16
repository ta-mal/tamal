-- TM-609 item 2 and TM-615: two follow-ups of the sale depletion job (20261213180000_sale_depletion.sql).
--
-- 1. A line that fails every run (a recipe with a bought ingredient of yield 0) was retried every 30 s and counted toward the batch of
--    500 lines, so 500 of them held back new lines for up to 7 days. Now a failure is PARKED: public.sale_depletion_failure keeps the
--    line, the reason and the attempts; a parked line is left out of both loops (it takes no place in the batch) until an hour has
--    passed since its last failure or the line changed (a push touched it: `updated_at`), then it is tried again with the others. A
--    success forgets it. Nothing is silent: the run returns the failed ids as before and now `parked`, the count of parked lines in
--    the window, and the job logs it. The sale itself is never touched: a push stores the line whatever the job does.
-- 2. A void stored as prepared turns out not prepared (the server keeps the earliest void of a line; a merge's void is stored as not
--    prepared). The waste entry written for it is undone: a 'waste' movement of the opposite sign per original one (same ingredient,
--    cost and business day, so every sum of 'waste' falls back; source waste, source_id the entry, source_line_id the order line), and
--    the entry and its cost are deleted (they describe waste that did not happen; the ledger keeps both movements). The sale_return
--    the void already wrote stays, so the dish nets to zero. If the void becomes prepared again, the job writes a new waste entry.
--    The ledger's sign rule allowed only negative 'waste': it now allows a reversal (non-zero).

create table public.sale_depletion_failure (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  line_id uuid not null,
  reason text not null check (char_length(reason) <= 300),
  attempts int not null default 1 check (attempts >= 1),
  failed_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, line_id),
  foreign key (tenant_id, line_id) references public.pos_order_line (tenant_id, id) on delete restrict
);
select app.finish_table('public.sale_depletion_failure', 'backend');

alter table public.stock_movement drop constraint stock_movement_sign;
alter table public.stock_movement add constraint stock_movement_sign check (case
  when kind in ('opening_balance', 'purchase', 'sale_return', 'production_in') then qty_delta > 0
  when kind in ('purchase_reversal', 'sale', 'production_out') then qty_delta < 0
  -- 'waste' is negative; only the undo of a void's waste (source_line_id is the undone movement, never the entry) is positive
  when kind = 'waste' then qty_delta < 0 or (qty_delta > 0 and source_line_id is not null and source_line_id <> source_id)
  else qty_delta <> 0 end) not valid;
alter table public.stock_movement validate constraint stock_movement_sign;

-- 'unwasted' when it undid a waste entry, null when there was none.
-- The tenant is an argument: the entry is found only inside it (a foreign line id finds nothing), and the index starts with tenant_id.
create function app.unwaste_sale_line(p_tenant uuid, p_line uuid) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
  t uuid := p_tenant;
begin
  select e.id into w from public.waste_entry e where e.tenant_id = t and e.order_line_id = p_line and e.source = 'void';
  if w is null then
    return null;
  end if;
  -- source_line_id is the undone movement's id: unique per movement, so a second undo of a later entry never meets the first's rows;
  -- no `on conflict`: a clash would leave waste in the ledger with no entry behind it, so it raises (the line is parked)
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                     business_date, source_type, source_id, source_line_id)
  select m.tenant_id, m.location_id, m.ingredient_id, 'waste', - m.qty_delta, m.unit_cost, - m.value,
         m.occurred_at, m.business_date, 'waste', w, m.id
  from public.stock_movement m
  where m.tenant_id = t and m.source_type = 'waste' and m.source_id = w and m.kind = 'waste' and m.qty_delta < 0;
  delete from public.waste_entry_cost where tenant_id = t and waste_entry_id = w;
  delete from public.waste_entry where tenant_id = t and id = w;
  return 'unwasted';
end
$$;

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
    where (p_tenant is null or tn.id = p_tenant) and exists (select 1 from public.pos_order_line x where x.tenant_id = tn.id and x.sent_at is not null and x.updated_at >= cutoff)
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
    -- a marker of a line that left the window is forgotten; `parked` counts those now waiting out their hour
    delete from public.sale_depletion_failure f using public.pos_order_line p
    where f.tenant_id = t and p.tenant_id = f.tenant_id and p.id = f.line_id and p.updated_at < cutoff;
    select parked + count(*) into parked
    from public.sale_depletion_failure f
    join public.pos_order_line p on p.tenant_id = f.tenant_id and p.id = f.line_id
    where f.tenant_id = t and f.failed_at >= now() - interval '1 hour' and f.failed_at >= p.updated_at;
  end loop;
  return jsonb_build_object('sold', sold, 'returned', returned - wasted, 'wasted', wasted, 'unwasted', unwasted, 'parked', parked,
                            'no_recipe', none, 'no_recipe_ids', to_jsonb(none_ids), 'failed_ids', to_jsonb(failed),
                            'busy_tenants', busy);
end
$$;

revoke all on function app.unwaste_sale_line(uuid, uuid) from public, anon, authenticated, service_role;
