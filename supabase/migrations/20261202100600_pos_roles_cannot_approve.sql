-- TM-265 (Arturo's review of #243): the POS roles never approve a pending change.
-- 20261202100000_pos_enum_values.sql made cashier, waiter and kitchen valid membership roles, but
-- app.pending_change_denial only refused support, so a cashier given can_approve could confirm
-- price changes. Two guards:
--   1. pending_change_denial approves by an allow-list (owner, manager, admin). The body is the
--      one 20261202090000_audit_fixes.sql defined (payload.values, location by kind), with only
--      the role check added, so that audit fix stays in force.
--   2. membership refuses can_approve for the POS roles (mermia_api.admin.spec refuses it too).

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
  if m.role not in ('owner', 'manager', 'admin') then
    return 'role';  -- an allow-list: the POS roles (cashier, waiter, kitchen) and any later one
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

alter table public.membership
  add constraint membership_pos_roles_never_approve
  check (role not in ('cashier', 'waiter', 'kitchen') or can_approve = '{}');
