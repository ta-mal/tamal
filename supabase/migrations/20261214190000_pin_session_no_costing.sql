-- TM-643 (#643, proposed): a PIN session never reads what dishes cost (contract v0.30).
--
-- A PIN session's token lasts 10 minutes on a shared tablet, so whoever stands there could read
-- dish costs and margins. `costing.read` joins the permissions a PIN never opens
-- (tamal_contracts.permissions.PIN_SESSION_EXCLUDED_PERMISSIONS; a pytest compares the two,
-- packages/contracts/tests/test_role_permissions_db.py). `app.has_permission` then withholds it
-- from a token whose `session` claim is not 'account', so every reader that asks for it follows:
-- the costing tables' row-level security (`app.require_permission`: prices, recipes, dish costs,
-- the stock ledger, waste and batch costs), `app.read_forbidden` in the read RPCs and the cost
-- columns read through a left join, which come back null. A person's own account keeps it.

create or replace function app.pin_session_excluded_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write',
               'sales.review', 'costing.read']
$$;
