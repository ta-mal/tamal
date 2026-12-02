-- TM-121: the POS tables (docs/tamal/02-data-model.md section 3; decision T9 of 01-architecture).
--
-- What the existing schema could not hold: who works the floor, where people sit, where a ticket
-- prints, modifier groups, paired devices, open orders with split checks, cash shifts, and the
-- change feed a device pulls. The fact tables (sale_ticket, sale_line, payment) are not touched:
-- the backend projects a closed order into them (a later ticket).
--
-- Rules of this file:
-- 1. A POS device generates the ids of what it creates, so every `id` here accepts a client value
--    (the default only serves rows the backend creates).
-- 2. Inside one document (an order with its checks, lines, payments and events) references are
--    real foreign keys. A reference a device sends to something outside the document (a staff
--    member, a menu item, a table, a station, a device, a shift, another order) is stored as it
--    was sent, with no foreign key: the server never refuses a sale that already happened, it
--    stores it and flags it (03-api-contract section 5).
-- 3. A check constraint repeats a rule the contract (tamal_contracts) already validates, so a
--    document that passed validation is not refused here. Two rules are the database's own and
--    the push has to meet them: no text column is blank (app.finish_table, as everywhere), and
--    a closed or cancelled order carries its time.
-- 4. Devices never reach the database: /v1/pos/* authenticates the device token in the backend
--    (pos_device.token_hash) and writes with the service role. The policies below are for a
--    person's session (the `authenticated` role), and add the role check of
--    tamal_contracts.permissions on top of the tenant and location filters.

-- Permissions --------------------------------------------------------------------------------
-- The role-to-permission table of tamal_contracts.permissions, for policies. A pytest compares
-- the two (packages/contracts/tests/test_role_permissions_db.py). The argument is text, not
-- app.member_role, so an unknown or absent role simply has no permission.
create function app.role_permissions(role_name text) returns text[]
language sql immutable set search_path = ''
as $$
  with all_perms(perms) as (select array[
    'pos.sell', 'pos.pay', 'pos.void', 'pos.discount', 'pos.reopen', 'pos.shift', 'pos.cash_movement',
    'catalog.read', 'catalog.write', 'staff.manage', 'devices.manage', 'settings.manage',
    'inventory.read', 'inventory.write', 'inventory.count', 'inventory.waste',
    'purchasing.read', 'purchasing.write', 'costing.read', 'finance.read', 'finance.write',
    'reports.read', 'alerts.read'])
  select case role_name
    when 'owner' then perms
    when 'admin' then perms
    -- a manager runs the floor and the storeroom but does not see profit or change settings
    when 'manager' then (select array_agg(p order by o) from unnest(perms) with ordinality u(p, o)
                         where p not in ('finance.read', 'finance.write', 'settings.manage'))
    when 'cashier' then array['pos.sell', 'pos.pay', 'pos.shift', 'pos.cash_movement', 'catalog.read', 'inventory.waste']
    when 'waiter' then array['pos.sell', 'catalog.read']
    when 'kitchen' then array['catalog.read', 'inventory.read', 'inventory.count', 'inventory.waste']
    when 'support' then array['catalog.read', 'inventory.read', 'purchasing.read', 'costing.read', 'reports.read', 'alerts.read']
    else '{}'::text[]
  end
  from all_perms
$$;

-- True when the session's `app_role` claim (spec 7.3 of the MR-10 design; issued from
-- membership.role) holds the permission. Fail-closed like the location helpers: no claim, an
-- unknown role or an unknown permission is false. Policies call it as (select app.has_permission(...)).
create function app.has_permission(perm text) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(perm = any (app.role_permissions(auth.jwt() ->> 'app_role')), false)
$$;

grant execute on function app.role_permissions(text), app.has_permission(text) to authenticated, service_role;

-- Adds a permission to the select policy app.finish_table wrote, and records it in the table
-- comment (rls_class=L;loc_col=location_id;perm=reports.read). For class T, L and F tables.
create function app.require_permission(rel regclass, perm text) returns void
language plpgsql set search_path = ''
as $$
declare
  note constant text := obj_description(rel, 'pg_class');
  mode constant text := case substring(note from 'rls_class=([A-Z]+)')
    when 'T' then 'tenant' when 'L' then 'location' when 'F' then 'full' end;
begin
  if perm is null or not (perm = any (app.role_permissions('owner'))) then
    raise exception 'unknown permission %', perm;
  end if;
  if mode is null or note like '%perm=%' or rel = 'public.tenant'::regclass then
    raise exception '% must be a class T, L or F table without a permission', rel;
  end if;
  execute format('drop policy rls_select on %s', rel);
  execute format('create policy rls_select on %s for select to authenticated using (%s and (select app.has_permission(%L)))',
                 rel, app.rls_select_expr(rel, mode, substring(note from 'loc_col=([a-z_]+)')), perm);
  execute format('comment on table %s is %L', rel, note || ';perm=' || perm);
end
$$;

-- Enums ----------------------------------------------------------------------------------------
create type app.station_kind as enum ('kitchen', 'bar', 'other');
create type app.device_platform as enum ('ios', 'android', 'macos', 'windows', 'web');
create type app.order_status as enum ('open', 'closed', 'cancelled');
create type app.split_mode as enum ('none', 'by_item', 'equal');
create type app.check_status as enum ('open', 'paid');
create type app.order_event_kind as enum (
  'opened', 'sent', 'table_changed', 'waiter_changed', 'split_changed', 'merged_in', 'merged_out',
  'precheck_printed', 'closed', 'receipt_printed', 'reopened', 'cancelled');
create type app.shift_status as enum ('open', 'closed');
create type app.cash_movement_kind as enum ('cash_in', 'cash_out', 'withdrawal', 'correction');

-- Changes to existing tables -----------------------------------------------------------------
-- Business date of a late-night sale, and the receipt header (tamal_contracts.identity.ReceiptHeader).
alter table public.location
  add column business_day_cutoff time not null default '05:00',
  add column receipt jsonb not null default '{}',
  add constraint location_receipt_is_object check (jsonb_typeof(receipt) = 'object');
select app.tag('public.location', 'shape=tamal_contracts.identity.ReceiptHeader', array['receipt']);

alter table public.menu_category
  add column sort_order int not null default 0,
  add column is_active boolean not null default true;

-- The station a ticket prints at and "sold out today" depend on the location, so they are in
-- menu_item_location below, not here.
alter table public.menu_item
  add column short_name text check (char_length(short_name) <= 24),
  add column sort_order int not null default 0,
  add column sku text;
select app.add_text_checks('public.menu_item');

-- POS people. `role` stays the free text an import brings ("mesero"); `pos_role` is the Tamal
-- role and is null for someone who only exists in imported sales. The PIN columns hold the
-- PBKDF2-SHA256 verifier a device checks offline (tamal_contracts.identity.PinVerifier).
alter table public.staff
  add column pos_role app.member_role,
  add column is_active boolean not null default true,
  add column user_id uuid references public.app_user (id) on delete restrict,
  add column pin_salt bytea,
  add column pin_hash bytea,
  add column pin_iterations int,
  add constraint staff_pin_complete check (num_nonnulls(pin_salt, pin_hash, pin_iterations) in (0, 3)),
  add constraint staff_pin_iterations_min check (pin_iterations >= 100000);
-- One staff row per login in a tenant (Me.staff_id).
create unique index staff_user_key on public.staff (tenant_id, user_id);
-- The PIN columns are never readable by a person's session, only by the backend.
revoke select on public.staff from authenticated;
grant select (id, tenant_id, location_id, source_id, external_id, batch_id, display_name, role, pos_role,
              is_active, user_id, created_at, updated_at, version)
  on public.staff to authenticated;

-- Setup: stations, floor, modifiers -----------------------------------------------------------
create table public.prep_station (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  name text not null check (char_length(name) <= 120),
  kind app.station_kind not null default 'kitchen',
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  -- lets a row that names a station prove it is in the same location
  unique (tenant_id, id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index prep_station_location_idx on public.prep_station (tenant_id, location_id);
select app.finish_table('public.prep_station', 'location', 'location_id');

-- What a menu item is at one location: where its ticket prints and whether it is sold out ("86").
-- No row means: prints nowhere, available. The price is menu_item_price.
create table public.menu_item_location (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  menu_item_id uuid not null,
  station_id uuid,
  is_available boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, menu_item_id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, menu_item_id) references public.menu_item (tenant_id, id) on delete restrict,
  foreign key (tenant_id, station_id, location_id)
    references public.prep_station (tenant_id, id, location_id) on delete restrict
);
create index menu_item_location_location_idx on public.menu_item_location (tenant_id, location_id);
create index menu_item_location_station_idx on public.menu_item_location (tenant_id, station_id);
select app.finish_table('public.menu_item_location', 'location', 'location_id');

create table public.dining_area (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  name text not null check (char_length(name) <= 120),
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index dining_area_location_idx on public.dining_area (tenant_id, location_id);
select app.finish_table('public.dining_area', 'location', 'location_id');

create table public.dining_table (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  area_id uuid not null,
  label text not null check (char_length(label) <= 20),
  seats int check (seats >= 1),
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  -- a table is in its area's location
  foreign key (tenant_id, area_id, location_id)
    references public.dining_area (tenant_id, id, location_id) on delete restrict
);
create index dining_table_location_idx on public.dining_table (tenant_id, location_id);
-- An archived table frees its label.
create unique index dining_table_label_key on public.dining_table (tenant_id, area_id, label) where is_active;
select app.finish_table('public.dining_table', 'location', 'location_id');

-- Modifier groups are tenant-level, like the menu they hang from. The existing modifier_link
-- (an item used as a modifier of another item) stays for imported data.
create table public.modifier_group (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  name text not null check (char_length(name) <= 120),
  min_select int not null default 0 check (min_select >= 0),
  max_select int not null default 1 check (max_select >= 1),
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint modifier_group_select_range check (min_select <= max_select)
);
select app.finish_table('public.modifier_group', 'tenant');

create table public.modifier_option (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  group_id uuid not null,
  name text not null check (char_length(name) <= 120),
  price_delta bigint not null default 0,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, group_id) references public.modifier_group (tenant_id, id) on delete restrict
);
create index modifier_option_group_idx on public.modifier_option (tenant_id, group_id);
select app.tag('public.modifier_option', 'unit=centavos', array['price_delta']);
select app.finish_table('public.modifier_option', 'tenant');

-- What choosing an option does to the recipe: "+30 ml of oat milk", "-1 tortilla".
create table public.modifier_option_effect (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  option_id uuid not null,
  ingredient_id uuid not null,
  qty_delta numeric(18, 6) not null check (qty_delta <> 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, option_id, ingredient_id),
  foreign key (tenant_id, option_id) references public.modifier_option (tenant_id, id) on delete restrict,
  foreign key (tenant_id, ingredient_id) references public.ingredient (tenant_id, id) on delete restrict
);
create index modifier_option_effect_ingredient_idx on public.modifier_option_effect (tenant_id, ingredient_id);
select app.tag('public.modifier_option_effect', 'unit=quantity', array['qty_delta']);
select app.finish_table('public.modifier_option_effect', 'tenant');

create table public.menu_item_modifier_group (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  menu_item_id uuid not null,
  group_id uuid not null,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, menu_item_id, group_id),
  foreign key (tenant_id, menu_item_id) references public.menu_item (tenant_id, id) on delete restrict,
  foreign key (tenant_id, group_id) references public.modifier_group (tenant_id, id) on delete restrict
);
create index menu_item_modifier_group_group_idx on public.menu_item_modifier_group (tenant_id, group_id);
select app.finish_table('public.menu_item_modifier_group', 'tenant');

-- Staff at a location --------------------------------------------------------------------------
-- staff.location_id stays for imported staff; a POS person is linked to each location they work
-- at. pin_lookup answers "does someone here already use this PIN": the backend derives it from the
-- PIN with a secret that is the same for everyone at the location, so equal PINs give equal
-- values. It is never sent to a device and never readable by a person's session.
-- staff_is_active mirrors staff.is_active (two triggers) so the unique index can leave archived
-- people out: a PIN is unique among the active staff of a location.
create table public.staff_location (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  staff_id uuid not null,
  location_id uuid not null,
  pin_lookup bytea,
  staff_is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, staff_id, location_id),
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete restrict,
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index staff_location_location_idx on public.staff_location (tenant_id, location_id);
create unique index staff_location_pin_key on public.staff_location (tenant_id, location_id, pin_lookup)
  where staff_is_active;
select app.finish_table('public.staff_location', 'location', 'location_id');
revoke select on public.staff_location from authenticated;
grant select (id, tenant_id, staff_id, location_id, staff_is_active, created_at, updated_at, version)
  on public.staff_location to authenticated;

create function app.staff_location_mirror_active() returns trigger
language plpgsql set search_path = ''
as $$
begin
  -- an unknown staff_id keeps the default and fails on the foreign key
  new.staff_is_active := coalesce(
    (select s.is_active from public.staff s where s.tenant_id = new.tenant_id and s.id = new.staff_id), true);
  return new;
end
$$;
create trigger staff_location_mirror_active before insert or update on public.staff_location
  for each row execute function app.staff_location_mirror_active();

-- Re-activating someone whose PIN was taken meanwhile fails on staff_location_pin_key.
create function app.staff_push_active() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.staff_location sl set staff_is_active = new.is_active
  where sl.tenant_id = new.tenant_id and sl.staff_id = new.id;
  return null;
end
$$;
create trigger staff_push_active after update of is_active on public.staff
  for each row when (old.is_active is distinct from new.is_active) execute function app.staff_push_active();

-- Devices ------------------------------------------------------------------------------------
-- A paired device. `id` is the id the device generated for itself. token_hash is the SHA-256 of
-- the bearer token (the token is random, so a fast hash is enough); the backend finds the device
-- by it, so it is unique across tenants. A folio prefix is never reused in a location, not even
-- after its device is un-paired: folios must stay unambiguous.
create table public.pos_device (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  name text not null check (char_length(name) <= 120),
  platform app.device_platform not null,
  app_version text not null,
  folio_prefix text not null check (folio_prefix ~ '^[A-Z0-9]{1,6}$'),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  paired_by uuid not null references public.app_user (id) on delete restrict,
  paired_at timestamptz not null default now(),
  last_seen_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id, folio_prefix),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_device_paired_by_idx on public.pos_device (paired_by);
select app.finish_table('public.pos_device', 'location', 'location_id');
select app.require_permission('public.pos_device', 'devices.manage');
revoke select on public.pos_device from authenticated;
grant select (id, tenant_id, location_id, name, platform, app_version, folio_prefix, paired_by, paired_at,
              last_seen_at, revoked_at, created_at, updated_at, version)
  on public.pos_device to authenticated;

-- The short code a manager reads out to pair a device. POST /v1/devices/pair has only the code,
-- no tenant, so a code that can still be used is unique across tenants: the backend picks another
-- one when the insert collides, and deletes codes that expired unused.
create table public.device_pairing_code (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  code_hash text not null check (code_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  used_at timestamptz,
  created_by uuid not null references public.app_user (id) on delete restrict,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index device_pairing_code_location_idx on public.device_pairing_code (tenant_id, location_id);
create index device_pairing_code_created_by_idx on public.device_pairing_code (created_by);
create unique index device_pairing_code_unused_key on public.device_pairing_code (code_hash) where used_at is null;
select app.finish_table('public.device_pairing_code', 'backend');

-- Guards for facts ---------------------------------------------------------------------------
-- BEFORE UPDATE guard for rows whose facts are fixed when they are written (03-api-contract
-- section 5, merge rules). Trigger arguments:
--   1      columns that may change at any time, comma-separated ('' for none)
--   2..n   'guard:col,col,...': these columns may change only while column `guard` of the stored
--          row is null (a void, a reversal or a close is set once; the first one wins)
-- updated_at and version always may change. A change to any other column raises 42501.
create function app.guard_fact_update() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  allowed text[] := array['updated_at', 'version'] || string_to_array(tg_argv[0], ',');
  col text;
begin
  for i in 1 .. tg_nargs - 1 loop
    if jsonb_typeof(o -> split_part(tg_argv[i], ':', 1)) = 'null' then
      allowed := allowed || string_to_array(split_part(tg_argv[i], ':', 2), ',');
    end if;
  end loop;
  select k into col from jsonb_object_keys(n) k
  where (o -> k) is distinct from (n -> k) and not (k = any (allowed))
  order by k limit 1;
  if col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501';
  end if;
  return new;
end
$$;

-- Lines and payments are never removed: a mistake is a void or a reversal.
create function app.block_delete() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% rows are never deleted', tg_table_name using errcode = '42501';
end
$$;

-- Orders -------------------------------------------------------------------------------------
-- The live, mergeable documents of tamal_contracts.pos. opened_by, assigned_to, device_id,
-- table_id and merged_into_order_id are stored as the device sent them (rule 2 above).
-- client_updated_at is the device clock at its last local change, what "last writer wins"
-- compares; updated_at is the server's. change_seq is the location's sync sequence at the last
-- server-side change (app.next_sync_seq): the pull reads orders with change_seq above its cursor.
-- The folio is a human number issued offline, so it is indexed but not unique: a device that
-- lost its counter can repeat one, and that sale still has to be stored.
create table public.pos_order (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  business_date date not null,
  folio text not null check (char_length(folio) <= 20),
  channel app.sale_channel not null,
  table_id uuid,
  table_label text,
  guests int check (guests >= 1),
  status app.order_status not null default 'open',
  split_mode app.split_mode not null default 'none',
  reopen_count int not null default 0 check (reopen_count >= 0),
  opened_at timestamptz not null,
  opened_by uuid not null,
  assigned_to uuid not null,
  device_id uuid not null,
  closed_at timestamptz,
  cancelled_at timestamptz,
  merged_into_order_id uuid,
  note text check (char_length(note) <= 500),
  discount jsonb check (jsonb_typeof(discount) = 'object'),
  subtotal bigint not null default 0 check (subtotal >= 0),
  discount_total bigint not null default 0 check (discount_total >= 0),
  tax bigint not null default 0 check (tax >= 0),
  total bigint not null default 0 check (total >= 0),
  tip bigint not null default 0 check (tip >= 0),
  paid bigint not null default 0 check (paid >= 0),
  due bigint not null generated always as (total - paid) stored,
  flags text[] not null default '{}',
  client_updated_at timestamptz not null,
  change_seq bigint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  -- lets checks, lines, payments and events prove they share the order's location
  unique (tenant_id, id, location_id),
  constraint pos_order_closed_has_time check (status <> 'closed' or closed_at is not null),
  constraint pos_order_cancelled_has_time check (status <> 'cancelled' or cancelled_at is not null),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_order_folio_idx on public.pos_order (tenant_id, location_id, business_date, folio);
create index pos_order_open_idx on public.pos_order (tenant_id, location_id) where status = 'open';
create index pos_order_change_seq_idx on public.pos_order (tenant_id, location_id, change_seq);
create index pos_order_flagged_idx on public.pos_order (tenant_id, location_id, business_date) where flags <> '{}';
create index pos_order_table_idx on public.pos_order (tenant_id, table_id);
create index pos_order_assigned_to_idx on public.pos_order (tenant_id, assigned_to);
select app.tag('public.pos_order', 'unit=centavos', array['subtotal', 'discount_total', 'tax', 'total', 'tip', 'paid', 'due']);
select app.tag('public.pos_order', 'unit=sequence', array['change_seq']);
select app.tag('public.pos_order', 'shape=tamal_contracts.pos.Discount', array['discount']);
select app.tag('public.pos_order', 'values=tamal_contracts.pos.SyncFlag', array['flags']);
select app.finish_table('public.pos_order', 'location', 'location_id');
select app.require_permission('public.pos_order', 'reports.read');

-- One bill. The (order, seq) key is deferrable so a merge can renumber the checks of an order in
-- one transaction. A check that a line or a payment points at cannot be deleted.
create table public.pos_check (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  seq int not null check (seq >= 1),
  label text,
  equal_part int,
  equal_parts int,
  status app.check_status not null default 'open',
  fiscal_status app.fiscal_status not null default 'none',
  subtotal bigint not null default 0 check (subtotal >= 0),
  discount_total bigint not null default 0 check (discount_total >= 0),
  tax bigint not null default 0 check (tax >= 0),
  total bigint not null default 0 check (total >= 0),
  tip bigint not null default 0 check (tip >= 0),
  paid bigint not null default 0 check (paid >= 0),
  due bigint not null generated always as (total - paid) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  -- lets lines and payments prove their check is a check of their order
  unique (tenant_id, id, order_id),
  constraint pos_check_seq_key unique (tenant_id, order_id, seq) deferrable initially immediate,
  constraint pos_check_equal_part_range check (
    (equal_part is null and equal_parts is null)
    or (equal_part is not null and equal_parts is not null
        and equal_part >= 1 and equal_parts >= 2 and equal_part <= equal_parts)),
  foreign key (tenant_id, order_id, location_id)
    references public.pos_order (tenant_id, id, location_id) on delete restrict
);
create index pos_check_location_idx on public.pos_check (tenant_id, location_id);
select app.tag('public.pos_check', 'unit=centavos', array['subtotal', 'discount_total', 'tax', 'total', 'tip', 'paid', 'due']);
select app.finish_table('public.pos_check', 'location', 'location_id');
select app.require_permission('public.pos_check', 'reports.read');

-- menu_item_id, station_id, created_by, device_id and the void's people are stored as sent (rule
-- 2). unit_price is centavos with IVA and without modifiers, as sale_line.unit_price.
create table public.pos_order_line (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  check_id uuid not null,
  menu_item_id uuid not null,
  name text not null,
  qty numeric(18, 6) not null check (qty > 0),
  unit_price bigint not null check (unit_price >= 0),
  tax_rate numeric(5, 4) not null,
  modifiers jsonb not null default '[]' check (jsonb_typeof(modifiers) = 'array'),
  note text check (char_length(note) <= 500),
  seat int check (seat >= 1),
  station_id uuid,
  created_at_device timestamptz not null,
  created_by uuid not null,
  device_id uuid not null,
  sent_at timestamptz,
  void_at timestamptz,
  void_by uuid,
  void_authorized_by uuid,
  void_reason_code text check (void_reason_code ~ '^[a-z0-9_]{1,60}$'),
  void_note text check (char_length(void_note) <= 500),
  void_was_prepared boolean,
  discount jsonb check (jsonb_typeof(discount) = 'object'),
  gross bigint not null check (gross >= 0),
  discount_total bigint not null check (discount_total >= 0),
  net bigint not null check (net >= 0),
  tax bigint not null check (tax >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_order_line_void_complete check (
    (void_at is null and num_nonnulls(void_by, void_authorized_by, void_reason_code, void_note, void_was_prepared) = 0)
    or (void_at is not null and void_by is not null and void_reason_code is not null and void_was_prepared is not null)),
  foreign key (tenant_id, order_id, location_id)
    references public.pos_order (tenant_id, id, location_id) on delete restrict,
  foreign key (tenant_id, check_id, order_id)
    references public.pos_check (tenant_id, id, order_id) on delete restrict
);
create index pos_order_line_order_idx on public.pos_order_line (tenant_id, order_id);
create index pos_order_line_check_idx on public.pos_order_line (tenant_id, check_id);
create index pos_order_line_location_idx on public.pos_order_line (tenant_id, location_id);
create index pos_order_line_item_idx on public.pos_order_line (tenant_id, menu_item_id);
select app.tag('public.pos_order_line', 'unit=quantity', array['qty']);
select app.tag('public.pos_order_line', 'unit=centavos', array['unit_price', 'gross', 'discount_total', 'net', 'tax']);
select app.tag('public.pos_order_line', 'unit=fraction', array['tax_rate']);
select app.tag('public.pos_order_line', 'shape=list of tamal_contracts.pos.LineModifier', array['modifiers']);
select app.tag('public.pos_order_line', 'shape=tamal_contracts.pos.Discount', array['discount']);
select app.finish_table('public.pos_order_line', 'location', 'location_id');
select app.require_permission('public.pos_order_line', 'reports.read');
-- Last writer wins for the check and the discount; the server recomputes the amounts after each
-- merge; sent and void are set once; everything else is fixed.
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,discount,gross,discount_total,net,tax',
    'sent_at:sent_at',
    'void_at:void_at,void_by,void_authorized_by,void_reason_code,void_note,void_was_prepared');
create trigger no_row_delete before delete on public.pos_order_line
  for each row execute function app.block_delete();
create trigger no_truncate before truncate on public.pos_order_line
  for each statement execute function app.block_delete();

-- Money received for one check. Never edited: a mistake is a reversal. shift_id is stored as sent:
-- the shift may reach the server after the payment.
create table public.pos_payment (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  check_id uuid not null,
  shift_id uuid not null,
  method app.payment_method not null,
  amount bigint not null check (amount > 0),
  tip bigint not null default 0 check (tip >= 0),
  tendered bigint check (tendered > 0),
  change bigint check (change >= 0),
  reference text check (char_length(reference) <= 40),
  created_at_device timestamptz not null,
  created_by uuid not null,
  device_id uuid not null,
  reversal_at timestamptz,
  reversal_by uuid,
  reversal_authorized_by uuid,
  reversal_reason_code text check (reversal_reason_code ~ '^[a-z0-9_]{1,60}$'),
  reversal_note text check (char_length(reversal_note) <= 500),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_payment_cash_adds_up check (tendered is null or tendered = amount + tip + coalesce(change, 0)),
  constraint pos_payment_reversal_complete check (
    (reversal_at is null and num_nonnulls(reversal_by, reversal_authorized_by, reversal_reason_code, reversal_note) = 0)
    or (reversal_at is not null and reversal_by is not null and reversal_reason_code is not null)),
  foreign key (tenant_id, order_id, location_id)
    references public.pos_order (tenant_id, id, location_id) on delete restrict,
  foreign key (tenant_id, check_id, order_id)
    references public.pos_check (tenant_id, id, order_id) on delete restrict
);
create index pos_payment_order_idx on public.pos_payment (tenant_id, order_id);
create index pos_payment_check_idx on public.pos_payment (tenant_id, check_id);
create index pos_payment_location_idx on public.pos_payment (tenant_id, location_id);
create index pos_payment_shift_idx on public.pos_payment (tenant_id, shift_id);
select app.tag('public.pos_payment', 'unit=centavos', array['amount', 'tip', 'tendered', 'change']);
select app.finish_table('public.pos_payment', 'location', 'location_id');
select app.require_permission('public.pos_payment', 'reports.read');
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    '', 'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_reason_code,reversal_note');
create trigger no_row_delete before delete on public.pos_payment
  for each row execute function app.block_delete();
create trigger no_truncate before truncate on public.pos_payment
  for each statement execute function app.block_delete();

-- The trail of an order. Append-only, as audit_log: triggers stop the owner role, privileges stop
-- the rest.
create table public.pos_order_event (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  kind app.order_event_kind not null,
  at timestamptz not null,
  by uuid not null,
  authorized_by uuid,
  device_id uuid not null,
  reason_code text check (reason_code ~ '^[a-z0-9_]{1,60}$'),
  note text check (char_length(note) <= 500),
  data jsonb not null default '{}' check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  foreign key (tenant_id, order_id, location_id)
    references public.pos_order (tenant_id, id, location_id) on delete restrict
);
create index pos_order_event_order_idx on public.pos_order_event (tenant_id, order_id);
create index pos_order_event_location_idx on public.pos_order_event (tenant_id, location_id);
select app.finish_table('public.pos_order_event', 'location', 'location_id');
select app.require_permission('public.pos_order_event', 'reports.read');
create trigger no_row_mutation before update or delete on public.pos_order_event
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.pos_order_event
  for each statement execute function app.block_mutation();
revoke all on public.pos_order_event from service_role;
grant select, insert on public.pos_order_event to service_role;

-- Shifts and cash --------------------------------------------------------------------------------
-- One cashier's drawer from opening to count. device_expected_cash is what the device computed at
-- the close; expected_cash and difference are the server's, recomputed when a late payment or
-- movement arrives. The opening is fixed and the close is set once.
create table public.pos_shift (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  device_id uuid not null,
  business_date date not null,
  opened_at timestamptz not null,
  opened_by uuid not null,
  opening_float bigint not null check (opening_float >= 0),
  status app.shift_status not null default 'open',
  closed_at timestamptz,
  closed_by uuid,
  counted jsonb check (jsonb_typeof(counted) = 'array'),
  counted_cash bigint check (counted_cash >= 0),
  device_expected_cash bigint,
  expected_cash bigint,
  difference bigint,
  close_note text check (char_length(close_note) <= 500),
  flags text[] not null default '{}',
  client_updated_at timestamptz not null,
  change_seq bigint not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_shift_close_complete check (
    (status = 'open' and num_nonnulls(closed_at, closed_by, counted, counted_cash, device_expected_cash, close_note) = 0)
    or (status = 'closed' and closed_at is not null and closed_by is not null
        and counted_cash is not null and device_expected_cash is not null)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_shift_location_idx on public.pos_shift (tenant_id, location_id, business_date);
create index pos_shift_open_idx on public.pos_shift (tenant_id, location_id) where status = 'open';
create index pos_shift_change_seq_idx on public.pos_shift (tenant_id, location_id, change_seq);
select app.tag('public.pos_shift', 'unit=centavos',
               array['opening_float', 'counted_cash', 'device_expected_cash', 'expected_cash', 'difference']);
select app.tag('public.pos_shift', 'unit=sequence', array['change_seq']);
select app.tag('public.pos_shift', 'shape=list of tamal_contracts.pos.DenominationCount', array['counted']);
select app.tag('public.pos_shift', 'values=tamal_contracts.pos.SyncFlag', array['flags']);
select app.finish_table('public.pos_shift', 'location', 'location_id');
select app.require_permission('public.pos_shift', 'reports.read');
create trigger guard_fact_update before update on public.pos_shift
  for each row execute function app.guard_fact_update(
    'business_date,expected_cash,difference,flags,client_updated_at,change_seq',
    'closed_at:status,closed_at,closed_by,counted,counted_cash,device_expected_cash,close_note');

-- Cash that enters or leaves the drawer outside a sale. Append-only: the first version of an id
-- wins and a mistake is a new `correction` that points at it. shift_id and corrects_id are stored
-- as sent (either can reach the server later). expense_category_id has no foreign key yet: the
-- table arrives with the ERP migration.
create table public.pos_cash_movement (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  shift_id uuid not null,
  kind app.cash_movement_kind not null,
  amount bigint not null,
  reason_code text not null check (reason_code ~ '^[a-z0-9_]{1,60}$'),
  note text check (char_length(note) <= 500),
  expense_category_id uuid,
  corrects_id uuid,
  created_at_device timestamptz not null,
  created_by uuid not null,
  authorized_by uuid,
  device_id uuid not null,
  change_seq bigint not null,
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  -- always positive, except a correction: its signed effect on the drawer
  constraint pos_cash_movement_shape check (
    case when kind = 'correction' then corrects_id is not null and amount <> 0
         else corrects_id is null and amount > 0 end),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index pos_cash_movement_shift_idx on public.pos_cash_movement (tenant_id, shift_id);
create index pos_cash_movement_change_seq_idx on public.pos_cash_movement (tenant_id, location_id, change_seq);
select app.tag('public.pos_cash_movement', 'unit=centavos', array['amount']);
select app.tag('public.pos_cash_movement', 'unit=sequence', array['change_seq']);
select app.finish_table('public.pos_cash_movement', 'location', 'location_id');
select app.require_permission('public.pos_cash_movement', 'reports.read');
create trigger no_row_mutation before update or delete on public.pos_cash_movement
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.pos_cash_movement
  for each statement execute function app.block_mutation();
revoke all on public.pos_cash_movement from service_role;
grant select, insert on public.pos_cash_movement to service_role;

-- Sync -----------------------------------------------------------------------------------------
-- One counter per location. public may hold no sequence, and a Postgres sequence would be wrong
-- here anyway: two transactions can commit out of sequence order, and a pull between them would
-- skip the lower number for ever. app.next_sync_seq locks the location's row until the caller
-- commits, so numbers become visible in order.
create table public.sync_counter (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  last_seq bigint not null default 0 check (last_seq >= 0),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, location_id),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
select app.tag('public.sync_counter', 'unit=sequence', array['last_seq']);
select app.finish_table('public.sync_counter', 'backend');

-- What changed at a location, in order: the catalog rows a device keeps (a row per change; the
-- backend may drop old rows and answer `reset_required` to a cursor older than what is left).
create table public.sync_change (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  seq bigint not null check (seq >= 1),
  entity_type text not null,
  entity_id uuid not null,
  deleted boolean not null default false,
  at timestamptz not null default now(),
  unique (tenant_id, id),
  unique (tenant_id, location_id, seq),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict
);
create index sync_change_entity_idx on public.sync_change (tenant_id, location_id, entity_type, entity_id);
select app.tag('public.sync_change', 'unit=sequence', array['seq']);
select app.tag('public.sync_change', 'values not yet specified', array['entity_type']);
select app.finish_table('public.sync_change', 'backend');

-- The next number of a location's sequence. Call it late in the transaction: every other writer
-- of that location waits for the commit.
create function app.next_sync_seq(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql set search_path = ''
as $$
  insert into public.sync_counter as c (tenant_id, location_id, last_seq)
  values (p_tenant_id, p_location_id, 1)
  on conflict (tenant_id, location_id) do update set last_seq = c.last_seq + 1
  returning c.last_seq
$$;

-- Records that a row changed, for one location, or for every location of the tenant when
-- p_location_id is null (a tenant-level row: a menu item, a modifier group, the settings).
-- Locations are taken in id order so two callers cannot deadlock.
create function app.record_sync_change(
  p_tenant_id uuid, p_location_id uuid, p_entity_type text, p_entity_id uuid, p_deleted boolean default false
) returns void
language plpgsql set search_path = ''
as $$
declare
  loc uuid;
begin
  for loc in
    select l.id from public.location l
    where l.tenant_id = p_tenant_id and (p_location_id is null or l.id = p_location_id)
    order by l.id
  loop
    insert into public.sync_change (tenant_id, location_id, seq, entity_type, entity_id, deleted)
    values (p_tenant_id, loc, app.next_sync_seq(p_tenant_id, loc), p_entity_type, p_entity_id, p_deleted);
  end loop;
  if not found and p_location_id is not null then
    raise exception 'location % not found in tenant %', p_location_id, p_tenant_id using errcode = 'P0002';
  end if;
end
$$;

grant execute on function app.next_sync_seq(uuid, uuid), app.record_sync_change(uuid, uuid, text, uuid, boolean)
  to service_role;
