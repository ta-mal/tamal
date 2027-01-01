-- Layer: all. Structure, privileges, helper grants (spec 7.1, 7.4, 10.4).
begin;
select * from no_plan();

-- helper functions and grants (foundations) --------------------------------
select is((select count(*) from pg_proc p where p.pronamespace = 'app'::regnamespace
           and (p.proacl is null or exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0))),
          0::bigint, 'no function in app is executable by PUBLIC');
select is((select count(*) from pg_proc p where p.pronamespace = 'app'::regnamespace and has_function_privilege('anon', p.oid, 'execute')),
          0::bigint, 'anon executes nothing in app');
select set_eq($$select p.proname::text from pg_proc p where p.pronamespace = 'app'::regnamespace and has_function_privilege('authenticated', p.oid, 'execute')$$,
              array['current_tenant_id', 'can_see_location', 'has_all_locations', 'has_location_list', 'location_scope_ids',
                    -- MR-17: the read RPCs run as the caller, so the caller runs their helpers
                    'business_today', 'resolve_period', 'previous_period', 'scope_locations', 'fmt_money', 'fmt_number',
                    'fmt_pct', 'figure', 'data_as_of', 'rpc_ok', 'rpc_error', 'flag', 'sales_totals', 'item_rows', 'metric_value',
                    -- MR-24: the remaining read RPCs, and the engine's read-only helpers for cost drivers
                    'food_cost_target', 'pct', 'money', 'confidence_flag', 'item_cost_rows', 'menu_price_on', 'cost_drivers',
                    'norm_name', 'price_text', 'paid_tickets', 'staff_names', 'breakdown_rows', 'cancellation_detail',
                    'discount_detail', 'price_of_record', 'recipe_of_record', 'recipe_cost',
                    'menu_price_row', 'net_ex_iva', 'live_ingredients', 'subject_item', 'cancellation_days', 'food_cost',
                    -- MR-98: the open days of each location and the missing ones
                    'open_location_days', 'missing_business_days',
                    -- MR-33: get_cost_alerts reads price moves through the shared jump rule
                    'cost_alert_settings', 'price_jumps',
                    -- TM-1236: the effective food-cost target of a dish (invoker; the readers and the evaluator call it)
                    'effective_food_cost_target', 'dish_food_cost_target', 'dish_breach_above',
                    -- TM-121: the role check of the policies that carry a permission
                    'has_permission', 'role_permissions',
                    -- TM-265: what a PIN session never holds
                    'pin_session_excluded_permissions',
                    -- TM-277: a read RPC refuses a token without the role it reads with
                    'read_forbidden',
                    -- TM-314: the days a move of the Tamal start date is re-counting (a definer that
                    -- checks the tenant), which the readers leave out, and their no_data answer
                    'sales_recounting_days', 'sales_no_data',
                    -- TM-394: the readers' `recounting` flag and the Spanish days it names
                    'sales_recounting_flag', 'fmt_days_es',
                    -- TM-403: the same for the previous period of get_sales_summary
                    'sales_recounting_words', 'sales_recounting_prior_flag',
                    -- TM-421: the pending days that have POS orders (a definer that checks the tenant)
                    'sales_recounting_pos_days',
                    -- TM-431: the pending days a re-count can change (POS orders or SR sales), and
                    -- get_data_status's flag over the days it lists
                    'sales_recounting_live_days', 'sales_recounting_status_flag',
                    -- #343: the held POS sales of an answer's days (a definer that checks the tenant)
                    'sales_held', 'with_held_sales',
                    -- TM-148: the API's audit and Idempotency-Key calls, scoped by the claims it sets
                    'api_caller', 'api_idempotency_find', 'api_idempotency_keep', 'api_audit',
                    -- TM-141: an account makes a pairing QR for a location in its scope
                    'create_pairing_code',
                    -- TM-159: an account un-pairs a device of a location in its scope
                    'revoke_device',
                    -- TM-513: an account renames a device of a location in its scope
                    'rename_device',
                    -- #462: an account sets a menu item's price-check marks in its scope
                    'set_menu_item_marks',
                    -- #463: an account creates, changes and archives menu items in its scope
                    'update_menu_item', 'create_menu_item', 'archive_menu_item',
                    -- TM-152: an account with settings.manage creates and changes locations
                    'api_create_location', 'api_update_location',
                    -- TM-305: the restaurant's settings, read and saved by an account
                    'api_read_settings', 'api_update_settings',
                    -- TM-154: an account creates, changes and archives menu categories in its scope
                    'create_menu_category', 'update_menu_category', 'archive_menu_category',
                    -- TM-155: an account creates, changes and archives modifier groups in its scope
                    'create_modifier_group', 'update_modifier_group', 'archive_modifier_group',
                    -- TM-156: an account creates, changes and archives areas, tables and stations in its scope
                    'create_dining_area', 'update_dining_area', 'archive_dining_area',
                    'create_dining_table', 'update_dining_table', 'archive_dining_table',
                    'create_prep_station', 'update_prep_station', 'archive_prep_station',
                    -- TM-157: an account with staff.manage reads, creates, changes and deactivates staff and sets PINs
                    'read_staff', 'create_staff', 'update_staff', 'archive_staff', 'set_staff_pin', 'staff_pin_attempt',
                    -- TM-179: an account with inventory.write creates, changes and archives ingredients and storage areas
                    'create_ingredient', 'update_ingredient', 'archive_ingredient',
                    'create_storage_area', 'update_storage_area', 'archive_storage_area',
                    -- TM-180: an account with inventory.write writes a recipe or a new version of one
                    'upsert_recipe',
                    -- TM-181: an account with inventory.write adjusts the stock; the cost today is read as the caller
                    'create_stock_adjustment', 'ingredient_cost',
                    -- TM-183: an account with inventory.write records a production batch of a sub-recipe
                    'create_production_batch',
                    -- TM-184: an account receives goods, records waste and counts in one step, and undoes each
                    'create_receipt', 'reverse_purchase', 'create_waste', 'undo_waste', 'create_quick_count', 'undo_stock_count',
                    -- TM-186: an account imports ingredients and recipes from a file, and undoes it
                    'ingredient_import_guard', 'import_ingredients', 'undo_ingredient_import',
                    -- TM-202: an account imports a supplier's invoice and confirms it; what cancelling changes, read as the caller
                    'import_purchase', 'confirm_purchase', 'purchase_cancel_preview',
                    -- TM-2069: an account orders, receives and cancels; what came and the status are read as the caller
                    'create_purchase_order', 'receive_purchase_order', 'cancel_purchase_order', 'replace_deliveries', 'link_invoice_order', 'split_delivery',
                    'order_gap', 'purchase_order_status',
                    -- TM-2223: an account creates, changes and archives suppliers
                    'create_supplier', 'update_supplier', 'archive_supplier',
                    -- TM-212: a member's read makes the alerts match what is wrong now; an account marks one as seen
                    'refresh_alerts', 'set_alert_seen',
                    -- TM-188: what a dish costs and the price that hits the target, read as the caller
                    'price_step_cents', 'suggested_price', 'dish_cost_live', 'dish_costs', 'dish_cost_components',
                    -- TM-190: the card fee setting and the IVA the bank charges on it, for the margin after the card fee
                    'card_fee_pct', 'card_fee_iva_factor',
                    -- TM-193: an account with finance.read reads, and with finance.write writes, expense categories and expenses
                    'read_expense_categories', 'read_expenses', 'create_expense_category', 'update_expense_category',
                    'delete_expense_category', 'create_expense', 'update_expense', 'delete_expense',
                    -- TM-194: the same for fixed monthly costs (spread_over_days and daily_fixed_cost are internal: no client)
                    'read_recurring_expenses', 'create_recurring_expense', 'update_recurring_expense', 'delete_recurring_expense',
                    -- TM-195: the same for payroll (daily_payroll, payroll_dates_es and the checks are internal: no client)
                    'read_payroll_entries', 'create_payroll_entry', 'update_payroll_entry', 'delete_payroll_entry',
                    -- TM-1357: the sales goals per branch and weekday
                    'read_sales_goals', 'replace_sales_goals',
                    -- TM-1400: the card terminals (card_terminal_on and the checks are internal: no client)
                    'read_card_terminals', 'create_card_terminal', 'update_card_terminal',
                    -- TM-196: the income statement (income_statement_days is internal: no client)
                    'read_income_statement',
                    -- TM-1112: sales and cost per dish (dish_performance is internal: no client)
                    'read_dish_performance',
                    -- TM-1116: an account stores a photo or a document (permission by purpose) and reads its tenant's
                    'store_file', 'read_file'],
              'authenticated executes only the policy helpers and the read-RPC helpers');
