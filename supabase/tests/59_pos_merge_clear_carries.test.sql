-- TM-317. Layer: integrity. app.pos_order_money, what a cleared merge's clearance compares
-- (20261210210317_pos_merge_clear_carries.sql): a table move, a note or the guests leave it as it
-- is, and so does a line an edit replaced with the same money, or a discount's reason; a tip, a
-- discount (a voided line's own too, and its kind), a void, a new line, or a payment taken or reversed change
-- it. Rows are written as postgres, as in 41 and 53.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000000001'''
\set A1 '''a1a1a1a1-0000-7000-8000-000000000001'''
\set O1 '''0e0e0e0e-0000-7000-8000-000000000001'''
\set C1 '''c4ec0000-0000-7000-8000-000000000001'''
\set L1 '''11110000-0000-7000-8000-000000000001'''
\set L2 '''11110000-0000-7000-8000-000000000002'''
\set L3 '''11110000-0000-7000-8000-000000000003'''
\set M1 '''3e3e3e3e-0000-7000-8000-000000000001'''
\set U1 '''11111111-1111-4111-8111-111111111111'''

insert into public.tenant (id, name) values (:TA, 'Tenant A');
insert into public.location (tenant_id, id, name, timezone) values (:TA, :A1, 'Centro', 'America/Mexico_City');
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, opened_at, opened_by,
                              assigned_to, device_id, table_label, client_updated_at, change_seq, subtotal, tax,
                              total, tip, paid, status, closed_at)
values (:O1, :TA, :A1, '2027-01-01', 'A-1', 'dine_in', now(), :U1, :U1, :U1, 'Mesa 4', now(), 0, 4828, 772,
        5600, 1000, 5600, 'closed', now());
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values (:C1, :TA, :A1, :O1, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax)
values (:L1, :TA, :A1, :O1, :C1, :M1, 'Taco al pastor', 2, 2800, 0.16, now(), :U1, :U1, 5600, 0, 5600, 772);
insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                                created_at_device, created_by, device_id)
values (:TA, :A1, :O1, :C1, :U1, 'card', 5600, 1000, now(), :U1, :U1);

create temp table cleared as select app.pos_order_money(:TA, :O1) as money;

update public.pos_order set table_label = 'Mesa 9', note = 'cliente frecuente', guests = 3 where id = :O1;
select is(app.pos_order_money(:TA, :O1), (select money from cleared),
          'a table move, a note and the guests leave the money as it was');

insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, note, created_at_device, created_by, device_id, gross, discount_total,
                                   net, tax, replaces_line_id)
values (:L2, :TA, :A1, :O1, :C1, :M1, 'Taco al pastor', 2, 2800, 0.16, 'sin cebolla', now(), :U1, :U1, 5600, 0,
        5600, 772, :L1);
update public.pos_order_line set superseded_by = :L2 where id = :L1;
select is(app.pos_order_money(:TA, :O1), (select money from cleared),
          'a line replaced by an edit with the same money is the same money');

-- TM-457: a line's options are money (a price_changed clearance reviewed them), their names are not.
-- A stored line's options never change (a trigger): rewritten here with triggers off, to compare.
set local session_replication_role = replica;
update public.pos_order_line
set modifiers = '[{"group_id": "33330000-0000-7000-8000-000000000001", "option_id": "44440000-0000-7000-8000-000000000001", "name": "Extra queso", "price_delta": 0, "qty": 1}]'
where id = :L2;
create temp table with_option as select app.pos_order_money(:TA, :O1) as money;
select isnt((select money from with_option), (select money from cleared), 'an option taken is money');
update public.pos_order_line
set modifiers = '[{"group_id": "33330000-0000-7000-8000-000000000001", "option_id": "44440000-0000-7000-8000-000000000002", "name": "Extra queso", "price_delta": 0, "qty": 1}]'
where id = :L2;
select isnt(app.pos_order_money(:TA, :O1), (select money from with_option),
            'another option at the same price is money');
update public.pos_order_line
set modifiers = '[{"group_id": "33330000-0000-7000-8000-000000000001", "option_id": "44440000-0000-7000-8000-000000000001", "name": "Queso extra", "price_delta": 0, "qty": 1}]'
where id = :L2;
select is(app.pos_order_money(:TA, :O1), (select money from with_option), 'an option''s name is not money');
update public.pos_order_line set modifiers = '[]' where id = :L2;
set local session_replication_role = origin;

update public.pos_order set tip = 1500 where id = :O1;
select isnt(app.pos_order_money(:TA, :O1), (select money from cleared), 'a tip is money (proposed)');
update public.pos_order set tip = 1000 where id = :O1;
select is(app.pos_order_money(:TA, :O1), (select money from cleared), 'and back as it was, it is the same money');

update public.pos_order set discount_total = 500, total = 5100 where id = :O1;
select isnt(app.pos_order_money(:TA, :O1), (select money from cleared), 'a discount is money');
update public.pos_order set discount_total = 0, total = 5600 where id = :O1;

insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price,
                                   tax_rate, created_at_device, created_by, device_id, gross, discount_total, net, tax)
values (:L3, :TA, :A1, :O1, :C1, :M1, 'Taco al pastor', 1, 2800, 0.16, now(), :U1, :U1, 2800, 0, 2800, 386);
select isnt(app.pos_order_money(:TA, :O1), (select money from cleared), 'a dish added is money');
update public.pos_order_line set void_at = now(), void_by = :U1, void_reason_code = 'error', void_was_prepared = false
where id = :L3;
select isnt(app.pos_order_money(:TA, :O1), (select money from cleared),
            'a dish added and voided is still money: the void counts');

-- a voided line's stored amounts are 0; its facts work out what was voided from its own discount
create temp table voided as select app.pos_order_money(:TA, :O1) as money;
update public.pos_order_line
set discount = '{"kind": "courtesy", "reason_code": "cortesia", "at": "2027-01-01T20:00:00-06:00", "by": "11111111-1111-4111-8111-111111111111"}'
where id = :L3;
select isnt(app.pos_order_money(:TA, :O1), (select money from voided), 'a voided line''s discount is money');
-- #465 item 2: the same courtesy written again with another reason, note, time and person
create temp table courtesy as select app.pos_order_money(:TA, :O1) as money;
update public.pos_order_line
set discount = '{"kind": "courtesy", "reason_code": "otra", "note": "x", "at": "2027-01-01T21:00:00-06:00", "by": "22222222-2222-4222-8222-222222222222"}'
where id = :L3;
select is(app.pos_order_money(:TA, :O1), (select money from courtesy),
          'a discount''s reason, note, time and person are not money');
update public.pos_order_line
set discount = '{"kind": "percent", "percent": "100", "reason_code": "cortesia", "at": "2027-01-01T20:00:00-06:00", "by": "11111111-1111-4111-8111-111111111111"}'
where id = :L3;
select isnt(app.pos_order_money(:TA, :O1), (select money from courtesy), 'but its kind is');

-- payments
create temp table before_pay as select app.pos_order_money(:TA, :O1) as money;
insert into public.pos_payment (tenant_id, location_id, order_id, check_id, shift_id, method, amount, tip,
                                created_at_device, created_by, device_id)
values (:TA, :A1, :O1, :C1, :U1, 'cash', 2800, 0, now(), :U1, :U1);
select isnt(app.pos_order_money(:TA, :O1), (select money from before_pay), 'a payment taken is money (proposed)');
update public.pos_payment set reversal_at = now(), reversal_by = :U1, reversal_reason_code = 'cobro_doble'
where order_id = :O1 and method = 'cash';
select is(app.pos_order_money(:TA, :O1), (select money from before_pay),
          'and reversed, it is gone: the live payments are as before');
update public.pos_payment set reversal_at = now(), reversal_by = :U1, reversal_reason_code = 'cobro_doble'
where order_id = :O1 and method = 'card';
select isnt(app.pos_order_money(:TA, :O1), (select money from before_pay), 'a payment reversed is money');

select ok(not has_function_privilege('service_role', 'app.pos_order_money(uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_order_money(uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_carry_clear(uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_carry_clear(uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_discount_money(jsonb)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_discount_money(jsonb)', 'execute'),
          'nobody but the owner runs them: they are read through the projection and the clearance');
select ok(not has_function_privilege('service_role', 'app.pos_sales_carry_ack(uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_carry_ack(uuid, uuid)', 'execute')
          and not has_function_privilege('service_role', 'app.pos_sales_rehold_merged(uuid, uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_rehold_merged(uuid, uuid, uuid)', 'execute'),
          'TM-457: the carried acknowledgement and the same-push hold run only inside the projection');
select has_index('public', 'pos_order', 'pos_order_merged_into_idx',
                 'TM-457: the orders merged into one are found by an index, under the sync lock');
select has_column('public', 'pos_sales_gap', 'acknowledged_as',
                  'TM-457: an acknowledgement records the money and the row the person saw');
select ok(has_function_privilege('service_role', 'app.pos_sales_clear_hold(uuid, uuid, bigint, uuid, uuid, boolean)', 'execute')
          and has_function_privilege('service_role', 'app.pos_sales_lines_go_to(uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_clear_hold(uuid, uuid, bigint, uuid, uuid, boolean)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_lines_go_to(uuid, uuid)', 'execute')
          and not has_function_privilege('anon', 'app.pos_sales_lines_go_to(uuid, uuid)', 'execute')
          and not has_function_privilege('authenticated', 'app.pos_sales_merge_target(uuid, uuid, uuid)', 'execute'),
          'TM-457 (#457 item 2): only the backend clears with the lines checked and reads where they go');
select ok((select bool_and(prosecdef and proconfig @> array['search_path=""']) from pg_proc where oid in (
             'app.pos_sales_clear_hold(uuid, uuid, bigint, uuid, uuid, boolean)'::regprocedure,
             'app.pos_sales_lines_go_to(uuid, uuid)'::regprocedure)),
          'TM-457: both are SECURITY DEFINER with an empty search_path');

select * from finish();
rollback;
