-- TM-148: what the /v1 API service needs from the database.
--
-- 1. One account belongs to one tenant (the API picks the tenant from the account; there is no
--    tenant picker yet).
-- 2. api_idempotency_key: the answer an Idempotency-Key of an account stands for (contract
--    section 2, Retries), kept 24 hours.
-- 3. Definer functions the API calls as `authenticated`, with the claims it set for the request.
--    They take the tenant and the account from those claims, never from an argument, so a call
--    cannot point a write at another tenant.

-- 1. One tenant per account -------------------------------------------------------------------
alter table public.membership add constraint membership_one_tenant_per_user unique (user_id);

-- 2. Idempotency keys -------------------------------------------------------------------------
create table public.api_idempotency_key (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  user_id uuid not null references public.app_user (id) on delete restrict,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  status smallint not null check (status between 200 and 299),
  response jsonb not null check (jsonb_typeof(response) = 'object'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '24 hours',
  unique (tenant_id, id),
  unique (tenant_id, user_id, key_hash)
);
create index api_idempotency_key_user_idx on public.api_idempotency_key (user_id);
select app.finish_table('public.api_idempotency_key', 'backend');

-- 3. Functions --------------------------------------------------------------------------------
-- The claims of the request: tenant and account. Refuses a call without both.
create function app.api_caller(out tenant_id uuid, out user_id uuid)
language plpgsql stable set search_path = ''
as $$
begin
  tenant_id := app.current_tenant_id();
  user_id := case
    when (auth.jwt() ->> 'app_user_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    then (auth.jwt() ->> 'app_user_id')::uuid
  end;
  if tenant_id is null or user_id is null then
    raise exception 'the request carries no tenant or account' using errcode = '42501';
  end if;
end
$$;

-- The answer a key stands for, while it is kept. Takes a lock on the key until the request
-- commits, so a second request with the same key waits for the first one's answer.
create function app.api_idempotency_find(p_key_hash text)
returns table (fingerprint text, status smallint, response text)
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  perform pg_advisory_xact_lock(hashtextextended(c.tenant_id::text || c.user_id::text || p_key_hash, 0));
  return query
    select k.fingerprint, k.status, k.response::text from public.api_idempotency_key k
    where k.tenant_id = c.tenant_id and k.user_id = c.user_id and k.key_hash = p_key_hash
      and k.expires_at > now();
end
$$;

-- Keeps a key with the answer it got. The account's expired keys go first, so a forgotten key
-- may be used again.
create function app.api_idempotency_keep(p_key_hash text, p_fingerprint text, p_status smallint, p_response jsonb)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  delete from public.api_idempotency_key k
  where k.tenant_id = c.tenant_id and k.user_id = c.user_id and k.expires_at <= now();
  insert into public.api_idempotency_key (tenant_id, user_id, key_hash, fingerprint, status, response)
  values (c.tenant_id, c.user_id, p_key_hash, p_fingerprint, p_status, p_response);
end
$$;

-- One audit row for a write the API made for the account of the request.
create function app.api_audit(
  p_action text, p_entity_type text, p_entity_id uuid, p_before jsonb, p_after jsonb, p_request_id text
)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  c record;
begin
  c := app.api_caller();
  insert into public.audit_log (tenant_id, actor_user_id, actor_kind, channel, action, entity_type,
                                entity_id, before, after, request_id)
  values (c.tenant_id, c.user_id, 'user', 'web', p_action, p_entity_type, p_entity_id,
          p_before, p_after, p_request_id);
end
$$;

revoke all on function
  app.api_caller(), app.api_idempotency_find(text),
  app.api_idempotency_keep(text, text, smallint, jsonb),
  app.api_audit(text, text, uuid, jsonb, jsonb, text)
  from public;
grant execute on function
  app.api_caller(), app.api_idempotency_find(text),
  app.api_idempotency_keep(text, text, smallint, jsonb),
  app.api_audit(text, text, uuid, jsonb, jsonb, text)
  to authenticated;
