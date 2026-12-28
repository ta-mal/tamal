-- TM-1687: what the readers do with a dish refund (migrations/20261228180000_sales_dish_refunds.sql). A tenant of this test's
-- own; rolled back. Writing the facts is in apps/api/tests/pos/test_sales_facts_refund_db.py.
begin;
select * from no_plan();

\set TA '''aaaaaaaa-0000-7000-8000-000000001687'''
\set LOC '''a1a1a1a1-0000-7000-8000-000000001687'''
\set ORD '''0e0e0e0e-0000-7000-8000-000000001687'''
\set CHK '''c0c0c0c0-0000-7000-8000-000000001687'''
\set LINE '''1e1e1e1e-0000-7000-8000-000000001687'''
\set X '''d1d1d1d1-0000-7000-8000-000000001687'''
\set Z '''d2d2d2d2-0000-7000-8000-000000001687'''
\set BILL '''b1b1b1b1-0000-7000-8000-000000001687'''
\set SAME '''b2b2b2b2-0000-7000-8000-000000001687'''
\set LATER '''b3b3b3b3-0000-7000-8000-000000001687'''

insert into public.tenant (id, name, settings) values (:TA, 'Taquería de las devoluciones', app.starter_settings());
insert into public.location (tenant_id, id, name, timezone, business_day_cutoff, closed_weekdays)
values (:TA, :LOC, 'Centro', 'America/Mexico_City', '04:00', '{}');
insert into public.menu_item (tenant_id, id, name) values (:TA, :X, 'Taco'), (:TA, :Z, 'Ensalada');
insert into public.recipe (tenant_id, menu_item_id, recipe_version, status) values (:TA, :X, 1, 'confirmed');
insert into public.ingredient (tenant_id, id, name, base_unit) values (:TA, 'f1f1f1f1-0000-7000-8000-000000001687', 'Maiz', 'g');

-- March 15: a taco of 11600 (10000 without IVA; its food cost 3000) and a salad with no recipe of 5800 less a discount of 1160:
-- 4640 (4000 without IVA). The bill: 16240, 14000 without IVA.
insert into public.pos_order (id, tenant_id, location_id, business_date, folio, channel, status, opened_at, opened_by, assigned_to, device_id,
                              closed_at, client_updated_at, change_seq)
values (:ORD, :TA, :LOC, '2099-03-15', 'T-1687', 'dine_in', 'closed', '2099-03-15 18:00+00',
        gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), '2099-03-15 18:00+00', '2099-03-15 18:00+00', 0);
insert into public.pos_check (id, tenant_id, location_id, order_id, seq) values (:CHK, :TA, :LOC, :ORD, 1);
insert into public.pos_order_line (id, tenant_id, location_id, order_id, check_id, menu_item_id, name, qty, price, tax_rate,
                                   created_at_device, created_by, device_id, gross, discount_total, net, tax)
values (:LINE, :TA, :LOC, :ORD, :CHK, :X, 'Taco', 1, 11600, 0.16, '2099-03-15 18:00+00', gen_random_uuid(), gen_random_uuid(), 11600, 0, 11600, 1600);
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at, business_date,
                                   source_type, source_id, source_line_id)
values (:TA, :LOC, 'f1f1f1f1-0000-7000-8000-000000001687', 'sale', -3, 10, -3000, '2099-03-15 18:00+00', '2099-03-15', 'order_line', :ORD, :LINE);

-- the bill, the taco given back the same day and the salad the day after
insert into public.sale_ticket (id, tenant_id, location_id, source_id, external_id, batch_id, business_date, guests, subtotal, tax, total, status, refund_of)
select v.id, :TA, :LOC, x.source_id, v.ext, x.batch_id, v.day, v.guests, v.total - v.tax, v.tax, v.total, 'paid', v.refund_of
from (values (:BILL::uuid, :ORD::text, date '2099-03-15', 2, 16240, 2240, null::uuid),
             (:SAME::uuid, 'same', date '2099-03-15', null, -11600, -1600, :BILL::uuid),
             (:LATER::uuid, 'later', date '2099-03-16', null, -4640, -640, :BILL::uuid)) v (id, ext, day, guests, total, tax, refund_of)
cross join lateral app.pos_sales_batch(:TA, :LOC, v.day) x;
insert into public.sale_line (tenant_id, location_id, source_id, batch_id, ticket_id, menu_item_id, qty, unit_price, discount, tax, net)
select :TA, :LOC, t.source_id, t.batch_id, t.id, m.item, m.qty, m.price, m.disc, m.tax, m.net
from public.sale_ticket t
join (values (:BILL::uuid, :X::uuid, 1, 11600, 0, 1600, 11600), (:BILL::uuid, :Z::uuid, 1, 5800, 1160, 640, 4640),
             (:SAME::uuid, :X::uuid, -1, 11600, 0, -1600, -11600),
             (:LATER::uuid, :Z::uuid, -1, 5800, 0, -640, -4640)) m (ticket, item, qty, price, disc, tax, net) on m.ticket = t.id;

create function pg_temp.day(d date) returns text language sql as $$
  select row(net_sales, discounts, cost_of_goods, sales_no_recipe, is_import, is_negative)::text
  from app.income_statement_days('aaaaaaaa-0000-7000-8000-000000001687', array['a1a1a1a1-0000-7000-8000-000000001687']::uuid[], d, d)
$$;
create function pg_temp.dishes(f date, t date) returns text language sql as $$
  select string_agg(row(name, trim_scale(units), net_sales, cost)::text, ' ' order by name)
  from app.dish_performance('aaaaaaaa-0000-7000-8000-000000001687', array['a1a1a1a1-0000-7000-8000-000000001687']::uuid[], f, t)
$$;

select is((select string_agg(row(business_date, net_sales, tickets, guests, discounts)::text, ' ' order by business_date)
           from app.v_daily_sales where tenant_id = :TA),
          '(2099-03-15,4640,1,2,1160) (2099-03-16,-4640,0,0,0)', 'the daily sales are net, a refund is no ticket');
select is(pg_temp.day('2099-03-15'), '(4000,1000,3000,4000,f,f)',
          'the statement: the taco''s money is off and its food is not; the discount and the sales with no recipe are the sales''');
select is(pg_temp.day('2099-03-16'), '(-4000,0,0,-4000,f,f)', 'a day with only a refund: a Tamal day, below zero, no cost back');
select is(pg_temp.dishes('2099-03-15', '2099-03-15'), '(Ensalada,1,4000,0) (Taco,0,0,3000)',
          'a dish refunded whole keeps its row: it cost what it cost');
select is(pg_temp.dishes('2099-03-15', '2099-03-16'), '(Taco,0,0,3000)', 'the salad cost nothing and nothing of it was kept');
select is(pg_temp.dishes('2099-03-16', '2099-03-16'), null, 'the day of the refund alone has no dish sold');

-- a refund goes with its bill
select app.pos_sales_remove(:TA, :BILL);
select is((select count(*) from public.sale_ticket where tenant_id = :TA), 0::bigint, 'the bill''s facts out, its refunds'' too');

select * from finish();
rollback;
