-- Audit fixes (2026-12-02).
--
-- 1. A pending change stores the C5 ChangeProposal (recipes.py, propose_change): its values are
--    under payload.values. The price writes, their base version and the location check read the
--    root, so every ingredient_price.set and menu_item_price.set failed. They now read values,
--    and the location check follows the kind (what the write does), not target_type.
-- 2. apply_batch and rollback_batch lock the slice, as the loader does: two batches of one slice
--    moving at once no longer hit the unique index on applied slices.
-- 3. A day is owed (open_location_days) only before the location's own today, not the first
--    location's: a tenant across time zones no longer reports today as missing.
-- 4. The two-argument recompute_after_change wrapper has no caller left.

create or replace function app.pending_base_version(kind text, target_id uuid, payload jsonb) returns int
language sql stable set search_path = ''
as $$
  select case kind
    when 'ingredient_price.set' then
      (select count(*)::int from public.ingredient_price p where p.ingredient_id = target_id)
    when 'menu_item_price.set' then
      (select count(*)::int from public.menu_item_price p
       where p.menu_item_id = target_id and p.location_id = (payload -> 'values' ->> 'location_id')::uuid)
    when 'recipe.upsert' then
      (select r.recipe_version from public.recipe r
       where r.id = app.recipe_of_record(target_id, null,
                                         app.tenant_today((select m.tenant_id from public.menu_item m where m.id = target_id))))
    when 'import_batch.approve' then
      (select b.version from public.import_batch b where b.id = target_id)
    when 'import_batch.rollback' then
      (select b.version from public.import_batch b where b.id = target_id)
  end
$$;

create or replace function app.pending_change_denial(pc public.pending_change, m public.membership) returns text
language plpgsql stable set search_path = ''
as $$
declare
  locs uuid[];
  payload_location uuid;
