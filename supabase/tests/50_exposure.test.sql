-- Layer: all. Indirect exposure paths and column privileges (spec 7.2.5, 10.4).
begin;
select * from no_plan();

-- source: hidden columns (A1) --------------------------------------------------------------
select ok(not has_column_privilege('authenticated', 'public.source', 'config', 'select'), 'source.config is not readable by authenticated');
select ok(not has_column_privilege('authenticated', 'public.source', 'api_key_hash', 'select'), 'source.api_key_hash is not readable by authenticated');
select ok(has_column_privilege('authenticated', 'public.source', 'kind', 'select'), 'source.kind is readable by authenticated');
select ok(not has_table_privilege('authenticated', 'public.source', 'select'), 'source has no table-level select for authenticated');
select ok(not has_any_column_privilege('anon', 'public.source', 'select'), 'anon reads no column of source');

-- audit_log privileges are explicit (spec 7.2.6) ----------------------------------------------
select ok(has_table_privilege('authenticated', 'public.audit_log', 'select'), 'authenticated may read audit_log through the class F policy');
select ok(not has_table_privilege('authenticated', 'public.audit_log', 'insert,update,delete,truncate,references,trigger'), 'authenticated has no write or structural privilege on audit_log');
select ok(has_table_privilege('service_role', 'public.audit_log', 'select'), 'service_role may read audit_log');
select ok(has_table_privilege('service_role', 'public.audit_log', 'insert'), 'service_role may append to audit_log');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'update'), 'service_role cannot update audit_log');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'delete'), 'service_role cannot delete audit_log');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'truncate'), 'service_role cannot truncate audit_log');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'references'), 'service_role cannot add references to audit_log');
select ok(not has_table_privilege('service_role', 'public.audit_log', 'trigger'), 'service_role cannot add triggers to audit_log');
select ok(not has_any_column_privilege('anon', 'public.audit_log', 'select,insert,update,references'), 'anon has no privilege on audit_log');

-- relationships from client-readable tables into backend-only tables (spec 7.2.5) -----------------------------
-- A client may try to embed these (for example import_batch?select=*,raw_file(*)). The target tables are
-- class X, so the embedded data is refused; this snapshot makes a new relationship a reviewed change.
select is((
  with cls as (select c.oid, c.relname, split_part(split_part(obj_description(c.oid, 'pg_class'), ';', 1), '=', 2) as k
              from pg_class c where c.relnamespace = 'public'::regnamespace and c.relkind = 'r')
  select string_agg(rel, '; ' order by rel) from (
    select child.relname || '.' || (select string_agg(a.attname, '+' order by a.attnum) from pg_attribute a
                    where a.attrelid = child.oid and a.attnum = any (k.conkey) and a.attname <> 'tenant_id') || ' -> ' || parent.relname as rel
    from pg_constraint k join cls child on child.oid = k.conrelid join cls parent on parent.oid = k.confrelid
    where k.contype = 'f' and child.k <> 'X' and parent.k = 'X') q),
  'audit_log.actor_user_id -> app_user; expense.receipt_file_id -> raw_file; import_batch.applied_by -> app_user; import_batch.raw_file_id -> raw_file; import_batch.rolled_back_by -> app_user; ingredient_alias.confirmed_by -> app_user; pending_change.proposed_by_user -> app_user; pending_change.resolved_by -> app_user; pos_device.paired_by -> app_user; purchase_doc.raw_file_id -> raw_file; staff.user_id -> app_user; waste_entry.photo_file_id -> raw_file',
  'the foreign keys from readable tables into backend-only tables are exactly the reviewed ones');
select is((select count(*) from (values ('app_user'), ('raw_file')) t(x)
           where has_any_column_privilege('authenticated', ('public.' || x)::regclass, 'select')), 0::bigint,
          'the targets of those relationships are not readable by authenticated');

