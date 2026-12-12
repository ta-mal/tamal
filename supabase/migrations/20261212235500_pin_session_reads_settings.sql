-- TM-590: a PIN session reads the restaurant's settings.
--
-- A PIN session's token (contract section 5.7) reaches the back office's reads with claims that name a
-- tenant and no account (`app_user_id` is absent), so `app.api_caller()` refuses it and
-- `GET /v1/settings` answered 500. Reading the settings needs only the claims' tenant; the route already
-- checks `catalog.read`. app.api_read_settings now reads `app.current_tenant_id()` and refuses a request
-- with no tenant as before (42501). Same output; grants are kept (`create or replace`).

create or replace function app.api_read_settings(out settings jsonb, out version int, out saved boolean)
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
end
$$;
