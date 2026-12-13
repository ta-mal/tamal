-- TM-265: the POS schema of the Tamal contract v0.4 (docs/tamal/02-data-model.md section 3,
-- docs/tamal/03-api-contract.md sections 4 and 5), in six parts that run in this order:
--   1. new values for existing enums;
--   2. the POS tables, their guards and policies;
--   3. one clock per fact, the sync flags;
--   4. the order events of printing;
--   5. printing fields, bounds, sync numbers taken by the database;
--   6. replaced lines, proofs and PIN sessions, pairing, push keys, secrets at rest.

-- =================================================================================================
-- Part 1. New values for existing enums (docs/tamal/02-data-model.md section 3.1).
-- Postgres does not let a transaction use an enum value it has just added, and this migration is
-- one transaction: nothing below uses these values as enum values (app.role_permissions compares
-- role names as text). The first migration that does is the next one.

-- People who use the POS with a PIN (tamal_contracts.permissions.Role).
alter type app.member_role add value 'cashier';
alter type app.member_role add value 'waiter';
alter type app.member_role add value 'kitchen';

-- A quick sale with no table (tamal_contracts.pos.OrderChannel).
alter type app.sale_channel add value 'counter';

-- Something sold that is neither a dish, a drink nor a combo (tamal_contracts.catalog.MenuItemKind).
alter type app.menu_item_kind add value 'other';

