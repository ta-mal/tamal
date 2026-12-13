-- TM-562 (from the security review of #561): what the storeroom cost is costing data.
--
-- 20261203090000_erp_tables.sql asked only for inventory.read on the stock ledger, waste and
-- production, and the kitchen holds inventory.read. So a kitchen session reading those tables
-- directly (REST, as `authenticated`) read stock_movement.unit_cost and value,
-- waste_entry.value and production_batch.unit_cost. RLS filters rows, not columns, so the money
-- moves where only costing.read reaches it, as stock_count_expected already does for a count:
--
-- 1. The stock ledger, whole, asks for costing.read. Besides its unit_cost and value, its rows
--    add up to a dish's recipe: a sale line's movements (source order_line) and a dish's waste
--    (source waste) take each ingredient in the recipe's quantity, which TM-555 hid on
--    modifier_option_effect and recipe_line. The kitchen still reads stock on hand (stock_level),
--    counts, waste and production. Accepted: on_hand moves with each sale, so reading it before
--    and after one sale still shows what that sale took (docs/decisions/data-model.md).
-- 2. What a waste entry cost (value, centavos) moves to waste_entry_cost, and what a production
--    batch cost (unit_cost, pesos per base unit) to production_batch_cost: one row per entry or
--    batch, in its location, only when the cost is known (the column was nullable). Both ask for
--    costing.read. The kitchen keeps reading waste_entry and production_batch without the money.
--
-- Who reads what: owner, admin, manager and support hold costing.read (by account or, for owner
-- and manager, by PIN), so they read everything as before, the costs now through the two new
-- tables. Kitchen, cashier and waiter read no ledger row and no cost; a claim without app_role
-- reads nothing. Writes stay the backend's (service role).

-- 1. The ledger -------------------------------------------------------------------------------------
-- TODO: #564 the contract still gives GET /v1/inventory/movements to inventory.read
comment on table public.stock_movement is 'rls_class=L;loc_col=location_id';
select app.require_permission('public.stock_movement', 'costing.read');

-- 2. What waste cost ----------------------------------------------------------------------------
alter table public.waste_entry add constraint waste_entry_location_key unique (tenant_id, location_id, id);

create table public.waste_entry_cost (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  waste_entry_id uuid not null,
  value bigint not null check (value >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, waste_entry_id),
  -- the cost is in its entry's location
  foreign key (tenant_id, location_id, waste_entry_id)
    references public.waste_entry (tenant_id, location_id, id) on delete restrict
);
select app.tag('public.waste_entry_cost', 'unit=centavos', array['value']);
select app.finish_table('public.waste_entry_cost', 'location', 'location_id');
select app.require_permission('public.waste_entry_cost', 'costing.read');

insert into public.waste_entry_cost (tenant_id, location_id, waste_entry_id, value, created_at)
select tenant_id, location_id, id, value, created_at from public.waste_entry where value is not null;
alter table public.waste_entry drop column value;

-- 3. What production cost -----------------------------------------------------------------------
alter table public.production_batch add constraint production_batch_location_key unique (tenant_id, location_id, id);

create table public.production_batch_cost (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  production_batch_id uuid not null,
  unit_cost numeric(20, 6) not null check (unit_cost >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, production_batch_id),
  -- the cost is in its batch's location
  foreign key (tenant_id, location_id, production_batch_id)
    references public.production_batch (tenant_id, location_id, id) on delete restrict
);
select app.tag('public.production_batch_cost', 'unit=pesos_per_base_unit', array['unit_cost']);
select app.finish_table('public.production_batch_cost', 'location', 'location_id');
select app.require_permission('public.production_batch_cost', 'costing.read');

insert into public.production_batch_cost (tenant_id, location_id, production_batch_id, unit_cost, created_at)
select tenant_id, location_id, id, unit_cost, created_at from public.production_batch where unit_cost is not null;
alter table public.production_batch drop column unit_cost;
