-- TM-152: a restaurant's locations are created and changed from the API (`POST /v1/locations`,
-- `PATCH /v1/locations/{id}`) and from the onboarding script (mermia_api.admin).
--
-- 1. app.insert_location: the one place a location row is made. The script (as postgres) and
--    the API's definer below both call it; no client role can.
-- 2. app.settings_writer: who may change settings (an account session with `settings.manage`),
--    checked against the membership as well as the claims. Its tenant is the one in the claims.
-- 3. app.api_create_location / app.api_update_location: what the API calls as `authenticated`.
--    Additive: no table, grant or policy changes (`location` stays read-only to clients).

create function app.insert_location(p_tenant_id uuid, p_values jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
declare
  new_id uuid;
begin
  insert into public.location (tenant_id, name, timezone, address, sr_version, sr_edition,
                               business_day_cutoff, closed_weekdays, receipt)
  values (p_tenant_id, p_values ->> 'name', p_values ->> 'timezone', p_values ->> 'address',
          p_values ->> 'sr_version', p_values ->> 'sr_edition',
          coalesce((p_values ->> 'business_day_cutoff')::time, '05:00'),
          array(select jsonb_array_elements_text(p_values -> 'closed_weekdays'))::smallint[],
          coalesce(p_values -> 'receipt', '{}'))
  returning location.id into new_id;
  return new_id;
end
$$;

-- Returns the claims' tenant (a plain uuid: a function with one OUT parameter is not a record).
create function app.settings_writer() returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or not app.has_permission('settings.manage') then
    raise exception 'settings.manage on an account session is needed to change locations' using errcode = '42501';
  end if;
  if not exists (select 1 from public.membership m
                 where m.tenant_id = c.tenant_id and m.user_id = c.user_id
                   and 'settings.manage' = any (app.role_permissions(m.role::text))) then
    raise exception 'user % may not change settings', c.user_id using errcode = '42501';
  end if;
  return c.tenant_id;
end
$$;

create function app.api_create_location(p_values jsonb) returns uuid
language plpgsql security definer set search_path = ''
as $$
begin
  return app.insert_location(app.settings_writer(), p_values);
end
$$;

-- outcome: 'updated', 'unchanged' (the same values again write nothing and keep the version) or
-- 'stale' (p_version is not the location's). old_values and new_values hold the contract's columns.
create function app.api_update_location(
  p_id uuid, p_changes jsonb, p_version int,
  out outcome text, out old_values jsonb, out new_values jsonb, out new_version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w uuid;
  loc public.location;
begin
  w := app.settings_writer();
  select * into loc from public.location l
  where l.tenant_id = w and l.id = p_id and app.can_see_location(l.id)
  for no key update;
  if not found then
    raise exception 'location % not found', p_id using errcode = 'P0002';
  end if;
  new_version := loc.version;
  if p_version is not null and p_version <> loc.version then
    outcome := 'stale';
    return;
  end if;
  old_values := jsonb_build_object(
    'name', loc.name, 'timezone', loc.timezone, 'address', loc.address,
    'business_day_cutoff', loc.business_day_cutoff, 'closed_weekdays', to_jsonb(loc.closed_weekdays),
    'receipt', jsonb_strip_nulls(loc.receipt));  -- {} and all-null mean the same
  new_values := old_values || coalesce((
    select jsonb_object_agg(e.key, e.value) from jsonb_each(p_changes) e
    where e.key in ('name', 'timezone', 'address', 'business_day_cutoff', 'closed_weekdays', 'receipt')), '{}');
  new_values := jsonb_set(new_values, '{receipt}', jsonb_strip_nulls(new_values -> 'receipt'));
  if new_values = old_values then
    outcome := 'unchanged';
    return;
  end if;
  update public.location l set
    name = new_values ->> 'name', timezone = new_values ->> 'timezone', address = new_values ->> 'address',
    business_day_cutoff = (new_values ->> 'business_day_cutoff')::time,
    closed_weekdays = array(select jsonb_array_elements_text(new_values -> 'closed_weekdays'))::smallint[],
    receipt = new_values -> 'receipt'
  where l.id = p_id
  returning l.version into new_version;
  outcome := 'updated';
end
$$;

revoke all on function app.insert_location(uuid, jsonb), app.settings_writer(),
  app.api_create_location(jsonb), app.api_update_location(uuid, jsonb, int)
  from public, anon, authenticated, service_role;
grant execute on function app.api_create_location(jsonb), app.api_update_location(uuid, jsonb, int)
  to authenticated;