select ok(has_function_privilege('service_role', 'app.uuid_v7(timestamptz)', 'execute'), 'service_role can run the uuid default');
-- TM-182: the sale depletion is the service connection's alone; its helpers nobody's
select ok(has_function_privilege('service_role', 'app.deplete_sales(int, uuid, timestamptz)', 'execute')
          and not has_function_privilege('authenticated', 'app.deplete_sales(int, uuid, timestamptz)', 'execute')
          and not has_function_privilege('anon', 'app.deplete_sales(int, uuid, timestamptz)', 'execute')
          and not has_function_privilege('service_role', 'app.deplete_sale_line(uuid, uuid, date)', 'execute')
          and not has_function_privilege('service_role', 'app.void_sale_line(uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.unwaste_sale_line(uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.waste_remake(uuid, uuid, uuid, date)', 'execute')
          and not has_function_privilege('authenticated', 'app.waste_remake(uuid, uuid, uuid, date)', 'execute')
          and not has_function_privilege('service_role', 'app.sale_line_takes(public.pos_order_line, uuid, date)', 'execute')
          and not has_function_privilege('authenticated', 'app.sale_line_takes(public.pos_order_line, uuid, date)', 'execute')
          and not has_function_privilege('authenticated', 'app.unwaste_sale_line(uuid, uuid)', 'execute'),
          'only service_role runs app.deplete_sales; its helpers are not executable by any role');