-- no view, function or sequence can bypass the table privileges (spec 7.2.5) --------------------------------
select is((select count(*) from pg_class where relnamespace = 'public'::regnamespace and relkind in ('v', 'm', 'S', 'f', 'p')), 0::bigint, 'public has no view, materialized view, sequence, foreign table or partitioned table');
select is((select count(*) from pg_proc where pronamespace = 'public'::regnamespace), 0::bigint, 'public has no function');
-- MR-17: views live in `app` and run as the caller, so RLS applies (spec 8.1)
select is((select count(*) from pg_class c where c.relnamespace = 'app'::regnamespace and c.relkind in ('v', 'm')
           and not coalesce('security_invoker=true' = any (c.reloptions), false)), 0::bigint, 'every view in app is security_invoker');
select set_eq($$select relname::text from pg_class where relnamespace = 'app'::regnamespace and relkind in ('v', 'm')$$,
              array['v_ticket_days', 'v_daily_agg', 'v_daily_sales', 'v_item_sales_daily', 'v_daily_payment_mix', 'v_order_line'], 'app holds the reviewed views only');
-- MR-17: the read RPCs live in `api`, the one schema besides public the Data API exposes for us
select is((select count(*) from pg_class where relnamespace = 'api'::regnamespace), 0::bigint, 'api has no table, view or sequence');
select set_eq($$select proname::text from pg_proc where pronamespace = 'api'::regnamespace$$,
              array['get_sales_summary', 'compare_periods', 'get_top_dishes', 'get_data_status',
                    'get_dish_margin', 'get_food_cost_pct', 'get_sales_breakdown', 'get_cancellations',
                    'compare_locations', 'get_menu_engineering', 'get_cost_alerts'], 'api holds the 11 read RPCs only');
select is((select count(*) from pg_proc where pronamespace = 'api'::regnamespace and prosecdef), 0::bigint,
          'every RPC is SECURITY INVOKER, so RLS applies (09 section 4.1)');
select is((select count(*) from pg_proc where pronamespace = 'api'::regnamespace
           and (has_function_privilege('anon', oid, 'execute') or not has_function_privilege('authenticated', oid, 'execute')
                or proacl is null or exists (select 1 from aclexplode(proacl) a where a.grantee = 0))), 0::bigint,
          'only authenticated runs the RPCs (not anon, not PUBLIC)');
select ok(not has_schema_privilege('anon', 'api', 'usage'), 'anon has no usage on api');
select is((select count(*) from pg_proc where pronamespace in ('api'::regnamespace, 'app'::regnamespace)
           and (prosrc ilike '%request.jwt%' or prosrc ilike '%set_config%')), 0::bigint, 'no RPC reads or sets request.jwt settings directly');