-- =================================================================================================
-- Part 2. The POS tables (docs/tamal/02-data-model.md section 3; decision T9 of 01-architecture).
--
-- What the existing schema could not hold: who works the floor, where people sit, where a ticket
-- prints, modifier groups, paired devices, open orders with split checks, cash shifts, and the
-- change feed a device pulls. The fact tables (sale_ticket, sale_line, payment) are not touched:
-- the backend projects a closed order into them (a later ticket).
--
-- Rules of this migration:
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
-- TODO: a PIN collision tells the person who sets the PIN a colleague's PIN; limit and log collisions.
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
-- TODO: pairing must refuse a device id already paired to another tenant or location (see also
-- verifier_key_salt in part 6).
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
-- 2). price is centavos with IVA and without modifiers, as sale_line.unit_price.
create table public.pos_order_line (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  order_id uuid not null,
  check_id uuid not null,
  menu_item_id uuid not null,
  name text not null,
  qty numeric(18, 6) not null check (qty > 0),
  price bigint not null check (price >= 0),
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
select app.tag('public.pos_order_line', 'unit=centavos', array['price', 'gross', 'discount_total', 'net', 'tax']);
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

-- =================================================================================================
-- Part 3. One clock per fact (docs/tamal/03-api-contract.md section 5.1).
--
-- One clock per order (`updated_at`) is unsound with three or more devices. So that an order
-- merges the same whatever the order of arrival:
-- 1. Every fact that can change has its own clock (`Order.changed_at`, `OrderLine.changed_at`):
--    new *_changed_at columns. Null means "as created", older than any change.
-- 2. A fact that is set once (a line's sent_at and void, a payment's reversal, a shift's close)
--    keeps the EARLIEST one, and the earliest can arrive later. So these are no longer write-once
--    here: a stored one can be replaced by one that is not later, and can never be cleared.
-- 3. What never changes is refused by a trigger, now also for an order's header and a check's
--    label ("the tables are append-only for these").
-- 4. A check the last split leaves out stays while something points at it: pos_check.in_split.
-- 5. Two new flags (duplicate_folio, sync_conflict), flags on cash movements, and the flags
--    columns only take values of tamal_contracts.pos.SyncFlag.

-- Guards ---------------------------------------------------------------------------------------
-- Same trigger arguments as in part 2:
--   1      columns that may change at any time, comma-separated ('' for none)
--   2..n   'instant:col,col,...': a group that is set once and whose earliest version stands.
--          `instant` is the timestamptz column that dates it. Its columns may change while the
--          stored instant is null (first write), or when the new instant is not null and not
--          later than the stored one (an earlier version replaces it; at the same instant the
--          merge picks one). A later version, or clearing it, raises 42501.
-- updated_at and version always may change. A change to any other column raises 42501.
create or replace function app.guard_fact_update() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  allowed text[] := array['updated_at', 'version'] || string_to_array(tg_argv[0], ',');
  earliest text[] := '{}';
  instant text;
  cols text[];
  col text;
begin
  for i in 1 .. tg_nargs - 1 loop
    instant := split_part(tg_argv[i], ':', 1);
    cols := string_to_array(split_part(tg_argv[i], ':', 2), ',');
    if jsonb_typeof(o -> instant) = 'null'
       or (jsonb_typeof(n -> instant) <> 'null'
           and (n ->> instant)::timestamptz <= (o ->> instant)::timestamptz) then
      allowed := allowed || cols;
    else
      earliest := earliest || cols;
    end if;
  end loop;
  select k into col from jsonb_object_keys(n) k
  where (o -> k) is distinct from (n -> k) and not (k = any (allowed))
  order by k collate "C" limit 1;
  if col = any (earliest) then
    raise exception '%.% is kept: only an earlier one replaces it, and it is never cleared', tg_table_name, col
      using errcode = '42501';
  elsif col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501';
  end if;
  return new;
end
$$;

-- BEFORE UPDATE guard for tables where most columns change and a few never do. Trigger
-- arguments: the columns that are fixed when the row is written.
create function app.guard_fixed_columns() returns trigger
language plpgsql set search_path = ''
as $$
declare
  o constant jsonb := to_jsonb(old);
  n constant jsonb := to_jsonb(new);
  col text;
begin
  select c into col from unnest(tg_argv) c
  where (o -> c) is distinct from (n -> c)
  order by c collate "C" limit 1;
  if col is not null then
    raise exception '%.% cannot change once written', tg_table_name, col using errcode = '42501';
  end if;
  return new;
end
$$;

-- Flags ----------------------------------------------------------------------------------------
-- The values of tamal_contracts.pos.SyncFlag. A CHECK cannot hold the list in one place for
-- three tables, so it lives in a helper (as app.is_closed_weekdays). A new flag is a new
-- migration that replaces this function; a pytest fails while the contract has one it lacks.
create function app.is_sync_flags(flags text[]) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(flags <@ array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict'], false)
$$;
grant execute on function app.is_sync_flags(text[]) to service_role;

-- Orders ---------------------------------------------------------------------------------------
-- The clocks of Order.changed_at: the device's time at the last change of that one fact. The
-- later clock wins, fact by fact; client_updated_at decides nothing any more.
alter table public.pos_order
  add column table_changed_at timestamptz,
  add column guests_changed_at timestamptz,
  add column assigned_to_changed_at timestamptz,
  add column note_changed_at timestamptz,
  add column channel_changed_at timestamptz,
  add column discount_changed_at timestamptz,
  add column split_changed_at timestamptz,
  add constraint pos_order_flags_known check (app.is_sync_flags(flags));
-- table_changed_at dates table_id and table_label; split_changed_at dates split_mode and which
-- checks are in the split, with their numbers.

-- An order's header never changes. business_date is decided on the first push, when the server
-- may adjust it. A second version from a broken client is not stored: the first one stays.
create trigger guard_fixed_columns before update on public.pos_order
  for each row execute function app.guard_fixed_columns(
    'location_id', 'business_date', 'folio', 'opened_at', 'opened_by', 'device_id');

-- Checks ---------------------------------------------------------------------------------------
-- in_split false: the split that was written last does not include this check, but a line, a
-- payment or an invoice still points at it, so it stays (with the next free seq) until nothing
-- does. status, equal_part, in_split and the amounts are the server's. The label is fixed.
alter table public.pos_check
  add column in_split boolean not null default true;
create trigger guard_fixed_columns before update on public.pos_check
  for each row execute function app.guard_fixed_columns('location_id', 'order_id', 'label');

-- Lines ----------------------------------------------------------------------------------------
-- The clocks of OrderLine.changed_at: check_changed_at dates check_id, discount_changed_at
-- dates discount (removing a discount moves it too).
alter table public.pos_order_line
  add column check_changed_at timestamptz,
  add column discount_changed_at timestamptz;
drop trigger guard_fact_update on public.pos_order_line;
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,check_changed_at,discount,discount_changed_at,gross,discount_total,net,tax',
    'sent_at:sent_at',
    'void_at:void_at,void_by,void_authorized_by,void_reason_code,void_note,void_was_prepared');

-- Payments and shifts: their triggers keep their arguments (the reversal group dated by
-- reversal_at, the close group dated by closed_at) and take the new meaning from the function
-- above: the earliest reversal and the earliest close stand.

-- Shifts and cash --------------------------------------------------------------------------------
alter table public.pos_shift
  add constraint pos_shift_flags_known check (app.is_sync_flags(flags));

-- A cash movement is not merged: the first version of an id is the one, with the flags it got
-- when it arrived (clock_skew, shift_closed). The table stays append-only.
alter table public.pos_cash_movement
  add column flags text[] not null default '{}',
  add constraint pos_cash_movement_flags_known check (app.is_sync_flags(flags));
select app.tag('public.pos_cash_movement', 'values=tamal_contracts.pos.SyncFlag', array['flags']);

-- =================================================================================================
-- Part 4. What happened to a ticket on its way to paper (03-api-contract section 5.6). New values
-- of app.order_event_kind, in the place tamal_contracts.pos.OrderEventKind has them. Nothing in
-- this migration uses them (see part 1).

alter type app.order_event_kind add value 'print_failed' after 'receipt_printed';
alter type app.order_event_kind add value 'print_rerouted' after 'print_failed';
alter type app.order_event_kind add value 'reprinted' after 'print_rerouted';

-- =================================================================================================
-- Part 5. Printing, bounds and sync numbers (docs/tamal/03-api-contract.md sections 4, 5.5, 5.6).
--
-- 1. What printing lacked: a line's short name, and `gross` on orders and checks.
-- 2. Bounds: every whole number of a POS document that is not money stops at 9,999, and a tax
--    rate is never negative.
-- 3. Sync numbers. A cursor is a place in one sequence per location, and "no change can appear
--    later with a number lower than one already read". app.next_sync_seq already gave numbers to
--    one transaction at a time, but only when the writer called it in the transaction that
--    writes, and wrote the number it got. A number taken on another connection, or written by
--    hand, opened the classic hole: 5 and 6 are taken, 6 commits, a device pulls up to 6, then 5
--    commits and is never seen. Now the database takes the number itself, in the statement that
--    writes the row, so the hole cannot be built from outside:
--      - triggers stamp change_seq on orders, shifts and cash movements, and seq on sync_change,
--        whatever value the writer sent;
--      - a change to any part of an order (a check, a line, a payment, an event) gives the order
--        a new number;
--      - a location's counter never goes back and is never deleted.
--    The row of the counter stays locked until the writer commits (as before), so the next
--    number is only given out once the one before is visible.
-- 4. A change of a location, or of the tenant's settings, is recorded in sync_change by a
--    trigger, so the pull carries it whoever wrote it.

-- Lines ----------------------------------------------------------------------------------------
-- short_name: the item's short name when the line was sold (what a kitchen ticket prints).
-- It is not in the list app.guard_fact_update lets change, so it is fixed like the rest of what
-- a line is: also from null to a value.
alter table public.pos_order_line
  add column short_name text check (char_length(short_name) <= 24),
  drop constraint pos_order_line_seat_check,
  add constraint pos_order_line_seat_check check (seat between 1 and 9999),
  add constraint pos_order_line_tax_rate_check check (tax_rate >= 0);
select app.add_text_checks('public.pos_order_line');

-- Orders and checks ------------------------------------------------------------------------------
-- gross is Totals.gross: total + discount, what it would cost with no discount. Generated, as due.
alter table public.pos_order
  add column gross bigint not null generated always as (total + discount_total) stored,
  drop constraint pos_order_guests_check,
  add constraint pos_order_guests_check check (guests between 1 and 9999),
  drop constraint pos_order_reopen_count_check,
  add constraint pos_order_reopen_count_check check (reopen_count between 0 and 9999);
select app.tag('public.pos_order', 'unit=centavos', array['gross']);

alter table public.pos_check
  add column gross bigint not null generated always as (total + discount_total) stored,
  drop constraint pos_check_seq_check,
  add constraint pos_check_seq_check check (seq between 1 and 9999),
  drop constraint pos_check_equal_part_range,
  add constraint pos_check_equal_part_range check (
    (equal_part is null and equal_parts is null)
    or (equal_part is not null and equal_parts is not null
        and equal_part between 1 and 9999 and equal_parts between 2 and 9999
        and equal_part <= equal_parts));
select app.tag('public.pos_check', 'unit=centavos', array['gross']);

-- Sync numbers -----------------------------------------------------------------------------------
-- The counter of a location only goes up and stays for ever: a counter that went back, or
-- started again at 1, would hand out numbers below ones a device has already read.
create function app.guard_sync_counter() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.last_seq < old.last_seq then
    raise exception 'sync_counter.last_seq never goes back' using errcode = '42501';
  end if;
  if new.location_id is distinct from old.location_id then
    raise exception 'sync_counter.location_id cannot change once written' using errcode = '42501';
  end if;
  return new;
end
$$;
create trigger guard_sync_counter before update on public.sync_counter
  for each row execute function app.guard_sync_counter();
create trigger no_row_delete before delete on public.sync_counter
  for each row execute function app.block_delete();
create trigger no_truncate before truncate on public.sync_counter
  for each statement execute function app.block_delete();

-- The number of the last change of a location that is committed, 0 when it has none. Every
-- change with a number up to this one is visible to whoever reads it, because a number is only
-- given out after the one before is committed. A pull reads it first and answers nothing above it.
create function app.sync_head(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql stable set search_path = ''
as $$
  select coalesce((select c.last_seq from public.sync_counter c
                   where c.tenant_id = p_tenant_id and c.location_id = p_location_id), 0)
$$;

-- Takes the lock of a location's sequence without taking a number, and returns the last number.
-- A push calls it first: the transactions that write one location then run one after another
-- (also their read-merge-write of the same order), and none can wait for a lock the other holds.
create function app.lock_sync(p_tenant_id uuid, p_location_id uuid) returns bigint
language sql set search_path = ''
as $$
  insert into public.sync_counter as c (tenant_id, location_id, last_seq)
  values (p_tenant_id, p_location_id, 0)
  on conflict (tenant_id, location_id) do update set last_seq = c.last_seq
  returning c.last_seq
$$;

grant execute on function app.sync_head(uuid, uuid), app.lock_sync(uuid, uuid) to service_role;

-- BEFORE INSERT OR UPDATE on a document (an order, a shift, a cash movement): its change_seq is
-- the location's next number, taken here. What the writer sent is not looked at. The trigger is
-- named to run last, after the guards and touch_row: a refused write takes no lock.
create function app.touch_sync() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.change_seq := app.next_sync_seq(new.tenant_id, new.location_id);
  return new;
end
$$;
create trigger touch_sync before insert or update on public.pos_order
  for each row execute function app.touch_sync();
create trigger touch_sync before insert or update on public.pos_shift
  for each row execute function app.touch_sync();
create trigger touch_sync before insert on public.pos_cash_movement
  for each row execute function app.touch_sync();

-- AFTER a statement that inserted, updated or deleted parts of orders: each of those orders
-- changed, so each gets a new number (the update fires touch_sync above). The pull sends an
-- order whole, so one number for the document is enough. A statement that also wrote the order
-- costs one number more; numbers are not scarce.
create function app.touch_sync_order() returns trigger
language plpgsql set search_path = ''
as $$
begin
  update public.pos_order o set change_seq = o.change_seq
  where (o.tenant_id, o.id) in (select c.tenant_id, c.order_id from changed_rows c);
  return null;
end
$$;
create trigger touch_sync_order_ins after insert on public.pos_check
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_check
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_del after delete on public.pos_check
  referencing old table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_order_line
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_order_line
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_payment
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_upd after update on public.pos_payment
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();
create trigger touch_sync_order_ins after insert on public.pos_order_event
  referencing new table as changed_rows for each statement execute function app.touch_sync_order();

-- sync_change: the number is taken when the row is written, and a row never changes (the backend
-- may still delete old rows).
create function app.touch_sync_change() returns trigger
language plpgsql set search_path = ''
as $$
begin
  new.seq := app.next_sync_seq(new.tenant_id, new.location_id);
  return new;
end
$$;
create trigger touch_sync before insert on public.sync_change
  for each row execute function app.touch_sync_change();
create trigger guard_fixed_columns before update on public.sync_change
  for each row execute function app.guard_fixed_columns(
    'tenant_id', 'location_id', 'seq', 'entity_type', 'entity_id', 'deleted', 'at');

-- Same arguments and meaning as before; the number now comes from the trigger above.
create or replace function app.record_sync_change(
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
    insert into public.sync_change (tenant_id, location_id, entity_type, entity_id, deleted)
    values (p_tenant_id, loc, p_entity_type, p_entity_id, p_deleted);
  end loop;
  if not found and p_location_id is not null then
    raise exception 'location % not found in tenant %', p_location_id, p_tenant_id using errcode = 'P0002';
  end if;
end
$$;

-- The location and the settings ----------------------------------------------------------------
-- A device keeps a copy of its location (tamal_contracts.identity.Location) and of the settings
-- it sells with (PosSettings). Whoever changes them (the back office, an approved change, an
-- admin script), the change is recorded here, so no writer can forget it.
create function app.sync_location_changed() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.record_sync_change(new.tenant_id, new.id, 'location', new.id);
  return null;
end
$$;
-- The columns the contract's Location carries. sr_version and sr_edition are not among them.
create trigger sync_location_changed after update on public.location
  for each row
  when (old.name is distinct from new.name or old.timezone is distinct from new.timezone
        or old.address is distinct from new.address
        or old.business_day_cutoff is distinct from new.business_day_cutoff
        or old.closed_weekdays is distinct from new.closed_weekdays
        or old.receipt is distinct from new.receipt)
  execute function app.sync_location_changed();

-- The settings are tenant-level: one row per location of the tenant, entity_id = the tenant.
-- Any change of tenant.settings is recorded; a key no device reads costs one small pull.
create function app.sync_settings_changed() returns trigger
language plpgsql set search_path = ''
as $$
begin
  perform app.record_sync_change(new.id, null, 'settings', new.id);
  return null;
end
$$;
create trigger sync_settings_changed after update on public.tenant
  for each row when (old.settings is distinct from new.settings)
  execute function app.sync_settings_changed();

-- Flags ----------------------------------------------------------------------------------------
-- The list app.is_sync_flags checks, as a value, so a test can compare it with the contract's
-- SyncFlag in both directions (until now only "the database accepts every flag of the contract"
-- could be asked). A new flag is still a migration: it replaces this function.
create function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict']
$$;
grant execute on function app.sync_flags() to service_role;

create or replace function app.is_sync_flags(flags text[]) returns boolean
language sql immutable set search_path = ''
as $$
  select coalesce(flags <@ app.sync_flags(), false)
$$;

-- =================================================================================================
-- Part 6. Replaced lines, who did it on a shared device, pairing and push keys
-- (docs/tamal/03-api-contract.md sections 5.1 rule 10, 5.7 and 5.8), and the three stores the
-- contract left to the endpoints get their tables.
--
-- 1. Lines: replaces_line_id (what the line is: fixed) and superseded_by (computed by the server
--    on every merge, like an amount).
-- 2. Who did it on a shared device: an authorization proof beside every authorized_by, PIN
--    sessions as documents, the flag identity_unverified, and a PIN session's shorter list of
--    permissions in the policies.
-- 3. Pairing: a code remembers the device that used it, so the same device can pair again; wrong
--    codes are counted per address and for all addresses together.
-- 4. PIN session tokens, and push keys with the answer they stand for.
-- 5. Secrets at rest (docs/tamal/02-data-model.md section 3.6). The database keeps no secret a
--    reader could use by itself: a device token and a session token only as SHA-256 hashes, a
--    pairing code and a PIN lookup only as keyed hashes, a pin key only sealed, and of a device's
--    verifier key nothing but the salt it is derived from. The key of all of it is one server
--    secret that is never in the database.

-- Flags ----------------------------------------------------------------------------------------
-- identity_unverified: nothing proves that the person named typed their PIN (section 5.7).
create or replace function app.sync_flags() returns text[]
language sql immutable set search_path = ''
as $$
  select array[
    'totals_mismatch', 'unknown_menu_item', 'unknown_staff', 'permission_missing',
    'business_date_adjusted', 'shift_closed', 'clock_skew', 'duplicate_folio', 'sync_conflict',
    'identity_unverified']
$$;

-- Permissions of a PIN session -------------------------------------------------------------------
-- What a PIN typed on a shared tablet never opens, whatever the person's role
-- (tamal_contracts.permissions.PIN_SESSION_EXCLUDED_PERMISSIONS; a pytest compares the two).
create function app.pin_session_excluded_permissions() returns text[]
language sql immutable set search_path = ''
as $$
  select array['staff.manage', 'devices.manage', 'settings.manage', 'finance.read', 'finance.write']
$$;

-- The claim `session` says how the person came in: 'account' (their own login) or 'pin' (a PIN
-- session's token). Those five permissions need the claim to say 'account': a PIN session, an
-- absent claim and any other value do not hold them (fail-closed, like the other claims).
create or replace function app.has_permission(perm text) returns boolean
language sql stable set search_path = ''
as $$
  select coalesce(
    perm = any (app.role_permissions(auth.jwt() ->> 'app_role'))
    and (perm <> all (app.pin_session_excluded_permissions())
         or (auth.jwt() ->> 'session') = 'account'),
    false)
$$;

grant execute on function app.pin_session_excluded_permissions() to authenticated, service_role;

-- Lines ----------------------------------------------------------------------------------------
-- replaces_line_id: the line this one was made to replace, as the device sent it (it may name a
--   line the order does not have: then this is an ordinary line). Fixed like the rest of what a
--   line is, also from null to a value.
-- superseded_by: the line of its family that counts in its place. The server works it out again
--   on every merge, so it changes, to a value and back to null. It always names a line of the
--   same order; the key is checked at commit, so the lines of a push can be written in any order.
-- void_authorization_proof: what shows that void_authorized_by typed their PIN for this void.
alter table public.pos_order_line
  add column replaces_line_id uuid,
  add column superseded_by uuid,
  add column void_authorization_proof text check (void_authorization_proof ~ '^[A-Za-z0-9+/]{43}=$'),
  add constraint pos_order_line_order_key unique (tenant_id, id, order_id),
  add constraint pos_order_line_superseded_by_other check (superseded_by <> id),
  add constraint pos_order_line_superseded_by_fkey foreign key (tenant_id, superseded_by, order_id)
    references public.pos_order_line (tenant_id, id, order_id) on delete restrict
    deferrable initially deferred,
  drop constraint pos_order_line_void_complete,
  add constraint pos_order_line_void_complete check (
    (void_at is null and num_nonnulls(void_by, void_authorized_by, void_authorization_proof,
                                      void_reason_code, void_note, void_was_prepared) = 0)
    or (void_at is not null and void_by is not null and void_reason_code is not null
        and void_was_prepared is not null));
create index pos_order_line_superseded_by_idx on public.pos_order_line (tenant_id, superseded_by);
create index pos_order_line_replaces_idx on public.pos_order_line (tenant_id, replaces_line_id);
select app.add_text_checks('public.pos_order_line');
drop trigger guard_fact_update on public.pos_order_line;
create trigger guard_fact_update before update on public.pos_order_line
  for each row execute function app.guard_fact_update(
    'check_id,check_changed_at,discount,discount_changed_at,gross,discount_total,net,tax,superseded_by',
    'sent_at:sent_at',
    'void_at:void_at,void_by,void_authorized_by,void_authorization_proof,void_reason_code,void_note,void_was_prepared');

-- Payments, events, cash movements: the proof travels with the authorization it proves -------------
alter table public.pos_payment
  add column reversal_authorization_proof text
    check (reversal_authorization_proof ~ '^[A-Za-z0-9+/]{43}=$'),
  drop constraint pos_payment_reversal_complete,
  add constraint pos_payment_reversal_complete check (
    (reversal_at is null and num_nonnulls(reversal_by, reversal_authorized_by, reversal_authorization_proof,
                                          reversal_reason_code, reversal_note) = 0)
    or (reversal_at is not null and reversal_by is not null and reversal_reason_code is not null));
select app.add_text_checks('public.pos_payment');
drop trigger guard_fact_update on public.pos_payment;
create trigger guard_fact_update before update on public.pos_payment
  for each row execute function app.guard_fact_update(
    '',
    'reversal_at:reversal_at,reversal_by,reversal_authorized_by,reversal_authorization_proof,reversal_reason_code,reversal_note');

alter table public.pos_order_event
  add column authorization_proof text check (authorization_proof ~ '^[A-Za-z0-9+/]{43}=$');
select app.add_text_checks('public.pos_order_event');

alter table public.pos_cash_movement
  add column authorization_proof text check (authorization_proof ~ '^[A-Za-z0-9+/]{43}=$');
select app.add_text_checks('public.pos_cash_movement');

-- People and their PINs ----------------------------------------------------------------------------
-- pin_hash becomes pin_key_sealed. The server no longer keeps a verifier: it keeps the pin key
-- (PBKDF2 of the PIN), because it makes a verifier for each device and checks proofs with it.
-- A pin key is enough to find a PIN of 4 to 6 digits in seconds, so it is stored sealed: encrypted
-- by the backend with a key derived from the server secret, never as its 32 bytes. A sealed key is
-- longer than the key, and the check holds the column to that. pin_digits is how many digits the
-- PIN has (PinVerifier.digits).
alter table public.staff rename column pin_hash to pin_key_sealed;
alter table public.staff
  add column pin_digits smallint check (pin_digits between 4 and 6),
  add constraint staff_pin_key_is_sealed check (octet_length(pin_key_sealed) between 33 and 255),
  add constraint staff_pin_salt_length check (octet_length(pin_salt) between 16 and 64),
  add constraint staff_pin_iterations_max check (pin_iterations <= 5000000),
  drop constraint staff_pin_complete,
  add constraint staff_pin_complete check (num_nonnulls(pin_salt, pin_key_sealed, pin_iterations, pin_digits) in (0, 4));

-- Devices ----------------------------------------------------------------------------------------
-- A device's verifier key (PairResponse.verifier_key_b64) is not stored. It is
--   HMAC-SHA-256(server secret of version verifier_key_version,
--                'tamal/verifier-key/v1' || device id || verifier_key_salt)
-- so the database keeps the salt and the version, which are useless without the secret. A new
-- pairing writes a new salt (`set verifier_key_salt = default`): a new key. The same code from
-- the same device keeps the salt: the same key again, with a new token.
-- TODO: pairing must refuse a device id already paired to another tenant or location (see
-- pos_device in part 2).
alter table public.pos_device
  add column verifier_key_salt bytea not null
    default sha256(uuid_send(gen_random_uuid()) || uuid_send(gen_random_uuid()))
    check (octet_length(verifier_key_salt) = 32),
  add column verifier_key_version smallint not null default 1 check (verifier_key_version >= 1);

-- Pairing codes -----------------------------------------------------------------------------------
-- device_id: the device that used the code, set with used_at. Until the code expires that same
-- device can pair with it again (a lost answer), and no other can. A used code therefore stays
-- alive, so every stored code is unique, not only the unused ones: the backend deletes expired
-- codes when it makes a new one, and picks another code when the insert still collides.
-- code_hash is a keyed hash (HMAC-SHA-256 with a key derived from the server secret): six digits
-- under a plain SHA-256 are found in a millisecond by whoever reads the table.
alter table public.device_pairing_code
  add column device_id uuid,
  add constraint device_pairing_code_used_by_device check ((used_at is null) = (device_id is null)),
  add constraint device_pairing_code_device_fkey foreign key (tenant_id, device_id)
    references public.pos_device (tenant_id, id) on delete restrict;
create index device_pairing_code_device_idx on public.device_pairing_code (tenant_id, device_id);
drop index public.device_pairing_code_unused_key;
create unique index device_pairing_code_code_key on public.device_pairing_code (code_hash);
create index device_pairing_code_expires_idx on public.device_pairing_code (expires_at);

-- Wrong pairing codes ------------------------------------------------------------------------------
-- One row per wrong code. A wrong code belongs to no restaurant, so the table has no tenant (as
-- app_user). `address` is a keyed hash of the caller's network address, never the address.
create table public.device_pairing_failure (
  id uuid primary key default app.uuid_v7(),
  address text not null check (address ~ '^[0-9a-f]{64}$'),
  failed_at timestamptz not null default now()
);
create index device_pairing_failure_address_idx on public.device_pairing_failure (address, failed_at);
create index device_pairing_failure_at_idx on public.device_pairing_failure (failed_at);
select app.finish_table('public.device_pairing_failure', 'backend');

-- How many seconds this address must wait before it may try a code: 0 means go. After
-- `p_max` wrong codes in `p_window` from one address it waits until the oldest of them is
-- `p_window` old, also with a right code; after `p_global_max` wrong codes from all addresses
-- together, everyone waits the same way. It takes a lock on the address until the caller
-- commits, so two requests of one address are counted one after the other: call it first, try
-- the code, then call pairing_failed or pairing_succeeded, in one transaction.
-- TODO: the global cap (p_global_max wrong codes in p_window) lets anyone block pairing for every
-- tenant, and the global count is not locked against parallel requests.
create function app.pairing_wait(
  p_address text, p_max int default 5, p_window interval default '10 minutes', p_global_max int default 200
) returns int
language plpgsql set search_path = ''
as $$
declare
  since constant timestamptz := now() - p_window;
  mine int;
  everyone int;
  oldest timestamptz;
begin
  perform pg_advisory_xact_lock(hashtextextended('tamal/pairing/' || p_address, 0));
  select count(*), min(f.failed_at) into mine, oldest
  from public.device_pairing_failure f where f.address = p_address and f.failed_at > since;
  if mine < p_max then
    select count(*), min(f.failed_at) into everyone, oldest
    from public.device_pairing_failure f where f.failed_at > since;
    if everyone < p_global_max then
      return 0;
    end if;
  end if;
  return greatest(1, ceil(extract(epoch from oldest + p_window - now()))::int);
end
$$;

-- A wrong code from this address. Rows older than a day are of no use to any window: dropped here.
create function app.pairing_failed(p_address text) returns void
language sql set search_path = ''
as $$
  delete from public.device_pairing_failure where failed_at < now() - interval '1 day';
  insert into public.device_pairing_failure (address) values (p_address);
$$;

-- A right code from this address: its wrong ones are forgotten.
create function app.pairing_succeeded(p_address text) returns void
language sql set search_path = ''
as $$
  delete from public.device_pairing_failure where address = p_address;
$$;

grant execute on function app.pairing_wait(text, int, interval, int), app.pairing_failed(text),
  app.pairing_succeeded(text) to service_role;

-- PIN sessions ------------------------------------------------------------------------------------
-- "This person typed their PIN on this device at this instant", with a proof only that PIN on
-- that device could make (tamal_contracts.pos.PinSession). A device pushes it with the work; the
-- server stores it as it came, with the flags it gave it (identity_unverified when the proof does
-- not check: such a session covers nothing). It never changes and no device pulls one: no
-- change_seq. device_id is a real key: a session of another device than the one that pushes is
-- rejected (wrong_device), so the device is always a paired one. staff_id is stored as sent.
create table public.pos_pin_session (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  staff_id uuid not null,
  device_id uuid not null,
  started_at timestamptz not null,
  proof text not null check (proof ~ '^[A-Za-z0-9+/]{43}=$'),
  flags text[] not null default '{}',
  created_at timestamptz not null default now(),
  unique (tenant_id, id),
  constraint pos_pin_session_flags_known check (app.is_sync_flags(flags)),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict
);
-- "the sessions of this person on this device that cover this instant"
create index pos_pin_session_cover_idx on public.pos_pin_session (tenant_id, device_id, staff_id, started_at);
create index pos_pin_session_location_idx on public.pos_pin_session (tenant_id, location_id);
select app.tag('public.pos_pin_session', 'values=tamal_contracts.pos.SyncFlag', array['flags']);
select app.finish_table('public.pos_pin_session', 'backend');
create trigger no_row_mutation before update or delete on public.pos_pin_session
  for each row execute function app.block_mutation();
create trigger no_truncate before truncate on public.pos_pin_session
  for each statement execute function app.block_mutation();
revoke all on public.pos_pin_session from service_role;
grant select, insert on public.pos_pin_session to service_role;

-- The token a verified PIN session gets for the back office (StaffSession.token): minutes long,
-- random, stored only as its SHA-256. A call with it also checks, every time, that the device is
-- still paired and the person still active there; un-pairing the device ends its tokens because
-- of that check, with no row to update. Expired rows are deleted by the backend.
create table public.pos_session_token (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  pin_session_id uuid not null,
  device_id uuid not null,
  staff_id uuid not null,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  expires_at timestamptz not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  constraint pos_session_token_expires_later check (expires_at > created_at),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, pin_session_id) references public.pos_pin_session (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict,
  foreign key (tenant_id, staff_id) references public.staff (tenant_id, id) on delete restrict
);
create index pos_session_token_session_idx on public.pos_session_token (tenant_id, pin_session_id);
create index pos_session_token_device_idx on public.pos_session_token (tenant_id, device_id);
create index pos_session_token_staff_idx on public.pos_session_token (tenant_id, staff_id);
create index pos_session_token_location_idx on public.pos_session_token (tenant_id, location_id);
create index pos_session_token_expires_idx on public.pos_session_token (expires_at);
select app.finish_table('public.pos_session_token', 'backend');

-- Push keys ---------------------------------------------------------------------------------------
-- An Idempotency-Key of a push, per device, with what it stood for and the answer it got:
--   key_hash     SHA-256 of the key (a key is any text a device chose; its hash has one size)
--   fingerprint  SHA-256 of the pushed documents without sent_at: the key stands for the documents
--   response     the PushResponse, replayed as it was for the same key and the same fingerprint
-- The same key with another fingerprint is 409 idempotency_conflict. A key is only a saving: a
-- push whose key is forgotten is merged again and changes nothing. So keys are kept 72 hours,
-- enough for a tablet that lost the answer and was switched off over a closed day or two, and
-- the backend deletes them after expires_at.
create table public.pos_push_key (
  id uuid primary key default app.uuid_v7(),
  tenant_id uuid not null references public.tenant (id) on delete restrict,
  location_id uuid not null,
  device_id uuid not null,
  key_hash text not null check (key_hash ~ '^[0-9a-f]{64}$'),
  fingerprint text not null check (fingerprint ~ '^[0-9a-f]{64}$'),
  response jsonb not null check (jsonb_typeof(response) = 'object'),
  expires_at timestamptz not null default now() + interval '72 hours',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  version int not null default 1,
  unique (tenant_id, id),
  unique (tenant_id, device_id, key_hash),
  foreign key (tenant_id, location_id) references public.location (tenant_id, id) on delete restrict,
  foreign key (tenant_id, device_id) references public.pos_device (tenant_id, id) on delete restrict
);
create index pos_push_key_location_idx on public.pos_push_key (tenant_id, location_id);
create index pos_push_key_expires_idx on public.pos_push_key (expires_at);
select app.tag('public.pos_push_key', 'shape=tamal_contracts.sync.PushResponse', array['response']);
select app.finish_table('public.pos_push_key', 'backend');
-- What a key stood for and the answer it got never change; a row is only ever deleted.
create trigger guard_fixed_columns before update on public.pos_push_key
  for each row execute function app.guard_fixed_columns(
    'location_id', 'device_id', 'key_hash', 'fingerprint', 'response');
