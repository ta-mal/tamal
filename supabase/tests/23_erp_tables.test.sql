-- TM-122: the ERP tables (docs/tamal/02-data-model.md section 4). Layers: schema, trigger, policy.
-- 10_isolation runs tenant, location and permission isolation over every table with generated
-- rows; this file states what is particular to the ERP tables on the El Güero seed.
begin;
select * from no_plan();

-- El Güero: tenant, Centro, Longaniza (an ingredient the seed keeps no stock of)
create temp table g (t uuid, loc uuid, ing uuid);
insert into g values ('03299e41-28bd-5779-bcc6-0e5e76580fad', '705e8e51-376b-5785-adbb-405eff4e2a22',
                      'fbec1c62-0a4e-5537-9b17-5f57eab8e610');
grant select on g to authenticated;

create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', (select t from g), 'location_ids', null,
                            'app_role', app_role, 'session', session)::text
$$;

-- how many rows of a table a member with these claims reads
create function pg_temp.seen(claims text, tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select count(*) from public.%I', tbl) into n;
  reset role;
  return n;
end $$;

-- Alerts speak the contract's vocabulary (tamal_contracts.finance.Alert) ----------------------
select has_column('public', 'alert', 'kind', 'alert has `kind` (AlertKind)');
select hasnt_column('public', 'alert', 'rule', 'alert no longer has `rule`');

select lives_ok($$
  insert into public.alert (tenant_id, location_id, kind, ingredient_id, as_of, value, threshold, title_es, body_es)
  select t, loc, 'low_stock', ing, current_date, 2, 5, 'Queda poca longaniza', 'Quedan 2 kg; el mínimo es 5 kg.' from g
$$, 'a low-stock alert names its ingredient and its location');

select throws_ok($$
  insert into public.alert (tenant_id, location_id, kind, as_of, value, threshold) select t, loc, 'inventory_variance', current_date, 900, 500 from g
$$, '23514', null, 'a variance alert needs its count');

select is((select severity::text from public.alert where kind = 'low_stock' and ingredient_id = (select ing from g)),
          'warning', 'severity defaults to warning');

select lives_ok($$
  update public.alert set status = 'resolved' where kind = 'low_stock' and ingredient_id = (select ing from g)
$$, 'an alert whose condition went away is resolved');

select throws_ok($$
  update public.alert set status = 'dismissed' where kind = 'low_stock' and ingredient_id = (select ing from g)
$$, '23514', null, '`dismissed` is not a status of the contract');

select throws_ok($$
  insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold, old_unit_price, new_unit_price, avg_unit_price)
  select t, 'price_jump', ing, current_date, 20, 15, 10, 12, 10 from g
$$, '23514', null, '`price_jump` is now `price_increase`');

select lives_ok($$
  insert into public.alert (tenant_id, kind, ingredient_id, as_of, value, threshold, old_unit_price, new_unit_price, avg_unit_price, urgent)
  select t, 'price_increase', ing, current_date - 1, 20, 15, 10, 12, 10, true from g
$$, 'an urgent price increase');

select is((select severity::text from public.alert where kind = 'price_increase' and as_of = current_date - 1
           and ingredient_id = (select ing from g)), 'urgent', 'an urgent alert has severity urgent');

-- Purchases start as drafts --------------------------------------------------------------------
select lives_ok($$
  insert into public.purchase_doc (tenant_id, location_id, kind, status) select t, loc, 'nota_photo', 'draft' from g
$$, 'a draft purchase may not know its supplier yet');

select throws_ok($$
  insert into public.purchase_doc (tenant_id, location_id, kind, status) select t, loc, 'nota_photo', 'confirmed' from g
$$, '23514', null, 'a confirmed purchase names its supplier');

-- The stock ledger is append-only and explains stock on hand ------------------------------------
insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, unit_cost, value, occurred_at,
                                   business_date, source_type, source_id, source_line_id)
select t, loc, ing, 'purchase'::app.stock_movement_kind, 10000, 0.17, 170000, now(), current_date, 'purchase', gen_random_uuid(), gen_random_uuid() from g
union all
select t, loc, ing, 'waste', -3000, 0.17, -51000, now(), current_date, 'waste', gen_random_uuid(), gen_random_uuid() from g;