select ok(has_schema_privilege('authenticated', 'app', 'usage'), 'authenticated has usage on app');
select ok(has_schema_privilege('service_role', 'app', 'usage'), 'service_role has usage on app');
select ok(not has_schema_privilege('anon', 'app', 'usage'), 'anon has no usage on app');

-- roles ------------------------------------------------------------------------
select ok((select rolbypassrls from pg_roles where rolname = 'service_role'), 'service_role bypasses RLS');
select ok((select rolbypassrls from pg_roles where rolname = 'postgres'), 'postgres bypasses RLS (so definers must check tenant themselves)');
select ok(not (select rolbypassrls from pg_roles where rolname = 'authenticated'), 'authenticated does not bypass RLS');
select ok(not (select rolbypassrls from pg_roles where rolname = 'anon'), 'anon does not bypass RLS');

-- default privileges on public are revoked for client roles ---------------------
create table public.zz_scratch (id int);
select ok(not has_any_column_privilege('anon', 'public.zz_scratch', 'select,insert,update,references'), 'new public table: anon has no privilege');
select ok(not has_any_column_privilege('authenticated', 'public.zz_scratch', 'select,insert,update,references'), 'new public table: authenticated has no privilege');
select ok(has_table_privilege('service_role', 'public.zz_scratch', 'select,insert,update,delete'), 'new public table: service_role keeps its privileges');
drop table public.zz_scratch;

