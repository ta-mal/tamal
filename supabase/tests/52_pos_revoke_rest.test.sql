-- TM-311. Layer: access. service_role has neither TRUNCATE nor TRIGGER on any POS table
-- (20261208180000_pos_revoke_truncate_trigger_rest.sql finishes part 4 of
-- 20261208120000_pairing_pin_hardening.sql, which did five tables), and cannot create the function
-- a trigger needs. TRUNCATE skips the row grants; a trigger would run as the table owner inside
-- the definer functions. The tests that create triggers and truncate as postgres (30, 41, 48) are
-- unaffected.
begin;
select * from no_plan();

create function pg_temp.attempt(r text, stmt text) returns text language plpgsql as $$
begin
  execute format('set local role %I', r);
  begin
    execute stmt;
    reset role;
    return 'OK';
  exception when others then
    reset role;
    return 'ERR ' || sqlstate || ' ' || sqlerrm;
  end;
end $$;

create temp table pos_tables (t text primary key);
insert into pos_tables values
  ('staff'), ('staff_location'), ('pos_device'), ('device_pairing_code'), ('device_pairing_failure'),
  ('prep_station'), ('menu_item_location'), ('dining_area'), ('dining_table'),
  ('modifier_group'), ('modifier_option'), ('modifier_option_effect'), ('menu_item_modifier_group'),
  ('pos_order'), ('pos_check'), ('pos_order_line'), ('pos_payment'), ('pos_order_event'),
  ('pos_shift'), ('pos_cash_movement'), ('sync_counter'), ('sync_change'),
  ('pos_pin_session'), ('pos_session_token'), ('pos_push_key'),
  -- TM-291 (20261208200000_pos_sales_facts.sql part 7)
  ('pos_sales_gap'), ('pos_sales_cutover'), ('pos_sales_hold_clear'),
  -- TM-314 (20261209200000_pos_cutover_batches.sql)
  ('pos_sales_cutover_pending'),
  -- #1904 (20261230200000_pos_factura_request.sql)
  ('pos_factura_request'),
  -- #1923 (20261230230000_pos_table_marks.sql)
  ('pos_table_mark');
grant select on pos_tables to service_role;

-- every table of the POS migration is in the list above (a new POS table must be added here)
select is((select string_agg(c.relname, ' ' order by c.relname)
           from pg_class c
           where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
             and (c.relname like 'pos\_%' or c.relname like 'sync\_%' or c.relname like 'device\_pairing\_%')
             and c.relname not in (select t from pos_tables)), null,
          'every pos_*, sync_* and device_pairing_* table is covered by this file');

select is((select string_agg(t || ':' || p, ' ' order by t, p)
           from pos_tables, unnest(array['truncate', 'trigger']) p
           where has_table_privilege('service_role', ('public.' || t)::regclass, p)), null,
          'service_role has neither TRUNCATE nor TRIGGER on any POS table');

select is(pg_temp.attempt('service_role', format('truncate public.%I', t)),
          format('ERR 42501 permission denied for table %s', t), 'service_role cannot truncate ' || t)
from pos_tables order by t;

select is(pg_temp.attempt('service_role',
            format('create trigger zz after insert on public.%I for each row execute function app.staff_push_active()', t)),
          format('ERR 42501 permission denied for table %s', t), 'service_role cannot create a trigger on ' || t)
from pos_tables order by t;

-- without CREATE on public the backend cannot add the function a trigger would run either
select is(has_schema_privilege('service_role', 'public', 'create'), false, 'service_role cannot create in schema public');
select is(has_schema_privilege('service_role', 'app', 'create'), false, 'nor in schema app');
select is(pg_temp.attempt('service_role', 'create function public.zz() returns trigger language plpgsql as $f$ begin return new; end $f$'),
          'ERR 42501 permission denied for schema public', 'a function in public is refused');

-- what the backend does need is untouched: it still reads and writes the tables it works through
select ok(has_table_privilege('service_role', 'public.pos_order', 'select,insert,update')
          and has_table_privilege('service_role', 'public.sync_change', 'select')
          and has_table_privilege('service_role', 'public.pos_push_key', 'select,insert,update'),
          'service_role keeps its row privileges');

select * from finish();
rollback;
