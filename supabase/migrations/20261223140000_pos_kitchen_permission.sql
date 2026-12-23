-- TM-1441 (proposed, contract v0.80): a `pos.kitchen` permission for the Cocina screen.
--
-- A cook signs in with their own PIN and sees the tickets and taps "Listo" / "Deshacer" (a
-- `kitchen_ready` order event). Held by owner, admin, manager, cashier, waiter and kitchen, not by
-- support. The kitchen role still holds no `pos.sell`: a cook's PIN takes no order. A PIN session
-- keeps it (it is not one of the permissions that need an account). A pytest compares this table
-- with the contract (packages/contracts/tests/test_role_permissions_db.py).

create or replace function app.role_permissions(role_name text) returns text[]
language sql immutable set search_path = ''
as $$
  with all_perms(perms) as (select array[
    'pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'pos.reopen', 'pos.shift', 'pos.cash_movement',
    'pos.kitchen',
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
    when 'kitchen' then array['pos.kitchen', 'catalog.read', 'inventory.read', 'inventory.count', 'inventory.waste']
    when 'support' then array['catalog.read', 'inventory.read', 'purchasing.read', 'costing.read', 'reports.read', 'alerts.read']
    else '{}'::text[]
  end
  from all_perms
$$;