begin
  if m.role = 'support' then
    return 'support';  -- MermIA staff propose but never approve
  end if;
  if not (pc.kind = any (m.can_approve)) then
    return 'can_approve';
  end if;
  if pc.required_role = 'owner' and m.role <> 'owner' then
    return 'required_role';
  end if;
  if m.all_locations then
    return null;
  end if;
  if pc.kind = 'recipe.upsert' then
    return 'location';  -- a recipe is the same at every location: all-locations members only
  end if;
  if pc.kind = 'menu_item_price.set' then
    if not coalesce((pc.payload -> 'values' ->> 'location_id') ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$', false) then
      return 'location';  -- no readable location: only an all-locations member may go on
    end if;
    payload_location := (pc.payload -> 'values' ->> 'location_id')::uuid;
    locs := array[payload_location];
  end if;
  -- by kind, not target_type: the target is read the way the write reads it
  if pc.kind = 'menu_item_price.set' then
    locs := locs || (select m2.location_id from public.menu_item m2 where m2.id = pc.target_id and m2.tenant_id = pc.tenant_id);
  elsif pc.kind in ('import_batch.approve', 'import_batch.rollback') then
    locs := array[(select b.location_id from public.import_batch b where b.id = pc.target_id and b.tenant_id = pc.tenant_id)];
  end if;
  if not (array_remove(locs, null) <@ coalesce(m.location_ids, '{}')) then
    return 'location';
  end if;
  return null;
end
$$;

create or replace function app.apply_ingredient_price(pc public.pending_change) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v constant jsonb := pc.payload -> 'values';  -- C5 ChangeProposal: the values of the kind
  unit app.base_unit;
  eff date := (v ->> 'effective_from')::date;
  previous numeric;
  p public.ingredient_price;
begin
  select i.base_unit into unit from public.ingredient i where i.id = pc.target_id and i.tenant_id = pc.tenant_id;
  if not found then
    raise exception 'ingredient % not found in the tenant', pc.target_id using errcode = 'P0002';
  end if;
  if eff is null or not coalesce((v ->> 'unit_price')::numeric > 0, false) then
    raise exception 'ingredient_price.set needs a positive unit_price and an effective_from' using errcode = '22023';
  end if;
  select r.unit_price_net into previous from app.price_of_record(pc.target_id, eff) r;
  insert into public.ingredient_price (tenant_id, ingredient_id, unit_price_net, effective_from, source, pending_change_id)
  values (pc.tenant_id, pc.target_id, (v ->> 'unit_price')::numeric, eff,
          coalesce(v ->> 'source', 'manual')::app.ingredient_price_source, pc.id)
  returning * into p;
  return jsonb_build_object(
    'before', jsonb_build_object('unit_price_net', previous),
    -- D4: the unit the price is per, so a $/kg figure stored as $/g is visible on record
    'after', jsonb_build_object('ingredient_price_id', p.id, 'unit_price_net', p.unit_price_net, 'base_unit', unit,
                                'effective_from', p.effective_from, 'source', p.source)
             || app.recompute_after_change(pc.tenant_id, eff, pc));
end
$$;

create or replace function app.apply_menu_item_price(pc public.pending_change) returns jsonb
language plpgsql set search_path = ''
as $$
declare
  v constant jsonb := pc.payload -> 'values';  -- C5 ChangeProposal: the values of the kind
  loc uuid := (v ->> 'location_id')::uuid;
  eff date := (v ->> 'effective_from')::date;
  gross bigint := (v ->> 'price_gross')::bigint;
  previous public.menu_item_price;
  tax numeric;
  p public.menu_item_price;
begin
  if loc is null or eff is null or not coalesce(gross > 0, false) then
    raise exception 'menu_item_price.set needs a positive price_gross, a location_id and an effective_from' using errcode = '22023';
  end if;
  -- the price in effect that day at that location; the new row keeps its tax rate
  select * into previous from public.menu_item_price x
  where x.tenant_id = pc.tenant_id and x.menu_item_id = pc.target_id and x.location_id = loc
    and x.effective_from <= eff and (x.effective_to is null or x.effective_to >= eff)
  order by x.effective_from desc, x.created_at desc
  limit 1;
  -- no tax rate on it (no price covers the date): the latest known one for the item there
  tax := coalesce(previous.tax_rate,
                  (select x.tax_rate from public.menu_item_price x
                   where x.tenant_id = pc.tenant_id and x.menu_item_id = pc.target_id and x.location_id = loc
                     and x.tax_rate is not null
                   order by x.effective_from desc, x.created_at desc
                   limit 1));
  if tax is null then
    raise exception 'no tax rate known for menu item % at location %: it has no earlier price there', pc.target_id, loc
      using errcode = '22023';
  end if;
  insert into public.menu_item_price (tenant_id, location_id, menu_item_id, price_gross, tax_rate, effective_from, source)
  values (pc.tenant_id, loc, pc.target_id, gross, tax, eff, 'manual')
  returning * into p;
  return jsonb_build_object(
    'before', jsonb_build_object('price_gross', previous.price_gross),
    'after', jsonb_build_object('menu_item_price_id', p.id, 'price_gross', p.price_gross, 'location_id', p.location_id,
                                'effective_from', p.effective_from, 'tax_rate', p.tax_rate)
             || app.recompute_after_change(pc.tenant_id, eff, pc));
end
$$;

create or replace function app.apply_batch(batch_id uuid, actor_user_id uuid default null)
returns public.import_batch
language plpgsql security definer set search_path = ''
as $$
declare
  b public.import_batch;
  previous_status app.batch_status;
  current_id uuid;
begin
  select * into b from public.import_batch where id = batch_id for update;
  if not found then
    raise exception 'batch % not found', batch_id using errcode = 'P0002';
  end if;
  if b.status not in ('parsed', 'needs_review', 'rolled_back') then
    raise exception 'batch % is %, only parsed, needs_review or rolled_back batches apply', batch_id, b.status
      using errcode = '55000';
  end if;
  perform app.check_batch_actor(b, actor_user_id);
  -- one slice at a time (the loader takes the same lock): a concurrent apply or rollback of
  -- another batch of the slice must not move its applied batch under this one
  perform pg_advisory_xact_lock(hashtextextended(b.tenant_id::text || ':' || b.slice_key, 0));
  previous_status := b.status;

  -- the unique index on applied slices is checked per statement: flip the old batch first
  select ib.id into current_id from public.import_batch ib
  where ib.tenant_id = b.tenant_id and ib.slice_key = b.slice_key and ib.status = 'applied'
  for update;
  if current_id is not null then
    update public.import_batch set status = 'superseded' where id = current_id;
  end if;
  update public.import_batch
  set status = 'applied', supersedes_batch_id = current_id, applied_by = actor_user_id, applied_at = now()
  where id = batch_id
  returning * into b;

  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, before, after, batch_id)
  values (b.tenant_id, actor_user_id, case when actor_user_id is null then 'system' else 'user' end::app.actor_kind,
          'import_batch.apply', 'import_batch', b.id,
          jsonb_build_object('status', previous_status),
          jsonb_build_object('status', b.status, 'supersedes_batch_id', current_id), b.id);
  return b;
