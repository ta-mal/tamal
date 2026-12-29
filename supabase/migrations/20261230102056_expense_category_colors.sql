-- TM-2056: each expense category has a color of a closed palette, and the restaurant's settings hold the colors of its
-- charts' concepts (`chart_colors`). The key is stored, never the hex code: the app decides how each one looks.
--
-- 1. app.palette_color: the ten colors, in the palette's order.
-- 2. expense_category.color: a category made without one (the API, the starter set, the drawer's "Sin categoría") gets the
--    color its restaurant uses least, the palette's order breaking ties: the first free one while there is one. Inactive
--    categories count, as they still show in old periods.
--    The categories there are get theirs the same way, active ones first; nothing else of theirs changes, `version` included.
-- 3. "Sin categoría" cannot be renamed or deactivated, and no inactive category takes its name (23001 = 409): the drawer
--    finds it by name. Its color can change.
-- 4. `chart_colors` is a key of tenant.settings. A restaurant that never saved it reads the starter's; no tenant row is
--    written here. app.settings_view still leaves it out: it is a column of its own in app.api_read_settings, and is in the values of
--    app.api_update_settings only when it was sent: the API from before this migration refuses a settings key it does not
--    know, and it runs on this schema until the deploy ends or after a rollback (docs/runbook.md).

create type app.palette_color as enum
  ('naranja', 'lila', 'celeste', 'rosa', 'amarillo', 'azul', 'lima', 'arena', 'durazno', 'gris');

alter table public.expense_category add column color app.palette_color;

alter table public.expense_category disable trigger touch_row;
update public.expense_category c
set color = (enum_range(null::app.palette_color))[1 + (o.n - 1) % 10]
from (select x.id, row_number() over (partition by x.tenant_id order by x.is_active desc, x.created_at, x.id) as n
      from public.expense_category x) o
where o.id = c.id;
alter table public.expense_category enable trigger touch_row;

alter table public.expense_category alter column color set not null;

create function app.expense_category_color() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.color := (
    select p.color
    from unnest(enum_range(null::app.palette_color)) p (color)
    left join public.expense_category c on c.tenant_id = new.tenant_id and c.color = p.color
    group by p.color order by count(c.id), p.color limit 1);
  return new;
end
$$;
revoke all on function app.expense_category_color() from public, anon, authenticated, service_role;
create trigger fill_color before insert on public.expense_category
  for each row when (new.color is null) execute function app.expense_category_color();

-- ---------------------------------------------------------------------------------------------------------------------------
-- As 20261214150000_expenses_api.sql, plus the color. A new output column needs a drop.
drop function app.read_expense_categories(uuid, uuid, boolean, int);
create function app.read_expense_categories(p_id uuid, p_after uuid, p_include_inactive boolean, p_limit int)
returns table (id uuid, name text, kind text, is_active boolean, version int, color text)
language plpgsql stable security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('finance.read');
  return query
  select c.id, c.name, c.kind::text, c.is_active, c.version, c.color::text
  from public.expense_category c
  where c.tenant_id = w.tenant_id and (p_id is null or c.id = p_id) and c.id > p_after
    and (p_include_inactive or c.is_active or p_id is not null)
  order by c.id limit p_limit;
end
$$;
revoke all on function app.read_expense_categories(uuid, uuid, boolean, int) from public, anon, authenticated, service_role;
grant execute on function app.read_expense_categories(uuid, uuid, boolean, int) to authenticated;

create or replace function app.create_expense_category(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  kept jsonb := jsonb_strip_nulls(p_values);
  kind_ text := coalesce(kept ->> 'kind', 'variable');
begin
  w := app.finance_actor('finance.write');
  perform app.finance_lock(w.tenant_id);
  if kind_ not in ('fixed', 'variable') then
    raise exception 'kind is fixed or variable' using errcode = '22023', detail = 'kind';
  end if;
  if kept ->> 'color' <> all (enum_range(null::app.palette_color)::text[]) then
    raise exception 'color is not in the palette' using errcode = '22023', detail = 'color';
  end if;
  insert into public.expense_category (tenant_id, name, kind, color)
  values (w.tenant_id, app.floor_name(kept, 'name', 120), kind_::app.expense_kind, (kept ->> 'color')::app.palette_color)
  returning expense_category.id into id;
  perform app.api_audit('expense_category.created', 'expense_category', id, null,
                        (select jsonb_build_object('name', x.name, 'kind', x.kind, 'color', x.color)
                         from public.expense_category x where x.id = create_expense_category.id), p_request_id);
end
$$;

create or replace function app.update_expense_category(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  c public.expense_category;
  keys constant text[] := array['name', 'kind', 'is_active', 'color'];
  key text;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.finance_actor('finance.write');
  if jsonb_typeof(p_changes) is distinct from 'object' then
    raise exception 'the changes are an object' using errcode = '22023';
  end if;
  for key in select jsonb_object_keys(p_changes) loop
    if not (key = any (keys)) then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
  end loop;
  perform app.finance_lock(w.tenant_id);
  select * into c from public.expense_category x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'expense category % not found', p_id using errcode = 'P0002';
  end if;
  version := c.version;
  if p_version is not null and p_version <> c.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', c.name, 'kind', c.kind, 'is_active', c.is_active, 'color', c.color);
  nw := cur;
  if p_changes ? 'name' then
    nw := nw || jsonb_build_object('name', app.floor_name(p_changes, 'name', 120));
  end if;
  if p_changes ? 'kind' then
    if p_changes ->> 'kind' is null or p_changes ->> 'kind' not in ('fixed', 'variable') then
      raise exception 'kind is fixed or variable' using errcode = '22023', detail = 'kind';
    end if;
    nw := nw || jsonb_build_object('kind', p_changes -> 'kind');
  end if;
  if p_changes ? 'is_active' then
    if jsonb_typeof(p_changes -> 'is_active') is distinct from 'boolean' then
      raise exception 'is_active is true or false' using errcode = '22023', detail = 'is_active';
    end if;
    nw := nw || jsonb_build_object('is_active', p_changes -> 'is_active');
  end if;
  if p_changes ? 'color' then
    if p_changes ->> 'color' is null or p_changes ->> 'color' <> all (enum_range(null::app.palette_color)::text[]) then
      raise exception 'color is not in the palette' using errcode = '22023', detail = 'color';
    end if;
    nw := nw || jsonb_build_object('color', p_changes -> 'color');
  end if;
  -- app.expense_fallback_category finds it by this name.
  if (c.name = 'Sin categoría' and nw ->> 'name' <> c.name)
     or (nw ->> 'name' = 'Sin categoría' and not (nw ->> 'is_active')::boolean and (c.is_active or c.name <> 'Sin categoría')) then
    raise exception 'the fallback category keeps its name and stays active' using errcode = '23001',
      hint = '"Sin categoría" no se puede renombrar ni desactivar: ahí caen las salidas de caja sin categoría. Su color sí se puede cambiar.';
  end if;
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  update public.expense_category x
  set name = nw ->> 'name', kind = (nw ->> 'kind')::app.expense_kind, is_active = (nw ->> 'is_active')::boolean,
      color = (nw ->> 'color')::app.palette_color
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('expense_category.updated', 'expense_category', p_id, d.was, d.now_is, p_request_id);
  outcome := 'changed';
end
$$;

-- ---------------------------------------------------------------------------------------------------------------------------
-- The settings: as 20261212235500_pin_session_reads_settings.sql and 20261212233000_tenant_settings.sql, plus `chart_colors`.
create or replace function app.starter_settings() returns jsonb
language sql immutable set search_path = ''
as $$
  select $json${
    "currency": "MXN",
    "default_tax_rate": "0.16",
    "prices_include_tax": true,
    "target_food_cost_pct": "32",
    "card_fee_pct": "3.5",
    "tip_presets_pct": ["10", "15", "20"],
    "variance_tolerance_pct": "3",
    "void_reasons": [
      {"code": "customer_changed_mind", "label_es": "El cliente cambió de opinión"},
      {"code": "wrong_item", "label_es": "Se capturó mal"},
      {"code": "out_of_stock", "label_es": "Se acabó"},
      {"code": "quality", "label_es": "Problema de calidad"}
    ],
    "discount_reasons": [
      {"code": "house", "label_es": "Cortesía de la casa"},
      {"code": "complaint", "label_es": "Queja del cliente"},
      {"code": "staff_meal", "label_es": "Comida de personal"},
      {"code": "promo", "label_es": "Promoción"}
    ],
    "cash_movement_reasons": [
      {"code": "supplier_payment", "label_es": "Pago a proveedor"},
      {"code": "supplies", "label_es": "Compra de insumos"},
      {"code": "tips_payout", "label_es": "Reparto de propinas"},
      {"code": "bank_deposit", "label_es": "Depósito al banco"},
      {"code": "change_fund", "label_es": "Cambio"},
      {"code": "typo", "label_es": "Error de captura"}
    ],
    "waste_reasons": [
      {"code": "expired", "label_es": "Caducó"},
      {"code": "dropped", "label_es": "Se cayó"},
      {"code": "prep_error", "label_es": "Error de preparación"},
      {"code": "returned", "label_es": "Lo devolvió el cliente"}
    ],
    "chart_colors": {
      "supplies": "naranja",
      "payroll": "lila",
      "expenses": "celeste",
      "fixed_costs": "amarillo",
      "commissions": "rosa",
      "dish_cost": "naranja"
    }
  }$json$::jsonb
$$;

drop function app.api_read_settings();
create function app.api_read_settings(out settings jsonb, out version int, out saved boolean, out chart_colors jsonb)
language plpgsql stable security definer set search_path = ''
as $$
declare
  tenant_id uuid := app.current_tenant_id();
  t public.tenant;
begin
  if tenant_id is null then
    raise exception 'the request carries no tenant' using errcode = '42501';
  end if;
  select * into t from public.tenant x where x.id = tenant_id;
  if not found then
    raise exception 'tenant % not found', tenant_id using errcode = 'P0002';
  end if;
  settings := app.settings_view(t.settings);
  version := t.version;
  saved := app.tenant_settings_saved(t.settings);
  chart_colors := (app.starter_settings() || t.settings) -> 'chart_colors';
end
$$;

revoke all on function app.api_read_settings() from public, anon, authenticated, service_role;
grant execute on function app.api_read_settings() to authenticated;

create or replace function app.api_update_settings(
  p_changes jsonb, p_version int,
  out outcome text, out was_saved boolean, out old_values jsonb, out new_values jsonb, out new_version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
  t public.tenant;
  merged jsonb;
begin
  w := app.settings_writer();
  select * into t from public.tenant x where x.id = w for no key update;
  if not found then
    raise exception 'tenant % not found', w using errcode = 'P0002';
  end if;
  new_version := t.version;
  if p_version is not null and p_version <> t.version then
    outcome := 'stale';
    return;
  end if;
  was_saved := app.tenant_settings_saved(t.settings);
  old_values := app.settings_view(t.settings);
  if p_changes ? 'chart_colors' then
    old_values := old_values || jsonb_build_object('chart_colors', (app.starter_settings() || t.settings) -> 'chart_colors');
  end if;
  new_values := old_values || coalesce((
    select jsonb_object_agg(e.key, e.value) from jsonb_each(p_changes) e
    where e.key in ('default_tax_rate', 'target_food_cost_pct', 'card_fee_pct', 'tip_presets_pct',
                    'variance_tolerance_pct', 'void_reasons', 'discount_reasons',
                    'cash_movement_reasons', 'waste_reasons', 'chart_colors')), '{}');
  -- The API validates the body; these checks keep a direct call of this function from storing anything else.
  if p_changes ? 'default_tax_rate' and (jsonb_typeof(p_changes -> 'default_tax_rate') is distinct from 'string'
     or p_changes ->> 'default_tax_rate' not in ('0.16', '0.08', '0.1600', '0.0800')) then
    raise exception 'default_tax_rate must be 0.16 or 0.08' using errcode = '23514', column = 'default_tax_rate';
  end if;
  if exists (select 1 from jsonb_each(p_changes) e
             where (e.key in ('target_food_cost_pct', 'card_fee_pct', 'variance_tolerance_pct')
                    and jsonb_typeof(e.value) is distinct from 'string')
                or (e.key in ('tip_presets_pct', 'void_reasons', 'discount_reasons',
                              'cash_movement_reasons', 'waste_reasons')
                    and jsonb_typeof(e.value) is distinct from 'array')) then
    raise exception 'a setting has the wrong type' using errcode = '23514';
  end if;
  if p_changes ? 'chart_colors' then
    if jsonb_typeof(p_changes -> 'chart_colors') is distinct from 'object' then
      raise exception 'chart_colors is an object' using errcode = '23514', column = 'chart_colors';
    end if;
    -- every concept, no other, each with a color of the palette
    if (select array_agg(k order by k) from jsonb_object_keys(p_changes -> 'chart_colors') k)
         is distinct from (select array_agg(k order by k) from jsonb_object_keys(app.starter_settings() -> 'chart_colors') k)
       or exists (select 1 from jsonb_each(p_changes -> 'chart_colors') e
                  where jsonb_typeof(e.value) <> 'string'
                     or e.value #>> '{}' <> all (enum_range(null::app.palette_color)::text[])) then
      raise exception 'chart_colors gives each concept a color of the palette' using errcode = '23514', column = 'chart_colors';
    end if;
  end if;
  merged := t.settings || new_values;
  if not was_saved then
    merged := app.starter_settings() || merged;
  end if;
  if pg_column_size(merged) > 65536 then
    raise exception 'the settings are too large' using errcode = '23514';
  end if;
  if merged = t.settings then
    outcome := 'unchanged';
    return;
  end if;
  update public.tenant x set settings = merged where x.id = w returning x.version into new_version;
  outcome := 'updated';
end
$$;