-- enums (spec 5.3) -----------------------------------------------------------------
select is((
  with actual as (
    select t.typname::text as name, string_agg(e.enumlabel::text, ',' order by e.enumsortorder) as labels
    from pg_type t join pg_enum e on e.enumtypid = t.oid
    where t.typnamespace = 'app'::regnamespace group by t.typname),
  expected(name, labels) as (values
    ('actor_kind', 'user,system,agent'),
    ('base_unit', 'g,ml,pza'),
    ('batch_quality', 'file,push,ocr'),
    ('batch_status', 'received,rejected,parsed,needs_review,applied,rolled_back,superseded'),
    ('cash_movement_kind', 'cash_in,cash_out,withdrawal,correction,write_off,tip_payout'),
    ('channel', 'whatsapp,web,pos'),
    ('check_status', 'open,paid'),
    ('cost_confidence', 'confirmed,estimated,missing'),
    ('device_platform', 'ios,android,macos,windows,web'),
    ('fiscal_status', 'none,requested,in_global,stamped'),
    ('ingredient_price_source', 'cfdi,nota,sr_import,manual,benchmark'),
    ('issue_severity', 'info,warning,error'),
    ('llm_route', 'template,haiku,sonnet,fallback'),
    ('member_role', 'owner,manager,admin,support,cashier,waiter,kitchen'),
    ('menu_item_kind', 'dish,drink,modifier,combo,other'),
    ('meta_pricing_category', 'marketing,utility,authentication,service'),
    ('order_event_kind', 'opened,sent,table_changed,waiter_changed,split_changed,merged_in,merged_out,precheck_printed,closed,receipt_printed,print_failed,print_rerouted,reprinted,reopened,cancelled,discount_removed,kitchen_ready,served,allergy_checked,event_vouched,line_remade,kitchen_recalled,dish_refunded,kitchen_fired,change_corrected,table_allergy,picked_up'),
    ('order_status', 'open,closed,cancelled'),
    ('payment_method', 'cash,card,transfer,voucher,other'),
    ('pending_change_status', 'pending,approved,rejected,expired,conflict,applied,failed'),
    ('proposed_via', 'agent,dashboard,import,pos'),
    ('purchase_doc_kind', 'cfdi,nota_photo,manual'),
    ('recipe_status', 'draft,confirmed'),
    ('report_kind', 'weekly,daily'),
    ('sale_channel', 'dine_in,takeout,delivery_app,delivery,counter'),
    ('shift_status', 'open,closed'),
    ('source_kind', 'sr_report,sr_corte_email,sr_erp_push,sr_connector,cfdi,photo_ocr,manual,mermia_pos'),
    ('split_mode', 'none,by_item,equal,by_seat'),
    ('station_kind', 'kitchen,bar,other'),
    ('supplier_kind', 'cfdi,market,other'),
    ('ticket_status', 'paid,cancelled'),
    ('yield_source', 'default,measured'),
    -- TM-122: the ERP enums
    ('count_status', 'open,closed'),
    ('expense_kind', 'fixed,variable'),
    -- TM-2056
    ('palette_color', 'naranja,lila,celeste,rosa,amarillo,azul,lima,arena,durazno,gris'),
    ('purchase_status', 'draft,confirmed,reversed'),
    ('recurring_period', 'weekly,biweekly,monthly'),
    ('stock_movement_kind', 'opening_balance,purchase,purchase_reversal,sale,sale_return,production_in,production_out,waste,count_adjustment,manual_adjustment'),
    ('storage_area_kind', 'kitchen,bar,storeroom,other'))
  select count(*) from expected e full join actual a on a.name = e.name where e.labels is distinct from a.labels),
  0::bigint, 'enums in app match spec 5.3 and the Tamal data model (39 types, ordered labels)');

