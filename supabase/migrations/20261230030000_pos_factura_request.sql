-- #1904 (proposed, "nota-factura", contract v0.258.0): a guest asks for a factura at the table.
--
-- The waiter types the guest's RFC and email on the tablet; the tablet saves the request offline
-- and sends it (`PUT /v1/pos/factura-requests/{id}`, the device's token). A manager (`pos.reopen`)
-- reads the pending ones in Caja and marks each done after making the factura outside Tamal.
--
-- 1. public.pos_factura_request: added by the device's own id, first write wins. The server never
--    refuses a well-formed request, so there is no foreign key to the order (it may arrive later)
--    and the flags (a bad RFC, email or postal code, an order the server does not know) are stored,
--    never refused. Only `pos.reopen` reads it (an owner, an admin or a manager, by account or
--    PIN session). The two functions below are the only writers the product has; `service_role`
--    still holds the table grants, like every POS table (revoke_rest test), so this is by
--    convention for the backend, not enforced against it. `anon` and `authenticated` cannot write.
-- TODO: retention: the RFC and email stay after a request is done; there is no purge rule yet
-- (docs/decisions/pos-sync.md, #1904 entry, "Not in this version").
-- 2. app.pos_add_factura_request: the one write from a device, called by the backend. Insert, or
--    nothing when the id is held; answers whether it was applied and the flags that stand.
-- 3. app.set_factura_request_done: the backend has checked the manager's PIN session; this checks
--    what the database knows: the device is paired, the request is of its location, and the person
--    still works there and holds `pos.reopen`. Done once; an audit row with no personal data.
--
-- The RFC, email, name, postal code and regime are personal data: the audit row carries none of
-- them, and nothing here raises an exception that names one. A CHECK violation would write the
-- failing row (with the RFC) into Postgres' own server log; the contract's lengths match the
-- table's, so only a bug reaches it.

create table public.pos_factura_request (
  id uuid primary key,
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  device_id uuid not null,
  order_id uuid not null,
  check_id uuid,
  rfc text not null check (char_length(rfc) between 1 and 20),
  email text not null check (char_length(email) between 1 and 254),
  name text check (char_length(name) <= 254),
  postal_code text check (char_length(postal_code) <= 10),
  tax_regime text check (char_length(tax_regime) <= 10),
  flags text[] not null default '{}',
  requested_at timestamptz not null,
  requested_by uuid,
  done_at timestamptz,
  done_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_factura_request_flags_known check (
    flags <@ array['rfc_invalid', 'email_invalid', 'postal_code_invalid', 'order_unknown']),
  constraint pos_factura_request_done_by check ((done_at is null) = (done_by is null)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
-- The list is `order by requested_at, id` per location, pending (the Caja row) or done.
create index pos_factura_request_pending_idx
  on public.pos_factura_request (tenant_id, location_id, requested_at, id) where done_at is null;
create index pos_factura_request_done_idx
  on public.pos_factura_request (tenant_id, location_id, requested_at, id)
  where done_at is not null;
select app.tag('public.pos_factura_request', 'values=tamal_contracts.factura.FacturaFlag', array['flags']);
select app.finish_table('public.pos_factura_request', 'location', 'location_id');
select app.require_permission('public.pos_factura_request', 'pos.reopen');
-- Written through the functions below; the backend reads it for the joined names and totals (the
-- manager's list itself is read as the person, so row-level security applies). As every POS table:
-- no TRUNCATE and no TRIGGER for the backend (supabase/tests/52_pos_revoke_rest.test.sql).
revoke truncate, trigger on public.pos_factura_request from service_role;

-- 2. A device saves a request ---------------------------------------------------------------------
-- p_flags are the ones the backend computed from the text (`tamal_contracts.factura`); the order is
-- known here, so `order_unknown` is added by the database. An id the server holds is `unchanged`
-- and nothing is rewritten, whoever sends it (the first write wins), with the flags that stand.
create function app.pos_add_factura_request(
  p_device_id uuid, p_id uuid, p_order_id uuid, p_check_id uuid, p_rfc text, p_email text,
  p_name text, p_postal_code text, p_tax_regime text, p_flags text[], p_requested_at timestamptz,
  p_requested_by uuid,
  out applied boolean, out flags text[]
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  held public.pos_factura_request;
  f text[] := coalesce(p_flags, '{}');
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (select 1 from public.pos_order o
                 where o.tenant_id = t and o.location_id = loc and o.id = p_order_id) then
    f := array_append(f, 'order_unknown');
  end if;
  insert into public.pos_factura_request (id, tenant_id, location_id, device_id, order_id, check_id,
    rfc, email, name, postal_code, tax_regime, flags, requested_at, requested_by)
  values (p_id, t, loc, p_device_id, p_order_id, p_check_id, p_rfc, p_email, p_name, p_postal_code,
    p_tax_regime, f, p_requested_at,
    (select s.id from public.staff s where s.tenant_id = t and s.id = p_requested_by))
  on conflict (id) do nothing;
  if found then
    applied := true;
    flags := f;
    return;
  end if;
  select * into held from public.pos_factura_request r where r.id = p_id;
  if held.tenant_id is distinct from t or held.location_id is distinct from loc then
    -- the id is another place's: nothing of it is read or said
    raise exception 'factura request id is taken' using errcode = '23505';
  end if;
  applied := false;
  flags := held.flags;
end
$$;

-- 3. A manager marks one done ---------------------------------------------------------------------
create function app.set_factura_request_done(p_device_id uuid, p_id uuid, p_staff_id uuid)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  held public.pos_factura_request;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_staff_id and s.is_active and s.pos_role is not null
      and 'pos.reopen' = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not mark a factura request at this location', p_staff_id
      using errcode = '42501';
  end if;
  select * into held from public.pos_factura_request r
  where r.tenant_id = t and r.location_id = loc and r.id = p_id
  for update;
  if not found then
    raise exception 'factura request % is not at this location', p_id using errcode = 'P0002';
  end if;
  if held.done_at is not null then
    return false;
  end if;
  update public.pos_factura_request r set done_at = now(), done_by = p_staff_id where r.id = p_id;
  insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
  values (t, 'system', 'pos', 'factura_request.done', 'pos_factura_request', p_id,
          jsonb_build_object('status', 'pending'),
          jsonb_build_object('status', 'done', 'done_by', p_staff_id, 'device_id', p_device_id));
  return true;
end
$$;

revoke all on function app.pos_add_factura_request(uuid, uuid, uuid, uuid, text, text, text, text, text, text[], timestamptz, uuid),
  app.set_factura_request_done(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function app.pos_add_factura_request(uuid, uuid, uuid, uuid, text, text, text, text, text, text[], timestamptz, uuid),
  app.set_factura_request_done(uuid, uuid, uuid) to service_role;