select is((select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
           and t.tgname not in ('touch_row', 'membership_locations', 'audit_log_no_row_mutation', 'audit_log_no_truncate',
                              'recipe_line_structure', 'recipe_kind',
                              -- TM-121: PIN uniqueness among active staff, fixed facts, append-only trails
                              'staff_location_mirror_active', 'staff_push_active', 'guard_fact_update',
                              'no_row_delete', 'no_row_mutation', 'no_truncate',
                              -- TM-246: an order's header and a check's label never change
                              'guard_fixed_columns',
                              -- #1334: the server's receipt of a payment's reversal
                              'stamp_reversal_received',
                              -- #1539 items 4 and 7: the server's receipt of a line's void
                              'stamp_void_received',
                              -- TM-257: the database takes the sync numbers and records what devices copy
                              'touch_sync', 'touch_sync_order_ins', 'touch_sync_order_upd', 'touch_sync_order_del',
                              'guard_sync_counter', 'sync_location_changed', 'sync_settings_changed',
                              -- #1399: a card terminal's change reaches the devices as a settings change
                              'sync_card_terminal',
                              -- TM-2105: a dollar rate set reaches the devices as a settings change
                              'sync_dollar_rate',
                              -- TM-339: an order's ended_seq and merged_seq, from its change_seq
                              'touch_sync_steps',
                              -- TM-122: an alert's severity follows `urgent`; the ledger keeps stock on hand
                              'severity_follows_urgent', 'stock_level_add',
                              -- #1463: what was counted wins over a sale or waste of before that arrives later
                              'keep_counted_stock',
                              -- TM-161: the catalog records its own changes; the sync floor only goes up
                              'sync_catalog', 'guard_sync_floor',
                              -- TM-291: a POS day's batch follows its orders, never rolled back
                              'pos_batch_stays_applied',
                              -- TM-291 round 3: no SR batch applies from a location's cut-over date on
                              'pos_sales_sr_guard',
                              -- #349 round 4: a shift records everyone its values named, append-only
                              'took_part',
                              -- #383: when the database first stored a shift's close
                              'stamp_close',
                              -- #462: a new default tax rate puts every menu item in the next pull
                              'sync_tax_default_changed',
                              -- #466: when the database first stored an order's closed_at or cancelled_at
                              'stamp_end',
                              -- #473: each change of the default tax rate is kept, with its day
                              'record_tax_default_change',
                              -- #501: each change of an item's minimum weight is kept, with its day
                              'record_min_weight_change',
                              -- #593: a PIN set again or cleared ends that person's back-office tokens
                              'pin_change_ends_tokens',
                              -- TM-193: a cash out of a drawer becomes an expense; a correction adjusts it
                              'cash_movement_to_expense',
                              -- #653: a spent pairing code names its device the QR it was paired with
                              'device_gets_its_pairing_code',
                              -- #912: a payment's provider reference is masked whoever writes it
                              'mask_provider_ref',
                              -- #1244: a back-office change of a dish's is_available is stamped at the server's clock
                              'stamp_item_availability',
                              -- TM-1470: only a movement's cost can be corrected, and a price taken back leaves what used it
                              'block_movement_change', 'recost_movements',
                              -- TM-2056: a category made without a color gets the one its tenant uses least
                              'fill_color')), 0::bigint,
          'only the reviewed triggers exist');
-- TM-121, TM-246, TM-257, TM-161: which table carries which of the POS and sync triggers
select is((select string_agg(x.tbl || ':' || x.names, E'\n' order by x.tbl collate "C")
           from (select c.relname::text as tbl, string_agg(t.tgname::text, ',' order by t.tgname::text collate "C") as names
                 from pg_trigger t join pg_class c on c.oid = t.tgrelid
                 where c.relnamespace = 'public'::regnamespace and not t.tgisinternal
                   and t.tgname not in ('touch_row', 'membership_locations', 'audit_log_no_row_mutation', 'audit_log_no_truncate',
                                        'recipe_line_structure', 'recipe_kind')
                 group by c.relname) x),
          concat_ws(E'\n',
            'alert:severity_follows_urgent',
            'card_terminal:sync_card_terminal',
            'device_pairing_code:device_gets_its_pairing_code',
            'dining_area:sync_catalog',
            'dining_table:sync_catalog',
            'expense_category:fill_color',
            'import_batch:pos_batch_stays_applied,pos_sales_sr_guard',
            'ingredient_price:recost_movements',
            'location:sync_location_changed',
            'menu_category:sync_catalog',
            'menu_item:record_min_weight_change,sync_catalog',
            'menu_item_location:stamp_item_availability,sync_catalog',
            'menu_item_modifier_group:sync_catalog',
            'menu_item_price:sync_catalog',
            'modifier_group:sync_catalog',
            'modifier_option:sync_catalog',
            'modifier_option_effect:sync_catalog',
            'payment:mask_provider_ref',
            'pos_cash_movement:cash_movement_to_expense,no_row_mutation,no_truncate,touch_sync',
            'pos_check:guard_fixed_columns,touch_sync_order_del,touch_sync_order_ins,touch_sync_order_upd',
            'pos_device:guard_fixed_columns',
            'pos_dollar_rate:no_row_mutation,no_truncate,sync_dollar_rate',
            'pos_order:guard_fixed_columns,stamp_end,touch_sync,touch_sync_steps',
            'pos_order_event:no_row_mutation,no_truncate,touch_sync_order_ins',
            'pos_order_line:guard_fact_update,no_row_delete,no_truncate,stamp_void_received,touch_sync_order_ins,touch_sync_order_upd',
            'pos_payment:guard_fact_update,no_row_delete,no_truncate,stamp_reversal_received,touch_sync_order_ins,touch_sync_order_upd',
            'pos_pin_session:no_row_mutation,no_truncate',
            'pos_push_key:guard_fixed_columns',
            'pos_shift:guard_fact_update,stamp_close,took_part,touch_sync',
            'prep_station:sync_catalog',
            'recipe:sync_catalog',
            'staff:pin_change_ends_tokens,staff_push_active,sync_catalog',
            'staff_location:guard_fixed_columns,staff_location_mirror_active,sync_catalog',
            'stock_movement:keep_counted_stock,no_row_mutation,no_truncate,stock_level_add',
            'sync_change:guard_fixed_columns,touch_sync',
            'sync_counter:guard_sync_counter,guard_sync_floor,no_row_delete,no_truncate',
            'tenant:record_tax_default_change,sync_settings_changed,sync_tax_default_changed'),
          'the POS guards and the sync triggers sit on the tables they are for');