end
$$;

create or replace function app.rollback_batch(batch_id uuid, actor_user_id uuid default null)
returns public.import_batch
language plpgsql security definer set search_path = ''
as $$
declare
  b public.import_batch;
  restored_id uuid;
begin
  select * into b from public.import_batch where id = batch_id for update;
  if not found then
    raise exception 'batch % not found', batch_id using errcode = 'P0002';
  end if;
  if b.status <> 'applied' then
    raise exception 'batch % is %, only an applied batch rolls back', batch_id, b.status
      using errcode = '55000';
  end if;
  perform app.check_batch_actor(b, actor_user_id);
  -- one slice at a time (the loader takes the same lock): a concurrent apply or rollback of
  -- another batch of the slice must not move its applied batch under this one
  perform pg_advisory_xact_lock(hashtextextended(b.tenant_id::text || ':' || b.slice_key, 0));

  update public.import_batch
  set status = 'rolled_back', rolled_back_by = actor_user_id, rolled_back_at = now()
  where id = batch_id
  returning * into b;
  if b.supersedes_batch_id is not null then
    update public.import_batch set status = 'applied'
    where id = b.supersedes_batch_id and tenant_id = b.tenant_id and status = 'superseded'
    returning id into restored_id;
  end if;

  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, action, entity_type, entity_id, before, after, batch_id)
  values (b.tenant_id, actor_user_id, case when actor_user_id is null then 'system' else 'user' end::app.actor_kind,
          'import_batch.rollback', 'import_batch', b.id,
          jsonb_build_object('status', 'applied'),
          jsonb_build_object('status', b.status, 'restored_batch_id', restored_id), b.id);
  return b;
end
$$;

create or replace function app.open_location_days(locs uuid[], f date, t date)
returns table (location_id uuid, day date)
language sql stable security invoker set search_path = ''
as $$
  select l.id, f + n
  from public.location l
  cross join generate_series(0, t - f) n
  where l.id = any (locs)
    and not (extract(isodow from f + n)::smallint = any (l.closed_weekdays))
    and f + n < app.business_today(l.id)  -- each location's own today: a day still open is not owed
$$;

create or replace function app.sales_totals(locs uuid[], f date, t date)
returns table (
  net_sales bigint, tickets bigint, guests bigint, discounts bigint, cancellations bigint,
  covered_days int, item_only_days int, expected_days int, expected_covered int
)
language sql stable set search_path = ''
as $$
  with d as (
    select v.* from app.v_daily_sales v
    where v.location_id = any (locs) and v.business_date between f and t
  ), i as (
    select r.location_id, r.day, sum(r.net) as net
    from app.item_rows(locs, f, t) r
    where not exists (select 1 from d where d.location_id = r.location_id and d.business_date = r.day)
    group by r.location_id, r.day
  ), o as (
    select o.location_id, o.day from app.open_location_days(locs, f, t) o
  )
  select
    (coalesce((select sum(d.net_sales) from d), 0) + coalesce((select sum(i.net) from i), 0))::bigint,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.tickets is null)
      then (select sum(d.tickets) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.guests is null)
      then (select sum(d.guests) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.discounts is null)
      then (select sum(d.discounts) from d)::bigint end,
    case when not exists (select 1 from i) and not exists (select 1 from d where d.cancellations_amount is null)
      then (select sum(d.cancellations_amount) from d)::bigint end,
    ((select count(*) from d) + (select count(*) from i))::int,
    (select count(*) from i)::int,
    (select count(*) from o)::int,
    ((select count(*) from d join o on o.location_id = d.location_id and o.day = d.business_date)
     + (select count(*) from i join o on o.location_id = i.location_id and o.day = i.day))::int
$$;

drop function app.recompute_after_change(uuid, date);
