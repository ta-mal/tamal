-- TM-562 (from the security review of #561). Layers: schema, policy. What the storeroom cost is
-- costing data: the stock ledger (its unit_cost and value, and its sale and waste rows, which add up
-- to a dish's recipe), what a waste entry cost and what a production batch cost. A person's session
-- (REST, as `authenticated`) reads them only with costing.read: owner, manager, admin and support,
-- by account or by PIN. A kitchen login keeps the quantities it works with: waste and production
-- without their money (and stock on hand, stock_level). A cashier or a waiter reads none of them.
-- 10_isolation runs the rules over every claim shape with generated rows; this file states them on
-- the El Güero seed.
begin;
select * from no_plan();

-- where the money lives -----------------------------------------------------------------------
select is(obj_description('public.stock_movement'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=costing.read', 'the stock ledger asks for costing.read');
select is(obj_description('public.waste_entry_cost'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=costing.read', 'what a waste entry cost asks for costing.read');
select is(obj_description('public.production_batch_cost'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=costing.read', 'what a production batch cost asks for costing.read');
select is(obj_description('public.waste_entry'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=inventory.read', 'waste stays readable with inventory.read');
select is(obj_description('public.production_batch'::regclass, 'pg_class'),
          'rls_class=L;loc_col=location_id;perm=inventory.read', 'production stays readable with inventory.read');
select hasnt_column('public', 'waste_entry', 'value', 'waste_entry holds no money');
select hasnt_column('public', 'production_batch', 'unit_cost', 'production_batch holds no money');

-- The money a kitchen login can still read is the menu's sale prices: every money column of a table
-- that asks for no permission, or for one the kitchen holds. A new cost column there fails this.
select is((select string_agg(c.relname || '.' || a.attname, ', ' order by c.relname, a.attname)
           from pg_attribute a join pg_class c on c.oid = a.attrelid
           where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and a.attnum > 0 and not a.attisdropped
             and col_description(c.oid, a.attnum) ~ '^unit=(centavos|pesos_)'
             and has_table_privilege('authenticated', c.oid, 'select')
             and obj_description(c.oid, 'pg_class') !~ '^rls_class=(X|LP)'
             and coalesce(substring(obj_description(c.oid, 'pg_class') from 'perm=([a-z_.]+)'), 'catalog.read')
                 = any (app.role_permissions('kitchen'))),
          'menu_item.min_price, menu_item_price.price_gross, modifier_link.price_delta, modifier_option.price_delta',
          'the only money a kitchen login can read is the menu''s sale prices (and an open-price dish''s floor, #750)');

-- how many of El Güero's rows of a table a member with these claims reads ----------------------
create function pg_temp.seen(claims text, tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute 'set local role authenticated';
  perform set_config('request.jwt.claims', claims, true);
  execute format('select count(*) from public.%I', tbl) into n;
  reset role;
  return n;
end $$;

create function pg_temp.claims(app_role text, session text) returns text language sql as $$
  select jsonb_build_object('role', 'authenticated', 'tenant_id', '03299e41-28bd-5779-bcc6-0e5e76580fad',
                            'location_ids', null, 'app_role', app_role, 'session', session)::text
$$;

-- who should read each table: the costing tables only with costing.read, waste and production with
-- inventory.read (the kitchen too). A PIN session never holds costing.read (#643, proposed).
create temp table member (app_role text, session text, costing boolean, inventory boolean);
insert into member values
  ('owner', 'account', true, true), ('manager', 'account', true, true), ('admin', 'account', true, true),
  ('support', 'account', true, true), ('owner', 'pin', false, true), ('manager', 'pin', false, true),
  ('kitchen', 'account', false, true), ('kitchen', 'pin', false, true),
  ('cashier', 'account', false, false), ('waiter', 'account', false, false),
  ('cashier', 'pin', false, false), ('waiter', 'pin', false, false);

create function pg_temp.seeded(tbl text) returns bigint language plpgsql as $$
declare n bigint;
begin
  execute format('select count(*) from public.%I where tenant_id = %L', tbl, '03299e41-28bd-5779-bcc6-0e5e76580fad') into n;
  return n;
end $$;

create temp table seed as
select t.name, t.costing, pg_temp.seeded(t.name) as n
from (values ('stock_movement', true), ('waste_entry_cost', true), ('production_batch_cost', true),
             ('waste_entry', false), ('production_batch', false)) t(name, costing);

select is((select string_agg(name, ',' order by name) from seed where n = 0), null,
          'the seed has rows of every table to read');

create temp table outcome as
select m.app_role, m.session, s.name, s.n as seed,
       case when s.costing then m.costing else m.inventory end as reads,
       pg_temp.seen(pg_temp.claims(m.app_role, m.session), s.name) as seen
from member m cross join seed s;

select is((select string_agg(app_role || '/' || session || ':' || name, ',' order by app_role, session, name)
           from outcome where not reads and seen <> 0), null,
          'a kitchen, cashier or waiter login and any PIN session read no stock movement and no cost; a cashier or waiter no waste or production either');
select is((select string_agg(app_role || '/' || session || ':' || name, ',' order by app_role, session, name)
           from outcome where reads and seen <> seed), null,
          'owner, manager, admin and support accounts read every row; the kitchen and a PIN session every waste entry and production batch');
select is((select string_agg(name, ',' order by name) from seed
           where pg_temp.seen('{"role":"authenticated","tenant_id":"03299e41-28bd-5779-bcc6-0e5e76580fad","location_ids":null}', name) <> 0),
          null, 'a claim without app_role reads none of them (fail-closed)');
select is((select string_agg(name, ',' order by name) from seed
           where pg_temp.seen('{"role":"authenticated","tenant_id":"aaaaaaaa-0000-7000-8000-000000000009","location_ids":null,"app_role":"owner","session":"account"}', name) <> 0),
          null, 'the owner of another tenant reads none of El Güero''s');

-- One cost per entry or batch, never negative, in its row's location --------------------------
select throws_ok($$
  insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value)
  select tenant_id, location_id, waste_entry_id, 1 from public.waste_entry_cost limit 1
$$, '23505', null, 'a waste entry has one cost');
select throws_ok($$
  insert into public.production_batch_cost (tenant_id, location_id, production_batch_id, unit_cost)
  select tenant_id, location_id, production_batch_id, 1 from public.production_batch_cost limit 1
$$, '23505', null, 'a production batch has one cost');
select throws_ok($$ update public.waste_entry_cost set value = -1 $$, '23514', null, 'a waste cost is never negative');
select throws_ok($$ update public.production_batch_cost set unit_cost = -1 $$, '23514', null, 'a batch cost is never negative');

-- the seeded costs set aside (rolled back at the end), so each entry and batch can take a new one
delete from public.waste_entry_cost;
delete from public.production_batch_cost;
select throws_ok($$
  insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value)
  select w.tenant_id, 'fdda5e3b-6bcd-5c48-a6de-f524be37463e', w.id, 100 from public.waste_entry w
  where w.tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad' and w.location_id <> 'fdda5e3b-6bcd-5c48-a6de-f524be37463e' limit 1
$$, '23503', null, 'a waste cost is in its entry''s location');
select throws_ok($$
  insert into public.production_batch_cost (tenant_id, location_id, production_batch_id, unit_cost)
  select b.tenant_id, 'fdda5e3b-6bcd-5c48-a6de-f524be37463e', b.id, 0.5 from public.production_batch b
  where b.tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad' and b.location_id <> 'fdda5e3b-6bcd-5c48-a6de-f524be37463e' limit 1
$$, '23503', null, 'a batch cost is in its batch''s location');
select lives_ok($$
  insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value)
  select w.tenant_id, w.location_id, w.id, 100 from public.waste_entry w
  where w.tenant_id = '03299e41-28bd-5779-bcc6-0e5e76580fad' limit 1
$$, 'a waste cost in its entry''s location is stored');

select * from finish();
rollback;
