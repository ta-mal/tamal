-- TM-2223: the back office creates, changes and archives suppliers on the real API (`/v1/suppliers`).
--
-- Three definers that check the caller with app.finance_actor('purchasing.write'), as the purchases do (an account
-- session, in its claims and its membership, else 42501 = 403), under the tenant's inventory lock.
--
-- Two active suppliers do not share a name, whatever its capitals, accents or spaces (app.invoice_text_key), else 23505 =
-- 409. It is a rule of these functions and not a unique index: invoices make suppliers by RFC, so two companies with one
-- name already exist and may come again, and an index would stop this migration or an invoice. The lock is the one
-- app.confirm_purchase inserts suppliers under, so of two at once the second sees the first. It is checked when a name is
-- taken (created, changed to another, or back from the archive), so one already repeated can still be edited.
--
-- Archiving stops nothing: purchases, orders, expenses and ingredients keep the supplier, and its next invoice is still its own.
--
-- Each change writes one audit row; the same values again write none. The RFC, the contact, the phone and the notes are
-- in it as `true` (there is one), never their text.

-- The contract's delivery days are any of the seven; the check was the one of a location's closed days (at most six).
alter table public.supplier
  drop constraint supplier_delivery_days_iso,
  add constraint supplier_delivery_days_iso check (app.is_closed_weekdays(delivery_days) or delivery_days = '{1,2,3,4,5,6,7}');

-- As 20261213090000_ingredient_writes.sql, but one that is not the tenant's is P0002 = 404 (DETAIL: what was not found);
-- an archived one is still 22023.
create or replace function app.inv_check_supplier(p_tenant uuid, p_supplier uuid) returns void
language plpgsql stable security definer set search_path = ''
as $$
declare
  active boolean;
begin
  if p_supplier is null then
    return;
  end if;
  select s.is_active into active from public.supplier s where s.tenant_id = p_tenant and s.id = p_supplier;
  if not found then
    raise exception 'supplier % not found', p_supplier using errcode = 'P0002', detail = 'supplier';
  end if;
  if not active then
    raise exception 'the supplier is archived' using errcode = '22023', detail = 'default_supplier_id';
  end if;
end
$$;

-- The document's fields over `p_cur`, checked. The contract's SupplierCreate and SupplierUpdate.
create function app.supplier_doc(p_cur jsonb, p_values jsonb) returns jsonb
language plpgsql immutable set search_path = ''
as $$
declare
  doc jsonb := p_cur;
  key text;
begin
  for key in select jsonb_object_keys(p_values) loop
    if not p_cur ? key then
      raise exception 'field % is not changed here', key using errcode = '22023', detail = key;
    end if;
    doc := doc || jsonb_build_object(key, case key
      when 'name' then to_jsonb(app.floor_name(p_values, key, 120))
      when 'rfc' then to_jsonb(app.inv_text(p_values, key, 13))
      when 'contact_name' then to_jsonb(app.inv_text(p_values, key, 120))
      when 'phone' then to_jsonb(app.inv_text(p_values, key, 40))
      when 'notes' then to_jsonb(app.inv_text(p_values, key, 500))
      when 'kind' then to_jsonb((p_values ->> key)::app.supplier_kind)
      when 'is_active' then to_jsonb((p_values ->> key)::boolean)
      when 'delivery_days' then to_jsonb(array(
        select distinct d.value::smallint from jsonb_array_elements_text(p_values -> key) d order by 1))
    end);
  end loop;
  return doc;
end
$$;

create function app.supplier_audit(p_doc jsonb) returns jsonb
language sql immutable set search_path = ''
as $$
  select jsonb_object_agg(k, case when k in ('rfc', 'contact_name', 'phone', 'notes') and v <> 'null' then 'true' else v end)
  from jsonb_each(p_doc) e(k, v)
$$;

-- 23505 when another active supplier has this name. The caller holds the inventory lock.
create function app.supplier_check_name(p_tenant uuid, p_id uuid, p_name text) returns void
language plpgsql stable security definer set search_path = ''
as $$
begin
  if exists (select 1 from public.supplier s
             where s.tenant_id = p_tenant and s.is_active and s.id is distinct from p_id
               and app.invoice_text_key(s.name) = app.invoice_text_key(p_name)) then
    raise exception 'another active supplier has this name' using errcode = '23505',
      hint = 'Ya hay un proveedor con ese nombre. Elígelo de la lista o usa otro nombre.';
  end if;
end
$$;