-- TM-257: a sync number is taken last, after every guard and touch_row, so a refused write takes no lock.
-- TM-339: touch_sync_steps runs after it on purpose (it reads the number) and never refuses a write.
select is((select count(*) from pg_trigger t join pg_class c on c.oid = t.tgrelid
           where c.relnamespace = 'public'::regnamespace and not t.tgisinternal and t.tgname = 'touch_sync'
             and exists (select 1 from pg_trigger o where o.tgrelid = t.tgrelid and not o.tgisinternal
                         and (o.tgtype & 2) = 2 and (o.tgname::text collate "C") > 'touch_sync'
                         and o.tgname <> 'touch_sync_steps')), 0::bigint,
          'no BEFORE trigger of a table runs after touch_sync, but touch_sync_steps');
select is((select string_agg(c.relname::text, ',') from pg_trigger t join pg_class c on c.oid = t.tgrelid
           where t.tgname = 'touch_sync_steps' and (t.tgtype & 2) = 2), 'pos_order',
          'touch_sync_steps is a BEFORE trigger of pos_order only');
select ok((select prosrc !~* 'raise' from pg_proc where oid = 'app.pos_order_steps()'::regprocedure),
          'touch_sync_steps never refuses a write');

-- membership scope: the explicit flag (A12, A19) -----------------------------------------------------------------
select is((select pg_get_expr(adbin, adrelid) from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
           where a.attrelid = 'public.membership'::regclass and a.attname = 'all_locations'), 'false', 'all_locations defaults to false');
select is((select pg_get_expr(adbin, adrelid) from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
           where a.attrelid = 'public.membership'::regclass and a.attname = 'location_ids'), '''{}''::uuid[]', 'location_ids defaults to the empty list');

-- the audit trail cannot be bypassed by a function in the schema either (spec 7.2.6) ----------------------
-- The owner role can still switch replica mode or disable a trigger by hand; the database cannot
-- prevent that, so no function we ship may do it.
select is((select count(*) from pg_proc where pronamespace in ('public'::regnamespace, 'app'::regnamespace)
           and (prosrc ilike '%session_replication_role%' or prosrc ilike '%disable trigger%'
                or prosrc ilike '%enable always%' or prosrc ilike '%enable replica%')), 0::bigint,
          'no function in public or app switches replica mode or disables triggers');

select * from finish();
rollback;
