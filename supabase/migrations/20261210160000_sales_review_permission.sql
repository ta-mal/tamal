-- TM-344 (#344): a `sales.review` permission for clearing a held sale, acknowledging a
-- merged-away order and setting a location's Tamal start date (contract 5.9, v0.14).
--
-- tamal_contracts.permissions gives it to owner, admin and manager (a manager holds every
-- permission but the three the contract takes away) and not to support or the POS roles. A PIN
-- session never holds it: the database records an account user, and a PIN is typed where others
-- watch. A pytest compares both functions with the contract
-- (packages/contracts/tests/test_role_permissions_db.py).
--
-- No policy uses the permission: the writes go through app.pos_sales_* functions that check the
-- role and the location themselves. This keeps the database's table equal to the contract's.

create or replace function app.role_permissions(role_name text) returns text[]
language sql immutable set search_path = ''
as $$
  with all_perms(perms) as (select array[
    'pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'pos.reopen', 'pos.shift', 'pos.cash_movement',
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
    when 'cashier' then array['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'catalog.read', 'inventory.waste']
    when 'waiter' then array['pos.sell', 'catalog.read']
    when 'kitchen' then array['catalog.read', 'inventory.read', 'inventory.count', 'inventory.waste']
    when 'support' then array['catalog.read', 'inventory.read', 'purchasing.read', 'costing.read', 'reports.read', 'alerts.read']
    else '{}'::text[]
  end
  from all_perms
$$;

create or replace function app.pin_session_excluded_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write',
               'sales.review']
$$;
