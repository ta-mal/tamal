-- #1664 (proposed, recommended default "cocina-agota", contract v0.145.0): the cook marks a dish
-- sold out ("agotado") from Cocina, and back, with no manager's PIN.
--
-- 1. A `pos.sold_out` permission: mark a dish sold out and back at the device's location. Held by
--    owner, admin, manager (every role that held `pos.void`) and kitchen; not by cashier, waiter
--    or support (a waiter still needs a manager's PIN, decision D4). A PIN session keeps it. A
--    pytest compares this table with the contract (packages/contracts/tests/test_role_permissions_db.py).
-- 2. app.pos_set_item_availability checks `pos.sold_out` in place of `pos.void`. The API has
--    already checked who the person is: a manager's PIN proof of this mark, or (#1664) the cook's
--    own PIN session on this device, still inside its window by the server's clock. Nothing else
--    changes: the clock rule, the audit row (it names the person in `authorized_by`, the device and
--    the mark's clock) and the refusals are as in 20261220100000_pos_item_availability.sql.

create or replace function app.role_permissions(role_name text) returns text[]
language sql immutable set search_path = ''
as $$
  with all_perms(perms) as (select array[
    'pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'pos.reopen', 'pos.shift', 'pos.cash_movement',
    'pos.kitchen', 'pos.sold_out',
    'catalog.read', 'catalog.write', 'staff.manage', 'devices.manage', 'settings.manage',
    'inventory.read', 'inventory.write', 'inventory.count', 'inventory.waste',
    'purchasing.read', 'purchasing.write', 'costing.read', 'finance.read', 'finance.write',
    'reports.read', 'sales.review', 'alerts.read'])
  select case role_name
    when 'owner' then perms
    when 'admin' then perms
    -- a manager runs the floor and the storeroom but does not see profit or change settings
    when 'manager' then (select array_agg(p order by o) from unnest(perms) with ordinality u(p, o)
                         where p not in ('finance.read', 'finance.write', 'settings.manage'))
    when 'cashier' then array['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'pos.kitchen', 'catalog.read', 'inventory.waste']
    when 'waiter' then array['pos.sell', 'pos.kitchen', 'catalog.read']
    when 'kitchen' then array['pos.kitchen', 'pos.sold_out', 'catalog.read', 'inventory.read', 'inventory.count', 'inventory.waste']
    when 'support' then array['catalog.read', 'inventory.read', 'purchasing.read', 'costing.read', 'reports.read', 'alerts.read']
    else '{}'::text[]
  end
  from all_perms
$$;

create or replace function app.pos_set_item_availability(
  p_device_id uuid, p_item_id uuid, p_available boolean, p_changed_at timestamptz,
  p_authorized_by uuid,
  out is_available boolean, out changed_at timestamptz, out applied boolean
)
language plpgsql security definer set search_path = ''
as $$
declare
  t uuid;
  loc uuid;
  held public.menu_item_location;
  at_ timestamptz;
  was boolean;
begin
  select d.tenant_id, d.location_id into t, loc from app.pos_push_device(p_device_id) d;
  if not exists (
    select 1 from public.staff s
    where s.tenant_id = t and s.id = p_authorized_by and s.is_active and s.pos_role is not null
      and 'pos.sold_out' = any (app.role_permissions(s.pos_role::text))
      and exists (select 1 from public.staff_location sl
                  where sl.tenant_id = t and sl.staff_id = s.id and sl.location_id = loc)
  ) then
    raise exception 'staff % may not mark a dish at this location', p_authorized_by using errcode = '42501';
  end if;
  perform 1 from public.menu_item i
  where i.tenant_id = t and i.id = p_item_id and i.is_active and i.kind <> 'modifier'
    and (i.location_id is null or i.location_id = loc)
  for no key update;
  if not found then
    raise exception 'menu item % is not sold at this location', p_item_id using errcode = 'P0002';
  end if;

  -- A clock ahead of the server's is refused, never moved: a proof for a far date would
  -- otherwise be held at "now + 5 minutes" on every resend and beat each later mark.
  if p_changed_at > now() + interval '5 minutes' then
    raise exception 'changed_at % is ahead of the server clock', p_changed_at using errcode = '22023';
  end if;
  at_ := p_changed_at;
  select * into held from public.menu_item_location l
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc
  for update;
  was := coalesce(held.is_available, true);
  -- The rule of tamal_pos_core.availability.mark_stands: the latest clock stands, and at an equal
  -- clock sold out wins (the vectors of packages/api-contracts/vectors/item_availability.json).
  if held.availability_changed_at is not null
     and (at_ < held.availability_changed_at
          or (at_ = held.availability_changed_at and p_available and not was)) then
    is_available := was;
    changed_at := held.availability_changed_at;
    applied := false;
    return;
  end if;
  if held.availability_changed_at = at_ and was = p_available then
    is_available := was; -- sent twice: nothing to write, so no new version in every device's pull
    changed_at := at_;
    applied := true;
    return;
  end if;

  -- The trigger stamps a change of the value at the server's clock; the second write puts the
  -- device's own clock over it (the value is unchanged then, so nothing stamps it again).
  insert into public.menu_item_location (tenant_id, location_id, menu_item_id, is_available)
  values (t, loc, p_item_id, p_available)
  on conflict (tenant_id, menu_item_id, location_id)
    do update set is_available = excluded.is_available;
  update public.menu_item_location l set availability_changed_at = at_
  where l.tenant_id = t and l.menu_item_id = p_item_id and l.location_id = loc;

  if was is distinct from p_available then
    insert into public.audit_log (tenant_id, actor_kind, channel, action, entity_type, entity_id, before, after)
    values (t, 'system', 'pos', 'menu_item.availability_set', 'menu_item', p_item_id,
            jsonb_build_object('location_id', loc, 'is_available', was,
                               'changed_at', held.availability_changed_at),
            jsonb_build_object('location_id', loc, 'is_available', p_available, 'changed_at', at_,
                               'authorized_by', p_authorized_by, 'device_id', p_device_id));
  end if;
  is_available := p_available;
  changed_at := at_;
  applied := true;
end
$$;

revoke all on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid) from public;
grant execute on function app.pos_set_item_availability(uuid, uuid, boolean, timestamptz, uuid) to service_role;
