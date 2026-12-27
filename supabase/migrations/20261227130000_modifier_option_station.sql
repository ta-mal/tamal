-- #1725 (proposed, recommended default "combo-por-estacion", waiter loop r31): a combo's option names
-- its own station ("Sale por: Barra"), so the drink of a kids' combo goes to Barra and its dish to
-- Cocina. `ModifierOption.station_id` (contract v0.171.0).
--
-- A modifier option is the tenant's and a station is a location's: the option keeps one station
-- (any of the tenant's), and the POS snapshot sends it only to the devices of that station's
-- location, null to the others (`apps/api/src/mermia_api/pos/documents.py`), so there the option
-- goes with its item. A null station: the item's own, as before.
--
-- The menu write (`app.modifier_apply_option`, 20261212140000_modifier_group_writes.sql) takes the
-- option's `station_id` (null or left out: none; a station that is not the tenant's: 22023
-- `options`), and the group's audit state carries it, so a station changed is one audit row and the
-- same station again writes none. The sync_catalog trigger of modifier_option already moves the
-- devices' cursor. Nothing else of the two functions changes.

alter table public.modifier_option add column station_id uuid;
alter table public.modifier_option
  add constraint modifier_option_station_fk foreign key (tenant_id, station_id)
  references public.prep_station (tenant_id, id) on delete restrict;
create index modifier_option_station_idx on public.modifier_option (tenant_id, station_id)
  where station_id is not null;

create or replace function app.modifier_group_state(p_tenant uuid, p_id uuid) returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'name', g.name, 'min_select', g.min_select, 'max_select', g.max_select, 'is_active', g.is_active,
    'options', coalesce((
      select jsonb_agg(jsonb_build_object(
               'id', o.id, 'name', o.name, 'price_delta', o.price_delta, 'sort_order', o.sort_order,
               'is_active', o.is_active, 'station_id', o.station_id,
               'ingredient_effects', coalesce((
                 select jsonb_agg(jsonb_build_object('ingredient_id', e.ingredient_id, 'qty_delta', e.qty_delta)
                                  order by e.ingredient_id)
                 from public.modifier_option_effect e
                 where e.tenant_id = o.tenant_id and e.option_id = o.id), '[]'))
             order by o.id)
      from public.modifier_option o where o.tenant_id = g.tenant_id and o.group_id = g.id), '[]'))
  from public.modifier_group g where g.tenant_id = p_tenant and g.id = p_id
$$;

create or replace function app.modifier_apply_option(p_tenant uuid, p_group uuid, p_opt jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  opt_id uuid;
  eff jsonb := coalesce(p_opt -> 'ingredient_effects', '[]');
  e jsonb;
  ing uuid;
  qty numeric;
  seen uuid[] := '{}';
  o_name text;
  o_price bigint;
  o_sort int;
  o_active boolean;
  o_station uuid;
begin
  if jsonb_typeof(p_opt) is distinct from 'object'
     or jsonb_typeof(p_opt -> 'name') is distinct from 'string'
     or btrim(p_opt ->> 'name') = '' or char_length(p_opt ->> 'name') > 120
     or (p_opt ? 'price_delta' and (jsonb_typeof(p_opt -> 'price_delta') is distinct from 'number'
                                    or (p_opt ->> 'price_delta')::numeric <> trunc((p_opt ->> 'price_delta')::numeric)))
     or (p_opt ? 'sort_order' and (jsonb_typeof(p_opt -> 'sort_order') is distinct from 'number'
                                   or (p_opt ->> 'sort_order')::numeric <> trunc((p_opt ->> 'sort_order')::numeric)))
     or (p_opt ? 'is_active' and jsonb_typeof(p_opt -> 'is_active') is distinct from 'boolean')
     or (p_opt ? 'station_id' and jsonb_typeof(p_opt -> 'station_id') not in ('string', 'null'))
     or jsonb_typeof(eff) is distinct from 'array' then
    raise exception 'an option is wrong' using errcode = '22023', detail = 'options';
  end if;
  o_name := p_opt ->> 'name';
  o_price := coalesce((p_opt ->> 'price_delta')::bigint, 0);
  o_sort := coalesce((p_opt ->> 'sort_order')::int, 0);
  o_active := coalesce((p_opt ->> 'is_active')::boolean, true);
  o_station := (p_opt ->> 'station_id')::uuid;
  if o_station is not null
     and not exists (select 1 from public.prep_station s where s.tenant_id = p_tenant and s.id = o_station) then
    raise exception 'no such station' using errcode = '22023', detail = 'options';
  end if;

  for e in select jsonb_array_elements(eff) loop
    if jsonb_typeof(e) is distinct from 'object' or jsonb_typeof(e -> 'ingredient_id') is distinct from 'string'
       or jsonb_typeof(e -> 'qty_delta') not in ('string', 'number') then
      raise exception 'an ingredient effect is wrong' using errcode = '22023', detail = 'options';
    end if;
    ing := (e ->> 'ingredient_id')::uuid;
    qty := (e ->> 'qty_delta')::numeric;
    if qty = 0 or ing = any (seen)
       or not exists (select 1 from public.ingredient i where i.tenant_id = p_tenant and i.id = ing) then
      raise exception 'no such ingredient, a zero quantity, or an ingredient twice' using errcode = '22023', detail = 'options';
    end if;
    seen := seen || ing;
  end loop;

  if jsonb_typeof(p_opt -> 'id') = 'string' then
    opt_id := (p_opt ->> 'id')::uuid;
    perform 1 from public.modifier_option o
    where o.tenant_id = p_tenant and o.group_id = p_group and o.id = opt_id for no key update;
    if not found then
      raise exception 'no such option in this group' using errcode = '22023', detail = 'options';
    end if;
    update public.modifier_option o
    set name = o_name, price_delta = o_price, sort_order = o_sort, is_active = o_active, station_id = o_station
    where o.tenant_id = p_tenant and o.id = opt_id
      and (o.name, o.price_delta, o.sort_order, o.is_active, o.station_id)
          is distinct from (o_name, o_price, o_sort, o_active, o_station);
  else
    insert into public.modifier_option (tenant_id, group_id, name, price_delta, sort_order, is_active, station_id)
    values (p_tenant, p_group, o_name, o_price, o_sort, o_active, o_station)
    returning id into opt_id;
  end if;

  delete from public.modifier_option_effect x
  where x.tenant_id = p_tenant and x.option_id = opt_id and x.ingredient_id <> all (seen);
  for e in select jsonb_array_elements(eff) loop
    insert into public.modifier_option_effect (tenant_id, option_id, ingredient_id, qty_delta)
    values (p_tenant, opt_id, (e ->> 'ingredient_id')::uuid, (e ->> 'qty_delta')::numeric)
    on conflict (tenant_id, option_id, ingredient_id) do update set qty_delta = excluded.qty_delta
      where public.modifier_option_effect.qty_delta is distinct from excluded.qty_delta;
  end loop;
  return opt_id;
end
$$;
