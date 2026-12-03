-- TM-265 (security review of the landing branch): main's tables check the role's permission too.
--
-- 20261202100100_pos_tables.sql added the role-to-permission table (app.role_permissions) and
-- app.require_permission, but used them only on the POS tables. Main's tables kept their tenant
-- and location filter alone, so a cashier, waiter or kitchen login (account or PIN session) that
-- tamal_contracts.permissions denies costing.read, reports.read and purchasing.read could still
-- read ingredient prices, recipes, dish costs, purchases, sales, payments and, with all
-- locations, the pending changes and the audit log.
--
-- Each readable table of costs, sales, purchases, alerts, imports, changes and audit now asks for
-- the permission that covers it. Owner, admin, manager and support hold all five, so their reads
-- (and the read RPCs, which run as the member: security invoker) do not change; cashier, waiter
-- and kitchen hold none of them except the kitchen's inventory.read. Like the POS tables, a claim
-- without app_role reads nothing (fail-closed); the backend issues app_role with tenant_id and
-- location_ids (09-architecture D8). import_issue (class LP) reads its batch through
-- import_batch's policy, so it follows reports.read with no policy of its own.
--
-- Left without a permission, as every role holds catalog.read or the POS reads them: tenant,
-- location, the menu tables, the floor (dining areas, tables, stations) and staff.

-- purchases and suppliers
select app.require_permission('public.supplier', 'purchasing.read');
select app.require_permission('public.ingredient_alias', 'purchasing.read');
select app.require_permission('public.purchase_doc', 'purchasing.read');
select app.require_permission('public.purchase_line', 'purchasing.read');

-- the storeroom: what an ingredient is and how its units convert (the kitchen counts stock)
select app.require_permission('public.ingredient', 'inventory.read');
select app.require_permission('public.unit_conversion', 'inventory.read');

-- costs and margins
select app.require_permission('public.ingredient_price', 'costing.read');
select app.require_permission('public.recipe', 'costing.read');
select app.require_permission('public.recipe_line', 'costing.read');
select app.require_permission('public.dish_cost_snapshot', 'costing.read');
select app.require_permission('public.price_suggestion', 'costing.read');

-- margin and cost alerts
select app.require_permission('public.alert', 'alerts.read');

-- sales, payments and the numbers built from them
select app.require_permission('public.sale_ticket', 'reports.read');
select app.require_permission('public.sale_line', 'reports.read');
select app.require_permission('public.payment', 'reports.read');
select app.require_permission('public.item_sales_agg', 'reports.read');
select app.require_permission('public.daily_sales_agg', 'reports.read');
select app.require_permission('public.daily_location_metrics', 'reports.read');

-- where the data came from (import_issue follows import_batch)
select app.require_permission('public.import_batch', 'reports.read');
select app.require_permission('public.source', 'reports.read');

-- pending changes and the audit log (class F: all-locations members only, as before)
select app.require_permission('public.pending_change', 'reports.read');
select app.require_permission('public.audit_log', 'reports.read');

-- Open items for the real POS endpoints, about earlier migrations of this branch (kept here so
-- those files are not edited):
-- TODO: app.pairing_wait (20261202100500_pos_contract_v0_4.sql:174-196): the global 200-wrong-codes-in-10-minutes cap lets anyone block pairing for every tenant, and the global count is not locked against parallel requests.
-- TODO: staff_location_pin_key (20261202100100_pos_tables.sql:314): a PIN collision tells the PIN setter a colleague's PIN; limit and log collisions.
-- TODO: pos_device (20261202100100_pos_tables.sql:353) and verifier_key_salt (20261202100500_pos_contract_v0_4.sql:127-137): pairing must refuse a device id already paired to another tenant or location.
