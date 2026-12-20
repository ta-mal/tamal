-- TM-1116: a photo or a document the app uploads (`POST /v1/files`, `GET /v1/files/{id}`): a receipt on an expense now, a
-- purchase photo, a CFDI or a waste photo later.
--
-- The bytes live in the private Storage bucket `raw-files` under `<tenant_id>/<sha256>`; `public.raw_file` (class X: no client
-- reads it) is the row that says whose it is. `purpose` says what it is for; a file that came in another way (the WhatsApp
-- ingestion) has none, and the API does not show it. The same bytes twice in a tenant are one row (unique tenant_id, sha256).
--
--   app.store_file(sha256, mime, size, purpose): for an ACCOUNT session whose role holds the permission the purpose needs
--     (finance.write, purchasing.write, inventory.waste; checked against the membership; else 42501 = 403), stores the row at
--     `<tenant_id>/<sha256>`, or returns the one the tenant already has for those bytes. A file with no purpose (WhatsApp) takes
--     this one and this path; one stored for ANOTHER purpose is 23505 (the API answers 409, never its id).
--   app.read_file(id): the tenant's file with a purpose, else nothing (404, also for another tenant's id). No permission
--     here: it depends on the purpose, which the API reads from the row.
-- The functions are definers because the table is not readable by `authenticated`: the tenant comes from the caller's claims.
-- The bucket itself is local config (`supabase/config.toml`), never created by a migration: production's is made by hand.

-- purpose_not_blank is the repo's blank-text rule (app.add_text_checks, as backfill_attempts.last_error)
alter table public.raw_file
  add column purpose text check (purpose in ('purchase_photo', 'purchase_cfdi', 'expense_receipt', 'waste_photo')),
  add constraint purpose_not_blank check (purpose is null or purpose ~ '[^\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]');

create function app.file_actor(p_permission text) returns uuid
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
  member_role text;
begin
  c := app.api_caller();
  if (auth.jwt() ->> 'session') is distinct from 'account' or p_permission is null or not app.has_permission(p_permission) then
    raise exception '% on an account session is needed for this file', p_permission using errcode = '42501';
  end if;
  select m.role::text into member_role from public.membership m where m.tenant_id = c.tenant_id and m.user_id = c.user_id;
  if not found or not p_permission = any (app.role_permissions(member_role)) then
    raise exception 'user % may not use this file', c.user_id using errcode = '42501';
  end if;
  return c.tenant_id;
end
$$;

create function app.store_file(p_sha256 text, p_mime text, p_size bigint, p_purpose text)
returns setof public.raw_file
language plpgsql security definer set search_path = ''
as $$
declare
  -- what the purpose needs (mirrors files.ACCESS in apps/api): an unknown purpose has no permission, so 42501
  t uuid := app.file_actor(case p_purpose
    when 'expense_receipt' then 'finance.write'
    when 'purchase_photo' then 'purchasing.write'
    when 'purchase_cfdi' then 'purchasing.write'
    when 'waste_photo' then 'inventory.waste' end);
  c record;
  have public.raw_file;
  path constant text := t::text || '/' || p_sha256;
begin
  c := app.api_caller();
  insert into public.raw_file (tenant_id, storage_path, sha256, mime, size, received_via, sender_user_id, purpose)
  values (t, path, p_sha256, p_mime, p_size, 'api', c.user_id, p_purpose)
  on conflict on constraint raw_file_tenant_id_sha256_key do nothing;
  select * into have from public.raw_file f where f.tenant_id = t and f.sha256 = p_sha256;
  if have.purpose is null then  -- a file that came by WhatsApp, now used by the app
    update public.raw_file f set purpose = p_purpose, storage_path = path, mime = p_mime, size = p_size where f.id = have.id;
  elsif have.purpose <> p_purpose then  -- 23505: the API answers 409 and never the other row's id
    raise exception 'these bytes are already stored for another purpose' using errcode = '23505';
  end if;
  return query select * from public.raw_file f where f.id = have.id;
end
$$;

create function app.read_file(p_id uuid) returns setof public.raw_file
language plpgsql stable security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  return query select * from public.raw_file f where f.tenant_id = c.tenant_id and f.id = p_id and f.purpose is not null;
end
$$;

revoke all on function app.file_actor(text) from public, anon, authenticated, service_role;
revoke all on function app.store_file(text, text, bigint, text), app.read_file(uuid)
  from public, anon, service_role;
grant execute on function app.store_file(text, text, bigint, text), app.read_file(uuid) to authenticated;