-- the 95 tables and their access class (spec 7.2.2; Tamal data model section 3) -------------------------------------------------------------
create temp table expected_class (tbl text primary key, cls text not null);
insert into expected_class values
  -- TM-265 (security review): main's tables of costs, sales, purchases, alerts, imports, pending
  -- changes and audit log add the permission that covers them (20261202100200_main_tables_by_role.sql)
  ('tenant','rls_class=T'),('supplier','rls_class=T;perm=purchasing.read'),('ingredient','rls_class=T;perm=inventory.read'),
  ('ingredient_alias','rls_class=T;perm=purchasing.read'),
  ('unit_conversion','rls_class=T;perm=inventory.read'),('purchase_doc','rls_class=T;perm=purchasing.read'),
  ('purchase_line','rls_class=T;perm=purchasing.read'),
  ('purchase_order','rls_class=L;loc_col=location_id;perm=purchasing.read'),
  ('purchase_order_line','rls_class=L;loc_col=location_id;perm=purchasing.read'),
  ('ingredient_price','rls_class=T;perm=costing.read'),('recipe','rls_class=T;perm=costing.read'),
  ('recipe_line','rls_class=T;perm=costing.read'),
  ('location','rls_class=L;loc_col=id'),('source','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('import_batch','rls_class=L;loc_col=location_id;perm=reports.read'),('menu_item_price','rls_class=L;loc_col=location_id'),
  ('sale_ticket','rls_class=L;loc_col=location_id;perm=reports.read'),('sale_line','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('payment','rls_class=L;loc_col=location_id;perm=reports.read'),('item_sales_agg','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('daily_sales_agg','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('dish_cost_snapshot','rls_class=L;loc_col=location_id;perm=costing.read'),
  ('menu_category','rls_class=L;loc_col=location_id'),('menu_item','rls_class=L;loc_col=location_id'),
  ('modifier_link','rls_class=L;loc_col=location_id'),('staff','rls_class=L;loc_col=location_id'),
  ('daily_location_metrics','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('alert','rls_class=L;loc_col=location_id;perm=alerts.read'),
  ('price_suggestion','rls_class=L;loc_col=location_id;perm=costing.read'),
  ('import_issue','rls_class=LP'),
  ('pending_change','rls_class=F;perm=reports.read'),('audit_log','rls_class=F;perm=reports.read'),
  ('app_user','rls_class=X'),('channel_identity','rls_class=X'),('consent_log','rls_class=X'),
  ('membership','rls_class=X'),('raw_file','rls_class=X'),('report_run','rls_class=X'),
  ('external_ref','rls_class=X'),('conversation','rls_class=X'),('llm_usage','rls_class=X'),('message_log','rls_class=X'),
  ('dish_cost_backfill','rls_class=X'),('sale_depletion_failure','rls_class=X'),
  -- TM-121: the POS tables. `perm` is the permission the policy adds (tamal_contracts.permissions).
  ('modifier_group','rls_class=T'),('modifier_option','rls_class=T'),('modifier_option_effect','rls_class=T;perm=costing.read'),
  ('menu_item_modifier_group','rls_class=T'),
  ('prep_station','rls_class=L;loc_col=location_id'),('menu_item_location','rls_class=L;loc_col=location_id'),
  ('dining_area','rls_class=L;loc_col=location_id'),('dining_table','rls_class=L;loc_col=location_id'),
  ('staff_location','rls_class=L;loc_col=location_id'),
  ('pos_device','rls_class=L;loc_col=location_id;perm=devices.manage'),
  ('pos_order','rls_class=L;loc_col=location_id;perm=reports.read'),('pos_check','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('pos_order_line','rls_class=L;loc_col=location_id;perm=reports.read'),('pos_payment','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('pos_order_event','rls_class=L;loc_col=location_id;perm=reports.read'),('pos_shift','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('pos_cash_movement','rls_class=L;loc_col=location_id;perm=reports.read'),
  -- TM-2105: each dollar rate a manager sets, append-only
  ('pos_dollar_rate','rls_class=L;loc_col=location_id;perm=reports.read'),
  ('device_pairing_code','rls_class=X'),('sync_counter','rls_class=X'),('sync_change','rls_class=X'),
  -- TM-265: PIN sessions and the three stores of the endpoints, all the backend's
  ('pos_pin_session','rls_class=X'),('pos_session_token','rls_class=X'),('pos_push_key','rls_class=X'),
  ('device_pairing_failure','rls_class=X'),
  -- TM-122: the ERP tables
  ('storage_area','rls_class=L;loc_col=location_id;perm=inventory.read'),
  ('ingredient_location','rls_class=L;loc_col=location_id;perm=inventory.read'),
  -- TM-562: the ledger's costs and rows add up to recipes, so it asks for costing.read
  ('stock_movement','rls_class=L;loc_col=location_id;perm=costing.read'),
  ('stock_level','rls_class=L;loc_col=location_id;perm=inventory.read'),
  ('stock_count','rls_class=L;loc_col=location_id;perm=inventory.read'),
  ('stock_count_line','rls_class=L;loc_col=location_id;perm=inventory.read'),
  -- TM-659: a count's expected unit cost is costing data, kept from a PIN session
  ('stock_count_expected','rls_class=L;loc_col=location_id;perm=costing.read'),
  ('waste_entry','rls_class=L;loc_col=location_id;perm=inventory.read'),
  ('production_batch','rls_class=L;loc_col=location_id;perm=inventory.read'),
  -- TM-562: what waste and production cost, apart from their quantities
  ('waste_entry_cost','rls_class=L;loc_col=location_id;perm=costing.read'),
  ('production_batch_cost','rls_class=L;loc_col=location_id;perm=costing.read'),
  -- TM-186: what an import created, to undo it
  ('ingredient_import','rls_class=T;perm=inventory.read'),
  ('expense_category','rls_class=T'),
  ('expense','rls_class=L;loc_col=location_id;perm=finance.read'),
  ('recurring_expense','rls_class=L;loc_col=location_id;perm=finance.read'),
  ('payroll_entry','rls_class=L;loc_col=location_id;perm=finance.read'),
  ('sales_goal','rls_class=L;loc_col=location_id;perm=finance.read'),
  ('card_terminal','rls_class=L;loc_col=location_id;perm=finance.read'),
  ('capture_usage','rls_class=X'),
  ('api_idempotency_key','rls_class=X'),
  -- TM-291: POS orders whose sales facts are held, refused or not whole; the backend's
  ('pos_sales_gap','rls_class=X'),
  -- TM-291 round 3: each location's cut-over date and the holds a manager cleared; the backend's
  ('pos_sales_cutover','rls_class=X'),
  ('pos_sales_hold_clear','rls_class=X'),
  -- TM-314: what a move of a location's cut-over date has left to re-count; the backend's
  ('pos_sales_cutover_pending','rls_class=X'),
  -- #473: each change of a tenant's default tax rate, so the push checks an order at its day's rate
  ('tenant_tax_rate_change','rls_class=X'),
  -- #501: each change of an item's minimum weight, so the push checks a line at its day's minimum
  ('menu_item_min_weight_change','rls_class=X');

select is((select count(*) from expected_class), 95::bigint, 'the expected list has 95 tables');
select is((select count(*) from pg_class c full join expected_class e on e.tbl = c.relname
           where (c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and e.tbl is null)
              or (e.tbl is not null and c.oid is null)),
          0::bigint, 'public holds exactly the 95 domain tables');
select is((select count(*) from pg_class c join expected_class e on e.tbl = c.relname
           where c.relnamespace = 'public'::regnamespace and obj_description(c.oid, 'pg_class') is distinct from e.cls),
          0::bigint, 'every table carries the access class of spec 7.2.2');
select is((select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind not in ('r', 'i')),
          0::bigint, 'no view, sequence or other relation in public');
select is((select count(*) from pg_proc where pronamespace = 'public'::regnamespace), 0::bigint, 'no function in public (spec 7.5.3)');
select is((select count(*) from pg_proc where pronamespace in ('public'::regnamespace, 'app'::regnamespace)
           and (prosrc ilike '%request.jwt%' or prosrc ilike '%set_config%')),
          0::bigint, 'no function in public or app reads or sets request.jwt settings directly');

-- RLS and policies ------------------------------------------------------------------------------------------------
select is((select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and not c.relrowsecurity),
          0::bigint, 'RLS is enabled on every table');
select is((select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relforcerowsecurity),
          0::bigint, 'no table forces RLS (definers check tenant themselves)');
select is((select count(*) from expected_class e join pg_class c on c.relname = e.tbl and c.relnamespace = 'public'::regnamespace
           where (e.cls = 'rls_class=X') <> (not exists (select 1 from pg_policy p where p.polrelid = c.oid))),
          0::bigint, 'class X tables have no policy and every other table has one');
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace
           and (p.polcmd <> 'r' or p.polname <> 'rls_select' or p.polroles <> array['authenticated'::regrole]::oid[])),
          0::bigint, 'every policy is a SELECT policy for authenticated named rls_select');
select is((select count(*) from (select polrelid from pg_policy group by polrelid having count(*) > 1) x), 0::bigint, 'at most one policy per table');
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid join expected_class e on e.tbl = c.relname
           where not (case
             when e.cls like '%loc_col=%' then pg_get_expr(p.polqual, p.polrelid) like '%location_scope_ids%' and pg_get_expr(p.polqual, p.polrelid) like '%has_location_list%'
                  and pg_get_expr(p.polqual, p.polrelid) like '%has_all_locations%' and pg_get_expr(p.polqual, p.polrelid) like '%current_tenant_id%'
             when e.cls like 'rls_class=F%' then pg_get_expr(p.polqual, p.polrelid) like '%has_all_locations%' and pg_get_expr(p.polqual, p.polrelid) like '%current_tenant_id%'
             when e.cls = 'rls_class=LP' then pg_get_expr(p.polqual, p.polrelid) ilike '%exists%' and pg_get_expr(p.polqual, p.polrelid) like '%import_batch%'
             else pg_get_expr(p.polqual, p.polrelid) like '%current_tenant_id%' end)),
          0::bigint, 'each policy expression matches its class (tenant, location, all-locations, parent)');
-- TM-121: a policy checks a permission exactly when the table comment names one, and that one
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid join expected_class e on e.tbl = c.relname
           where c.relnamespace = 'public'::regnamespace
             and coalesce(substring(pg_get_expr(p.polqual, p.polrelid) from $re$has_permission\('([a-z_.]+)'::text\)$re$), '')
                 <> coalesce(substring(e.cls from 'perm=([a-z_.]+)'), '')),
          0::bigint, 'a policy checks the permission its table names, and no other policy checks one');