-- POST /v1/suppliers. One audit row `supplier.created`.
create function app.create_supplier(p_values jsonb, p_request_id text default null, out id uuid)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  doc jsonb;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  doc := app.supplier_doc('{"name": null, "kind": "other", "rfc": null, "contact_name": null, "phone": null, "delivery_days": [],
                            "notes": null, "is_active": true}', p_values);
  perform app.supplier_check_name(w.tenant_id, null, doc ->> 'name');
  insert into public.supplier (tenant_id, name, kind, rfc, contact_name, phone, delivery_days, notes)
  values (w.tenant_id, doc ->> 'name', (doc ->> 'kind')::app.supplier_kind, doc ->> 'rfc', doc ->> 'contact_name', doc ->> 'phone',
          array(select d.value::smallint from jsonb_array_elements_text(doc -> 'delivery_days') d order by 1), doc ->> 'notes')
  returning supplier.id into id;
  perform app.api_audit('supplier.created', 'supplier', id, null, app.supplier_audit(doc), p_request_id);
end
$$;

-- PATCH /v1/suppliers/{id}. `outcome` 'stale', 'same' (no write, no audit row) or 'changed' (one row `supplier.updated`).
create function app.update_supplier(
  p_id uuid, p_changes jsonb, p_version int, p_request_id text default null,
  out outcome text, out version int
)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
  s public.supplier;
  cur jsonb;
  nw jsonb;
  d record;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  select * into s from public.supplier x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'supplier % not found', p_id using errcode = 'P0002';
  end if;
  version := s.version;
  if p_version is not null and p_version <> s.version then
    outcome := 'stale';
    return;
  end if;
  cur := jsonb_build_object('name', s.name, 'kind', s.kind, 'rfc', s.rfc, 'contact_name', s.contact_name, 'phone', s.phone,
                            'delivery_days', s.delivery_days, 'notes', s.notes, 'is_active', s.is_active);
  nw := app.supplier_doc(cur, p_changes);
  d := app.floor_diff(cur, nw);
  if d.now_is = '{}' then
    outcome := 'same';
    return;
  end if;
  if (nw ->> 'is_active')::boolean
     and (not s.is_active or app.invoice_text_key(nw ->> 'name') <> app.invoice_text_key(s.name)) then
    perform app.supplier_check_name(w.tenant_id, p_id, nw ->> 'name');
  end if;
  update public.supplier x
  set name = nw ->> 'name', kind = (nw ->> 'kind')::app.supplier_kind, rfc = nw ->> 'rfc', contact_name = nw ->> 'contact_name',
      phone = nw ->> 'phone', notes = nw ->> 'notes', is_active = (nw ->> 'is_active')::boolean,
      delivery_days = array(select e.value::smallint from jsonb_array_elements_text(nw -> 'delivery_days') e order by 1)
  where x.tenant_id = w.tenant_id and x.id = p_id
  returning x.version into version;
  perform app.api_audit('supplier.updated', 'supplier', p_id, app.supplier_audit(d.was), app.supplier_audit(d.now_is), p_request_id);
  outcome := 'changed';
end
$$;

-- DELETE /v1/suppliers/{id}: archive. `changed` false when already archived (no audit row).
create function app.archive_supplier(p_id uuid, p_request_id text default null, out changed boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  w record;
begin
  w := app.finance_actor('purchasing.write');
  perform app.inventory_lock(w.tenant_id);
  select x.is_active into changed from public.supplier x where x.tenant_id = w.tenant_id and x.id = p_id for update;
  if not found then
    raise exception 'supplier % not found', p_id using errcode = 'P0002';
  end if;
  if not changed then
    return;
  end if;
  update public.supplier x set is_active = false where x.tenant_id = w.tenant_id and x.id = p_id;
  perform app.api_audit('supplier.archived', 'supplier', p_id,
                        jsonb_build_object('is_active', true), jsonb_build_object('is_active', false), p_request_id);
end
$$;

revoke all on function
  app.supplier_doc(jsonb, jsonb), app.supplier_audit(jsonb), app.supplier_check_name(uuid, uuid, text)
  from public, anon, authenticated, service_role;
revoke all on function
  app.create_supplier(jsonb, text), app.update_supplier(uuid, jsonb, int, text), app.archive_supplier(uuid, text)
  from public, anon, service_role;
grant execute on function
  app.create_supplier(jsonb, text), app.update_supplier(uuid, jsonb, int, text), app.archive_supplier(uuid, text)
  to authenticated;
