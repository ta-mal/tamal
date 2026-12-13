-- TM-555 (from the review of #553): what choosing a modifier option does to the recipe is costing data.
--
-- modifier_option_effect ("+30 ml of oat milk", "-1 tortilla") was made in 20261202100000_pos_tables.sql
-- with app.finish_table(..., 'tenant') and no permission, so any member of the tenant could read the
-- recipe quantities by reading the table directly (REST, as `authenticated`), a cashier or a waiter
-- included, although the API returns them only to a caller with costing.read
-- (apps/api/src/mermia_api/v1/menu_modifier_groups.py). Its select policy now asks for costing.read too,
-- like recipe and recipe_line (20261202100200_main_tables_by_role.sql).
--
-- Who still reads it: owner, admin, manager and support (they hold costing.read), so the back office's
-- reads do not change. Cashier, waiter and kitchen, by account or by PIN, and a claim without app_role
-- read nothing. Writes are unchanged: they go through the definers of
-- 20261212140000_modifier_group_writes.sql, which do not read through this policy, and the POS
-- snapshot never sends effects (`pos/documents.py`).

select app.require_permission('public.modifier_option_effect', 'costing.read');