-- MR-14: claim helpers run once per statement (init plan), never per row (MR-53 item 7)
select is((select count(*) from pg_policy p join pg_class c on c.oid = p.polrelid where c.relnamespace = 'public'::regnamespace
           and (pg_get_expr(p.polqual, p.polrelid) like '%can_see_location%'
                or regexp_replace(pg_get_expr(p.polqual, p.polrelid), 'SELECT app\.', 'SELECT x.', 'g')
                   ~ 'app\.(current_tenant_id|has_all_locations|has_location_list|location_scope_ids|has_permission)\(')),
          0::bigint, 'policies call the claim helpers only inside (select ...)');

-- privileges (spec 7.1) --------------------------------------------------------------------------------------------------
select is((select count(*) from expected_class e where has_any_column_privilege('anon', ('public.' || e.tbl)::regclass, 'select,insert,update,references')),
          0::bigint, 'anon holds no privilege on any table');
select is((select count(*) from expected_class e where has_any_column_privilege('authenticated', ('public.' || e.tbl)::regclass, 'insert,update,references')
                or has_table_privilege('authenticated', ('public.' || e.tbl)::regclass, 'delete,truncate,trigger')),
          0::bigint, 'authenticated holds no write or structural privilege on any table');
select is((select count(*) from expected_class e where e.cls = 'rls_class=X' and has_any_column_privilege('authenticated', ('public.' || e.tbl)::regclass, 'select')),
          0::bigint, 'authenticated reads no class X table');