select is((select on_hand from public.stock_level where ingredient_id = (select ing from g) and location_id = (select loc from g)),
          7000::numeric, 'stock on hand is the sum of the movements');

select is((select count(*) from public.stock_level l
           where l.on_hand is distinct from (select coalesce(sum(m.qty_delta), 0) from public.stock_movement m
                                             where m.tenant_id = l.tenant_id and m.location_id = l.location_id
                                               and m.ingredient_id = l.ingredient_id)),
          0::bigint, 'every stock level equals the sum of its ledger');

select throws_ok($$ update public.stock_movement set qty_delta = 0 $$, '42501', null, 'what a movement moved is never updated');
select throws_ok($$ update public.stock_movement set unit_cost = 1, business_date = business_date - 1 $$, '42501', null,
                 'nor its day beside its cost: only the cost can be corrected (TM-1470)');
select throws_ok($$ delete from public.stock_movement $$, '42501', null, 'a movement is never deleted');

create temp table sale_line_id as select gen_random_uuid() as id;
select lives_ok($$
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, occurred_at, business_date,
                                     source_type, source_id, source_line_id)
  select t, loc, ing, 'sale', -120, now(), current_date, 'order_line', gen_random_uuid(), (select id from sale_line_id) from g
$$, 'a sale discounts its line');
select throws_ok($$
  insert into public.stock_movement (tenant_id, location_id, ingredient_id, kind, qty_delta, occurred_at, business_date,
                                     source_type, source_id, source_line_id)
  select t, loc, ing, 'sale', -120, now(), current_date, 'order_line', gen_random_uuid(), (select id from sale_line_id) from g
$$, '23505', null, 'replaying the same sale line cannot discount twice');

-- A blind count: who counts does not see what is expected ---------------------------------------
-- The counts below are of this file's own rows: set the seeded count aside (rolled back at the end).
delete from public.stock_count_expected;
delete from public.stock_count_line;
delete from public.stock_count;
insert into public.stock_count (tenant_id, location_id, status, started_at, started_by)
select t, loc, 'open', now(), gen_random_uuid() from g;
insert into public.stock_count_line (tenant_id, location_id, count_id, ingredient_id)
select g.t, g.loc, c.id, g.ing from g join public.stock_count c on c.tenant_id = g.t;
insert into public.stock_count_expected (tenant_id, location_id, count_line_id, expected_qty)
select l.tenant_id, l.location_id, l.id, 7000 from public.stock_count_line l join g on g.t = l.tenant_id;

select is(pg_temp.seen(pg_temp.claims('kitchen', 'pin'), 'stock_count_line'), 1::bigint, 'the kitchen sees the lines it counts');
select is(pg_temp.seen(pg_temp.claims('kitchen', 'pin'), 'stock_count_expected'), 0::bigint,
          'the kitchen does not see the expected quantities');
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'stock_count_expected'), 1::bigint,
          'a manager sees the expected quantities');

-- Expenses and payroll are for finance.read, by account -----------------------------------------
delete from public.expense;  -- the seeded ones, as above
insert into public.expense_category (tenant_id, name, kind) select t, 'Gas', 'variable' from g
on conflict (tenant_id, name) do nothing;  -- TM-193: the default categories may be there
insert into public.expense (tenant_id, location_id, category_id, amount, business_date)
select g.t, g.loc, c.id, 85000, current_date from g join public.expense_category c on c.tenant_id = g.t and c.name = 'Gas';

select is(pg_temp.seen(pg_temp.claims('owner', 'account'), 'expense'), 1::bigint, 'the owner reads expenses');
select is(pg_temp.seen(pg_temp.claims('owner', 'pin'), 'expense'), 0::bigint, 'not by PIN');
select is(pg_temp.seen(pg_temp.claims('manager', 'account'), 'expense'), 0::bigint, 'a manager does not read expenses');

-- Capture usage is the backend's ---------------------------------------------------------------
select is(obj_description('public.capture_usage'::regclass, 'pg_class'), 'rls_class=X', 'capture usage is backend-only');

select * from finish();
rollback;
