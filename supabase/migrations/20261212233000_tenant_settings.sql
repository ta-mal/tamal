-- TM-305: the restaurant's POS settings are read and saved through the API, and a device cannot be
-- paired before they are saved.
--
-- 1. app.starter_settings / app.settings_view: what a restaurant that never saved its settings is read
--    as (IVA 16 %, tips, short Mexican-Spanish reason lists), the same document the onboarding script
--    saves (mermia_api.admin.onboard.DEFAULT_SETTINGS; a database test compares them).
-- 2. app.tenant_settings_saved: the settings hold every key a device sells with (the rate, the tips and
--    the four reason lists), the same test as pos/documents.py `_SETTINGS_DEFAULTS`.
-- 3. app.api_read_settings / app.api_update_settings: what GET and PATCH /v1/settings call as
--    `authenticated`. The first PATCH of a restaurant that never saved them writes the whole document,
--    even with no change in the body. A `version` that is not the tenant's is 'stale'; the same values
--    again write nothing. Additive: no table, grant or policy changes (`tenant` stays read-only to
--    clients; the sync trigger records the change for the devices).
-- 4. app.create_pairing_code refuses (P0001, message `settings_not_saved`) while the tenant's settings
--    are not saved, after the permission and the location checks (so a 403 or 404 comes first). It is the
--    same function as 20261208140000_qr_pairing.sql with that one check added.

create function app.starter_settings() returns jsonb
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
    ]
  }$json$::jsonb
$$;

-- The contract's TenantSettings (without `version`): the starter, then what the tenant saved.
create function app.settings_view(p_saved jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select coalesce(jsonb_object_agg(e.key, e.value), '{}')
  from jsonb_each(app.starter_settings() || coalesce(p_saved, '{}')) e
  where e.key in ('currency', 'default_tax_rate', 'prices_include_tax', 'target_food_cost_pct',
                  'card_fee_pct', 'tip_presets_pct', 'variance_tolerance_pct', 'void_reasons',
                  'discount_reasons', 'cash_movement_reasons', 'waste_reasons')
$$;

create function app.tenant_settings_saved(p_settings jsonb) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(p_settings ?& array['default_tax_rate', 'tip_presets_pct', 'void_reasons',
                                      'discount_reasons', 'cash_movement_reasons', 'waste_reasons'],
                  false)
$$;

-- The caller's own tenant (the claims' tenant), as the contract's TenantSettings and its version.
create function app.api_read_settings(out settings jsonb, out version int, out saved boolean)
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
  t public.tenant;
begin
  c := app.api_caller();
  select * into t from public.tenant x where x.id = c.tenant_id;
  if not found then
    raise exception 'tenant % not found', c.tenant_id using errcode = 'P0002';
  end if;
  settings := app.settings_view(t.settings);
  version := t.version;
  saved := app.tenant_settings_saved(t.settings);
end
$$;

-- outcome: 'updated', 'unchanged' (the saved document already is the result) or 'stale'. old_values and
-- new_values hold the contract's fields; was_saved says whether the tenant had saved before this call.
create function app.api_update_settings(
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
  new_values := old_values || coalesce((
    select jsonb_object_agg(e.key, e.value) from jsonb_each(p_changes) e
    where e.key in ('default_tax_rate', 'target_food_cost_pct', 'card_fee_pct', 'tip_presets_pct',
                    'variance_tolerance_pct', 'void_reasons', 'discount_reasons',
                    'cash_movement_reasons', 'waste_reasons')), '{}');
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
  merged := t.settings || new_values;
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

-- Pairing a device: the settings first. Same as 20261208140000_qr_pairing.sql, plus the check marked.
create or replace function app.create_pairing_code(
  p_location_id uuid, p_code_hash text, p_device_name text, out code_id uuid, out code_expires_at timestamptz
)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
  member_all boolean;
  member_locations uuid[];
begin
  c := app.api_caller();
  if not app.has_permission('devices.manage') then
    raise exception 'devices.manage is needed to create a pairing code' using errcode = '42501';
  end if;
  select m.role::text, m.all_locations, m.location_ids into member_role, member_all, member_locations
  from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not 'devices.manage' = any (app.role_permissions(member_role)) then
    raise exception 'user % may not manage devices', c.user_id using errcode = '42501';
  end if;
  if not exists (select 1 from public.location l where l.tenant_id = c.tenant_id and l.id = p_location_id)
     or not (member_all or p_location_id = any (member_locations))
     or not app.can_see_location(p_location_id) then
    raise exception 'location % not found', p_location_id using errcode = 'P0002';
  end if;
  -- TM-305: a sold line keeps its tax rate for good and a cashier needs reasons to void or discount.
  if not app.tenant_settings_saved((select t.settings from public.tenant t where t.id = c.tenant_id)) then
    raise exception 'settings_not_saved' using errcode = 'P0001';
  end if;

  delete from public.device_pairing_code d
  where d.expires_at < now() - interval '1 day' or d.used_at < now() - interval '1 day';
  begin
    insert into public.device_pairing_code (tenant_id, location_id, code_hash, expires_at, created_by, device_name)
    values (c.tenant_id, p_location_id, p_code_hash, now() + interval '5 minutes', c.user_id, p_device_name)
    returning id, expires_at into code_id, code_expires_at;
  exception when unique_violation then
    code_id := null;
    code_expires_at := null;
  end;
end
$$;

revoke all on function app.starter_settings(), app.settings_view(jsonb), app.tenant_settings_saved(jsonb),
  app.api_read_settings(), app.api_update_settings(jsonb, int)
  from public, anon, authenticated, service_role;
grant execute on function app.api_read_settings(), app.api_update_settings(jsonb, int) to authenticated;