select set_eq($$select e.tbl from expected_class e where e.cls <> 'rls_class=X' and not has_table_privilege('authenticated', ('public.' || e.tbl)::regclass, 'select')$$,
              array['source', 'staff', 'staff_location', 'pos_device'],
              'authenticated can select every client-readable table except the four that hide columns');
select is((select string_agg(c.relname || '.' || a.attname, ', ' order by c.relname, a.attnum)
           from pg_attribute a join pg_class c on c.oid = a.attrelid join expected_class e on e.tbl = c.relname
           where c.relnamespace = 'public'::regnamespace and a.attnum > 0 and not a.attisdropped and e.cls <> 'rls_class=X'
             and not has_column_privilege('authenticated', c.oid, a.attnum, 'select')),
          'pos_device.token_hash, pos_device.verifier_key_salt, pos_device.verifier_key_version, source.config, source.api_key_hash, '
          || 'staff.pin_salt, staff.pin_key_sealed, staff.pin_iterations, staff.pin_digits, staff_location.pin_lookup',
          'the hidden columns are exactly the secrets (a new column on those tables must be granted or listed here)');
-- has_table_privilege with a list means "any of them", so each privilege is asked on its own
select set_eq($$select e.tbl from expected_class e cross join unnest(array['select', 'insert', 'update', 'delete']) p
                where not has_table_privilege('service_role', ('public.' || e.tbl)::regclass, p)$$,
              array['audit_log', 'pos_order_event', 'pos_cash_movement', 'pos_pin_session', 'stock_movement', 'stock_level',
                    'pos_device', 'staff_location', 'pos_dollar_rate'],
              'service_role keeps full access to every table except the append-only ones, stock_level, pos_device and staff_location');
-- TM-274: a device row is never deleted; TM-273: a PIN lookup is written only through app.set_pin_lookups
select ok(has_table_privilege('service_role', 'public.pos_device', 'select')
          and has_table_privilege('service_role', 'public.pos_device', 'insert')
          and has_table_privilege('service_role', 'public.pos_device', 'update')
          and not has_table_privilege('service_role', 'public.pos_device', 'delete')
          and has_table_privilege('service_role', 'public.staff_location', 'select')
          and has_column_privilege('service_role', 'public.staff_location', 'location_id', 'insert')
          and not has_column_privilege('service_role', 'public.staff_location', 'pin_lookup', 'insert')
          and has_table_privilege('service_role', 'public.staff_location', 'delete')
          and has_column_privilege('service_role', 'public.staff_location', 'staff_is_active', 'update')
          and not has_column_privilege('service_role', 'public.staff_location', 'pin_lookup', 'update'),
          'service_role never deletes a device and writes a PIN lookup only through the function');
-- TM-122: stock on hand is the ledger's sum; the backend writes only when it was last counted
select ok(has_table_privilege('service_role', 'public.stock_level', 'select')
          and not has_table_privilege('service_role', 'public.stock_level', 'insert')
          and not has_table_privilege('service_role', 'public.stock_level', 'delete')
          and has_column_privilege('service_role', 'public.stock_level', 'last_counted_at', 'update')
          and not has_column_privilege('service_role', 'public.stock_level', 'on_hand', 'update'),
          'service_role reads stock_level and writes only last_counted_at');
select is((select count(*) from (values ('audit_log'), ('pos_order_event'), ('pos_cash_movement'), ('pos_pin_session'), ('stock_movement'),
                                         ('pos_dollar_rate')) t(x)
           where not has_table_privilege('service_role', ('public.' || x)::regclass, 'select')
              or not has_table_privilege('service_role', ('public.' || x)::regclass, 'insert')
              or has_table_privilege('service_role', ('public.' || x)::regclass, 'update')
              or has_table_privilege('service_role', ('public.' || x)::regclass, 'delete')
              or has_table_privilege('service_role', ('public.' || x)::regclass, 'truncate')),
          0::bigint, 'service_role reads and appends to the append-only tables, nothing else');

-- units, notes and text integrity (spec 5.1, 5.4) ---------------------------------------------------------------------
select is((select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
             and a.atttypid in ('bigint'::regtype, 'numeric'::regtype)
             and col_description(c.oid, a.attnum) is null
             and (c.relname, a.attname) not in (('alert','value'),('alert','threshold'),('price_suggestion','value'),('price_suggestion','threshold'))),
          0::bigint, 'every bigint and numeric column carries a unit tag (alert and suggestion values are the documented exceptions)');
select is((select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
             and a.atttypid in ('bigint'::regtype, 'numeric'::regtype) and col_description(c.oid, a.attnum) is not null
             and not (
               (a.atttypid = 'bigint'::regtype and col_description(c.oid, a.attnum) in ('unit=centavos', 'unit=bytes', 'unit=sequence', 'unit=us_cents'))
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(8,4)' and col_description(c.oid, a.attnum) = 'unit=pesos_per_usd')
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(20,6)' and col_description(c.oid, a.attnum) in ('unit=pesos_per_base_unit', 'unit=pesos_per_purchase_unit'))
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(18,6)' and col_description(c.oid, a.attnum) = 'unit=quantity')
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(20,10)' and col_description(c.oid, a.attnum) = 'unit=quantity')
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(7,4)' and col_description(c.oid, a.attnum) = 'unit=percent_points')
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(5,4)' and col_description(c.oid, a.attnum) = 'unit=fraction')
               or (format_type(a.atttypid, a.atttypmod) = 'numeric(12,6)' and col_description(c.oid, a.attnum) = 'unit=usd')
               or (c.relname in ('alert', 'price_suggestion') and a.attname in ('value', 'threshold')))),
          0::bigint, 'each unit tag matches its column type (centavos bigint, pesos numeric(20,6), percent points numeric(7,4), ...)');
select is((select count(*) from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
             and a.atttypid in ('text'::regtype, 'character varying'::regtype)
             and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype = 'c' and k.conname = a.attname || '_not_blank'
                             and position('~ ''[^\t\n\v\f\r \u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]''' in pg_get_constraintdef(k.oid)) > 0)),
          0::bigint, 'every text column rejects blank strings (Unicode whitespace, as the contract''s Text)');

-- composite foreign keys (D18) ---------------------------------------------------------------------------------------------
select is((select count(*) from pg_constraint k
           join pg_class child on child.oid = k.conrelid and child.relnamespace = 'public'::regnamespace
           join pg_class parent on parent.oid = k.confrelid and parent.relnamespace = 'public'::regnamespace
           where k.contype = 'f'
             and exists (select 1 from pg_attribute a where a.attrelid = parent.oid and a.attname = 'tenant_id' and not a.attisdropped)
             and not (select a.attnum from pg_attribute a where a.attrelid = child.oid and a.attname = 'tenant_id') = any (k.conkey)),
          0::bigint, 'every foreign key into a tenant-scoped table includes tenant_id');
select is((select count(*) from pg_constraint k
           join pg_class child on child.oid = k.conrelid and child.relnamespace = 'public'::regnamespace
           join pg_class parent on parent.oid = k.confrelid and parent.relnamespace = 'public'::regnamespace
           where k.contype = 'f' and k.confdeltype <> 'r'
             -- TM-212: an alert is worked out from what it points at, so it goes with it (an undone count or import)
             and (child.relname, k.confdeltype) <> ('alert', 'c')),
          0::bigint, 'every foreign key restricts deletes (an alert goes with its subject)');
select is((select count(*) from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
           and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'tenant_id' and not a.attisdropped)
           and not exists (select 1 from pg_constraint k where k.conrelid = c.oid and k.contype in ('u','p')
                           and (select array_agg(att.attname::text order by att.attname) from pg_attribute att where att.attrelid = c.oid and att.attnum = any (k.conkey)) = array['id','tenant_id'])),
          0::bigint, 'every tenant-scoped table has unique (tenant_id, id) as composite-FK parent key');

select * from finish();
rollback;
