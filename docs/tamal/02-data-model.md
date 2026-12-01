# 02 - Tamal data model

Date: 2026-11-30. Status: **proposed**. This is the spec for the two migration tickets
("Migration: the POS tables", "Migration: the ERP tables"). It says what to add to the schema
that already exists; it is not SQL. Section and column conventions come from
`docs/kickoff/09-architecture.md` section 2 and from the existing migrations.

## 1. Conventions (unchanged)

- Every table: `id uuid` (UUIDv7, `app.uuid_v7()`), `tenant_id`, `created_at`, `updated_at`,
  `version int`. Append-only tables have no `updated_at` and no `version`.
- A table only some roles may read also calls `app.require_permission(...)` (section 3.4).
- Every table ends with `app.finish_table(...)` (row-level security class) and tags its unit
  columns with `app.tag(...)`. Foreign keys are composite: `(tenant_id, x_id)`.
- Money is `bigint` centavos. Quantities are `numeric(18,6)` in the ingredient's base unit.
  Unit prices are `numeric(20,6)` pesos. Percentages are percent points.
- Migrations are append-only: a new file, never an edit.
- A POS device generates the ids of what it creates, so those tables must accept a client id.

## 2. What already exists and is reused as it is

| Area | Tables |
|---|---|
| Tenancy and identity | `tenant`, `location`, `app_user`, `membership`, `source`, `external_ref` |
| Menu | `menu_category`, `menu_item`, `menu_item_price` (effective-dated, per location) |
| Sales facts | `sale_ticket`, `sale_line`, `payment`, `daily_sales_agg`, `item_sales_agg` |
| Costing | `supplier`, `ingredient`, `ingredient_alias`, `unit_conversion`, `purchase_doc`, `purchase_line`, `ingredient_price`, `recipe`, `recipe_line`, `dish_cost_snapshot` |
| Control | `pending_change`, `audit_log`, `alert`, `price_suggestion` |
| Ingestion | `raw_file`, `import_batch`, `import_issue` |

`raw_file` also stores photos and CFDI files uploaded through `POST /v1/files`.

## 3. POS tables (owner: Guillermo)

Built by TM-121 (`supabase/migrations/20261201090000_pos_enum_values.sql`,
`20261201090100_pos_tables.sql`), TM-246 (`20261201100000_pos_per_fact_clocks.sql`, for
contract v0.2: `03-api-contract.md` section 5.1) and TM-257 (`20261201110000_pos_event_kinds.sql`,
`20261201110100_pos_contract_v0_3.sql`, for contract v0.3: sections 4, 5.5 and 5.6). This
section describes what those files create. Where it differs from the first draft of this
document, the reason is in 3.5.

### 3.1 Enum changes

| Enum | Add |
|---|---|
| `app.member_role` | `cashier`, `waiter`, `kitchen` |
| `app.sale_channel` | `counter` |
| `app.menu_item_kind` | `other` |

New enums: `app.station_kind (kitchen, bar, other)`, `app.order_status (open, closed,
cancelled)`, `app.split_mode (none, by_item, equal)`, `app.check_status (open, paid)`,
`app.order_event_kind` (the fifteen values of `OrderEventKind`, with `print_failed`,
`print_rerouted` and `reprinted` of contract v0.3), `app.shift_status (open,
closed)`, `app.cash_movement_kind (cash_in, cash_out, withdrawal, correction)`,
`app.device_platform (ios, android, macos, windows, web)`.

### 3.2 Changes to existing tables

| Table | Add | Why |
|---|---|---|
| `location` | `business_day_cutoff time not null default '05:00'`, `receipt jsonb not null default '{}'` | Business date of a late-night sale; receipt header. `closed_weekdays` already exists. |
| `tenant` | Settings stay in `settings jsonb`; the keys are `TenantSettings` in the contract | One typed shape instead of free keys. |
| `menu_category` | `sort_order int default 0`, `is_active boolean default true` | The contract's `MenuCategory` has both. |
| `menu_item` | `short_name text` (24 characters at most), `sort_order int default 0`, `sku text` | Kitchen tickets, order on the screen. Station and "86" are per location: `menu_item_location`. |
| `staff` | `pos_role app.member_role`, `is_active boolean default true`, `user_id` (nullable, to `app_user`, one staff row per login in a tenant), `pin_salt bytea`, `pin_hash bytea`, `pin_iterations int` (all three or none; at least 100,000 iterations) | POS people. The free-text `role` stays for imported staff ("mesero"); `Staff.role` in the contract is `pos_role`. The PIN columns are not selectable by `authenticated`. |

`staff.location_id` stays for imported staff. POS staff use a link table:

| `staff_location` | |
|---|---|
| `staff_id`, `location_id` | Unique together. |
| `pin_lookup bytea` | Answers "does someone here already use this PIN". The backend derives it from the PIN with a secret that is the same for everyone at the location, so equal PINs give equal values. Backend-only: never sent to a device, not selectable by `authenticated`. |
| `staff_is_active` | A copy of `staff.is_active`, kept by two triggers, so the unique index `(tenant_id, location_id, pin_lookup) where staff_is_active` enforces "a PIN is unique among the active staff of a location". Re-activating someone whose PIN was taken meanwhile fails with a unique violation: set a new PIN first. |

### 3.3 New tables

Every table has `id`, `tenant_id`, `created_at`, `updated_at`, `version` and a unique
`(tenant_id, id)`, link tables included.

**Setup**

| Table | Class | Columns (besides the shared ones) |
|---|---|---|
| `prep_station` | L | `location_id`, `name`, `kind app.station_kind`, `is_active` |
| `menu_item_location` | L | `location_id`, `menu_item_id`, `station_id` (a station of the same location), `is_available`. Unique `(tenant_id, menu_item_id, location_id)`. No row means: prints nowhere, available. |
| `dining_area` | L | `location_id`, `name`, `sort_order`, `is_active` |
| `dining_table` | L | `location_id` (the area's), `area_id`, `label`, `seats`, `sort_order`, `is_active`. Unique `(tenant_id, area_id, label)` among active rows. |
| `modifier_group` | T | `name`, `min_select`, `max_select`, `is_active`. Check `min_select >= 0`, `max_select >= 1`, `min_select <= max_select`. |
| `modifier_option` | T | `group_id`, `name`, `price_delta bigint`, `sort_order`, `is_active` |
| `modifier_option_effect` | T | `option_id`, `ingredient_id`, `qty_delta numeric(18,6)` (base unit, signed, not zero). Unique `(tenant_id, option_id, ingredient_id)`. |
| `menu_item_modifier_group` | T | `menu_item_id`, `group_id`, `sort_order`. Unique `(tenant_id, menu_item_id, group_id)`. |
| `pos_device` | L + `devices.manage` | `location_id`, `name`, `platform`, `app_version`, `folio_prefix` (1 to 6 capitals or digits; unique per location and never reused, not even after the device is un-paired), `token_hash` (SHA-256 of the bearer token, hex; unique across tenants because the backend finds the device by it), `paired_by` (to `app_user`), `paired_at`, `last_seen_at`, `revoked_at`. `id` is the id the device generated. `token_hash` is not selectable by `authenticated`. |
| `device_pairing_code` | X | `location_id`, `code_hash` (SHA-256, hex), `expires_at`, `used_at`, `created_by` (to `app_user`). A code that was not used yet is unique across tenants (pairing has only the code, no tenant): the backend picks another code when the insert collides, and deletes codes that expired unused. |

The existing `modifier_link` (an item used as a modifier of another item) stays for imported
data. The POS uses modifier groups.

**Orders** (class L, readable with `reports.read`). These are the live, mergeable documents of
`tamal_contracts.pos`. Checks, lines, payments and events carry `location_id` too, tied to the
order's by a composite foreign key.

| Table | Columns |
|---|---|
| `pos_order` | `location_id`, `business_date`, `folio`, `channel`, `table_id`, `table_label`, `guests`, `status`, `split_mode`, `reopen_count`, `opened_at`, `opened_by`, `assigned_to`, `device_id`, `closed_at`, `cancelled_at`, `merged_into_order_id`, `note`, `discount jsonb`, `subtotal`, `discount_total`, `tax`, `total`, `tip`, `paid`, `due` (generated: `total - paid`), `gross` (generated: `total + discount_total`), `flags text[]`, `client_updated_at`, `change_seq bigint` (written by the database), and the seven clocks of `Order.changed_at`: `table_changed_at` (dates `table_id` and `table_label`), `guests_changed_at`, `assigned_to_changed_at`, `note_changed_at`, `channel_changed_at`, `discount_changed_at`, `split_changed_at` (dates `split_mode`, which checks are in the split and their numbers). Index `(tenant_id, location_id, business_date, folio)`, **not unique**. |
| `pos_check` | `order_id`, `seq`, `label`, `equal_part int`, `equal_parts int`, `in_split boolean default true`, `status app.check_status`, `fiscal_status`, the same eight total columns (six stored, `due` and `gross` generated). Unique `(tenant_id, order_id, seq)`, deferrable so a merge can renumber. A check that a line or a payment points at cannot be deleted; one that nothing points at can. `in_split` false: the last split leaves the check out, but something still points at it. `status`, `equal_part`, `in_split` and the amounts are written by the server. |
| `pos_order_line` | `order_id`, `check_id` (a check of the same order), `menu_item_id`, `name`, `short_name` (the item's short name when it was sold, 24 characters at most), `qty`, `unit_price bigint` (centavos with IVA, as `sale_line.unit_price`), `tax_rate`, `modifiers jsonb`, `note`, `seat`, `station_id`, `created_at_device`, `created_by`, `device_id`, `sent_at`, `void_at`, `void_by`, `void_authorized_by`, `void_reason_code`, `void_note`, `void_was_prepared`, `discount jsonb`, `gross`, `discount_total`, `net`, `tax`, and the two clocks of `OrderLine.changed_at`: `check_changed_at`, `discount_changed_at`. |
| `pos_payment` | `order_id`, `check_id` (a check of the same order), `shift_id`, `method app.payment_method`, `amount`, `tip`, `tendered`, `change`, `reference`, `created_at_device`, `created_by`, `device_id`, `reversal_at`, `reversal_by`, `reversal_authorized_by`, `reversal_reason_code`, `reversal_note`. |
| `pos_order_event` | `order_id`, `kind app.order_event_kind`, `at`, `by`, `authorized_by`, `device_id`, `reason_code`, `note`, `data jsonb`. **Append-only** (triggers and privileges as `audit_log`). |
| `pos_shift` | `location_id`, `device_id`, `business_date`, `opened_at`, `opened_by`, `opening_float`, `status`, `closed_at`, `closed_by`, `counted jsonb`, `counted_cash`, `device_expected_cash`, `expected_cash` (server), `difference` (server), `close_note`, `flags text[]`, `client_updated_at`, `change_seq`. |
| `pos_cash_movement` | `shift_id`, `location_id`, `kind`, `amount`, `reason_code`, `note`, `expense_category_id` (no foreign key until the ERP migration creates `expense_category`), `corrects_id`, `created_at_device`, `created_by`, `authorized_by`, `device_id`, `change_seq`, `flags text[]` (written when the movement arrives). **Append-only.** |
| `sync_counter` | `location_id` (unique), `last_seq bigint`. Backend-only. One row per location: the number of its last change. It only goes up and is never deleted (triggers). `app.next_sync_seq(tenant, location)` adds one and returns it, and holds the row until the caller commits; `app.lock_sync` takes the same lock without a number; `app.sync_head` reads the last committed number. |
| `sync_change` | `location_id`, `seq bigint` (unique per location; written by the database from `sync_counter`), `entity_type`, `entity_id`, `deleted boolean`, `at`. The pull reads this for everything that is not an order, a shift or a cash movement. Backend-only. A row never changes; old rows can be deleted. `app.record_sync_change(tenant, location, entity_type, entity_id, deleted)` writes it; a null location writes one row per location of the tenant (a tenant-level row: a menu item, a modifier group). **Two kinds of rows are written by triggers**, whoever makes the change: `location` (entity = the location) when its `name`, `timezone`, `address`, `business_day_cutoff`, `closed_weekdays` or `receipt` changes, and `settings` (entity = the tenant, one row per location) when `tenant.settings` changes. |

Rules the migration enforces:

- **Stored as sent.** Inside a document, references are foreign keys (a line's order and check).
  A reference a device sends to something outside the document has no foreign key and is stored
  as it came: `menu_item_id`, `station_id`, `table_id`, `device_id`, every staff id (`opened_by`,
  `assigned_to`, `created_by`, `void_by`, `authorized_by`...), a payment's or a movement's
  `shift_id`, `corrects_id`, `merged_into_order_id`. The contract requires most of them to be
  non-null, the other document may arrive later, and the server never refuses a sale that
  already happened: the merge raises `unknown_menu_item` or `unknown_staff` instead.
- **What never changes** (triggers; any such update raises `42501`). An order's header:
  `location_id`, `business_date` (decided when the order is first stored), `folio`, `opened_at`,
  `opened_by`, `device_id`. A check's `label`, order and location. A line, except `check_id`,
  `discount`, their two clocks, its four amounts (the server recomputes them after each merge)
  and the two set-once facts below; its `short_name` is fixed too, also when it has none. A payment, except its reversal. A shift's opening
  (`expected_cash`, `difference`, `business_date`, `flags`, `client_updated_at` and `change_seq`
  stay writable). Lines and payments cannot be deleted. Writing the same value again is not a
  change, so the merge can store a whole document without comparing column by column.
- **Set once, and the earliest stands.** A line's `sent_at`; a line's void (the `void_*`
  columns, dated by `void_at`); a payment's reversal (`reversal_*`, dated by `reversal_at`); a
  shift's close (`status`, `closed_*`, `counted*`, `device_expected_cash`, `close_note`, dated
  by `closed_at`). The first one is written freely. After that the group is replaced only by
  one whose instant is **not later** than the stored one (the earliest can arrive last; at the
  same instant the merge picks one and the table takes either), and it can **never be
  cleared**. A later one, or a null, raises `42501`.
- **Clocks.** The `*_changed_at` columns hold the device's time at the last change of that one
  fact; null means "as created", older than any change. The database stores them and does not
  compare them: which value wins is the merge's work (`tamal_pos_core`). `client_updated_at`
  decides nothing.
- **Flags.** `flags` on orders, shifts and cash movements takes only the values of
  `tamal_contracts.pos.SyncFlag`: nine since contract v0.2, with `duplicate_folio` and
  `sync_conflict`. The list is `app.sync_flags()`, and `app.is_sync_flags` checks against it. A
  new flag in the contract needs a migration that replaces `app.sync_flags`; a test compares
  the two lists and fails until they are equal.
- **Bounds** (contract v0.3, `03-api-contract.md` section 4). Every whole number of a POS
  document that is not money stops at 9,999: `guests`, `seat`, a check's `seq` and `equal_part`
  from 1, `equal_parts` from 2, `reopen_count` from 0. A line's `tax_rate` is not negative.
  The numbers inside `jsonb` columns (a modifier's `qty`, the `count` of a denomination in
  `pos_shift.counted`) are the contract's to check, like everything else in those columns.
- `pos_order.status`: `closed` needs `closed_at`; `cancelled` needs `cancelled_at`. A reopened
  order may keep the `closed_at` it had.
- Every other check constraint repeats a rule the contract already validates (a void or a
  reversal is whole, `tendered = amount + tip + change`, a correction points at a movement and
  is not zero), so a document that passed validation is not refused by the database. Two rules
  were the database's alone in contract v0. Since v0.2 the POS documents validate both: a
  closed or cancelled order carries its time, and no text in an order, a shift or a cash
  movement is blank (null, not `""` or spaces).
- **Blank text outside the documents is still the API's to refuse.** Every text column of the
  database refuses a blank, and the contract's other models do not (checked against v0.3): a
  name of only spaces passes `PairRequest`, `StaffCreate`, `StationCreate`, `AreaCreate`,
  `TableCreate` and the menu and modifier models (`Name` asks for one character, any
  character), and `""` passes the optional texts (`short_name`, `sku`, `address`,
  `app_version`). An endpoint that stores those must answer `422` itself, or store a blank
  optional text as null; otherwise the insert fails with `23514`.
- A row of another tenant or location is invisible (pgTAP isolation tests, as for every table).

**Sync numbers** (`03-api-contract.md` section 5.5: one sequence per location, a cursor is a
place in it). `change_seq` on orders, shifts and cash movements and `seq` in `sync_change` come
from the same per-location counter, `sync_counter`. The promise is that no change becomes
visible with a number lower than one a device was already given. The hole to keep shut: one
writer takes 5, another takes 6 and commits, a device pulls up to 6, then 5 commits and is never
seen. A Postgres sequence has that hole. What shuts it here:

- **One writer at a time.** `app.next_sync_seq` updates the location's counter row, and the row
  stays locked until that transaction commits. The next writer of the location gets its number
  only after the one before is visible (proven with two connections in
  `packages/contracts/tests/test_sync_seq_db.py`).
- **The database takes the number, in the statement that writes** (TM-257). Until then the lock
  only helped a writer that called `next_sync_seq` in the same transaction as its write, and
  wrote the number it got; a number taken on another connection, or written by hand, reopened
  the hole. Now `touch_sync` triggers set `change_seq` on every insert and update of an order or
  a shift and every insert of a cash movement, and `seq` on every insert into `sync_change`.
  **What the writer sends in those columns is ignored.** The triggers are named to run last,
  after the guards, so a refused write takes no lock.
- **A change to a part is a change of the order.** A statement that inserts, updates or deletes
  checks, lines, payments or events gives each order it touched a new number (the pull sends an
  order whole, so the order's number is the only one). A push that writes an order and its
  parts in several statements takes several numbers; gaps mean nothing.
- **A counter never goes back and is never deleted**, and an order or a shift cannot move to
  another location.

What the endpoints do with it:

- **Push.** One transaction per push (or per document). First `select app.lock_sync(tenant,
  location)`: it takes the location's lock without a number, so two pushes of one location run
  one after the other (also their read, merge and write of the same order) and neither can wait
  for a row the other holds. Then read, merge and write. Send nothing for `change_seq`. A push
  answers no cursor (contract v0.3), so it never needs the numbers. Do not write an order the
  merge left unchanged: every write takes a number and the devices would pull it again.
- **Pull.** Read `app.sync_head(tenant, location)` first: every change with a number up to it
  is committed and visible. Answer only what has a number above the cursor and up to that head
  (orders, shifts and cash movements by `change_seq`, the rest by `sync_change.seq`), oldest
  first, and give the number of the last thing sent as the cursor. Reading the head first
  matters when the pull is several queries: a change that commits between two of them has a
  number above the head and waits for the next pull, instead of being skipped by one query and
  passed by the cursor of another. A read-only `repeatable read` transaction does the same.
- **Snapshot.** The same: head first, as the cursor, then the rows; in one `repeatable read`
  transaction the snapshot and its cursor are one moment, and the first pull repeats nothing.
- **Catalog changes** (menu, modifiers, floor, stations, staff) are still the API's to record,
  with `app.record_sync_change` in the transaction that writes the row.

**From live orders to facts.** When an order closes, the server writes it to `sale_ticket`,
`sale_line` and `payment` under the tenant's `mermia_pos` source, one live batch per location
and business date, with `external_id` = the order id. A reopened order supersedes its facts.
That is the only bridge the existing metrics and costing functions need. It is not part of
TM-121; the tables allow it. Two things the projection must handle: `sale_line.menu_item_id` and
`sale_ticket.staff_id` are foreign keys, so a line whose item the server does not know cannot be
projected as it is, and an unknown waiter projects as null.

### 3.4 Who reads the POS tables

- **A device never reaches the database.** `/v1/pos/*` checks the bearer token in the backend
  (`pos_device.token_hash`, `revoked_at`), takes the tenant and the location from that row, and
  writes with the service role. There is no device role and no device policy.
- **A person's session** (`authenticated`) is filtered by tenant and location as every table,
  and for the tables in the list below also by permission. The policy reads the `app_role` claim
  (the member's role, issued with `tenant_id` and `location_ids`) and asks
  `app.has_permission('<permission>')`, which holds the role-to-permission table of
  `tamal_contracts.permissions` in SQL (`app.role_permissions`; a test fails when the two
  differ). No claim, an unknown role or an unknown permission reads nothing.

| Permission | Tables |
|---|---|
| `reports.read` | `pos_order`, `pos_check`, `pos_order_line`, `pos_payment`, `pos_order_event`, `pos_shift`, `pos_cash_movement` |
| `devices.manage` | `pos_device` |

A migration adds the check with `select app.require_permission('public.<table>',
'<permission>')` after `app.finish_table(...)`; the table comment then reads
`rls_class=L;loc_col=location_id;perm=reports.read`. The ERP tables that are "only for roles
with `finance.read`" can use the same call. Setup tables need no permission: every role holds
`catalog.read`. Writes never come from a session: the API checks `x-permission` and writes with
the service role.

### 3.5 What changed from the first draft, and why

| Draft | Built | Why |
|---|---|---|
| `staff.role` becomes `app.member_role` | New column `staff.pos_role`; `role` stays text | Imported staff carry free text ("mesero") and the import contract (`StaffIn.role`) sends it. |
| `menu_item.station_id`, `menu_item.is_available` | `menu_item_location` | A menu item is shared by the tenant's locations, a station belongs to one, and a dish sold out in one branch is not sold out in the other. |
| `menu_category` unchanged | `sort_order`, `is_active` added | The contract's `MenuCategory` carries them. |
| `pos_order_line.menu_item_id` nullable when unknown | Not null, no foreign key (as every reference a device sends) | `OrderLine.menu_item_id` is required, so the id has to be kept to send the document back. |
| Unique `(tenant_id, location_id, folio, business_date)` | An index, not unique | A device that lost its counter can repeat a folio, and that sale must still be stored. |
| A line changes only in `sent_at`, `void_*`, `check_id`, `discount` | Also `gross`, `discount_total`, `net`, `tax` | The server recomputes amounts after each merge (an order discount is shared out to the lines). |
| `sent_at`, a void, a reversal and a close are write-once | The earliest one stands: replaced by one that is not later, never cleared (TM-246) | Contract v0.2: with three or more devices the earliest fact can arrive last. |
| One clock for the order (`client_updated_at`) | A `*_changed_at` column per fact that can change, on orders and lines (TM-246) | Contract v0.2: a device that changes the note must not undo a change of table it never saw. |
| Checks replaced whole by the last writer | `pos_check.in_split`; the label, the order header and the check's order are fixed by trigger (TM-246) | Contract v0.2: nothing is moved to make a split fit, and "never changed" is enforced where the contract says the tables enforce it. |
| `flags text[]`, any value | Only the contract's flags, on orders, shifts and cash movements (TM-246) | A typo in a flag would hide a document from `GET /v1/orders?flagged=true`. |
| `change_seq` and `sync_change.seq` written by the backend with `app.next_sync_seq` | Written by triggers, whatever the writer sends; a part of an order that changes moves the order; the counter never goes back (TM-257) | The lock only closed the commit-order hole for a writer that took its number in the writing transaction. Now no writer can do otherwise. |
| The backend records a change of the location or the settings | Triggers on `location` and `tenant` (TM-257) | They are written by code that knows nothing of the POS (the back office, approved changes, admin scripts). |
| A change of `name`, `timezone`, `business_day_cutoff` or `receipt` reaches the devices (the list of TM-257) | Also `address` and `closed_weekdays` | The contract's `Location` carries them, and a device keeps the location whole. |
| Six total columns on the order, "seven" on the check | Six stored plus `due` generated, on both | `Totals` has seven fields. |
| No enum for a check's status or an event's kind | `app.check_status`, `app.order_event_kind` | They are closed lists in the contract. |
| `staff_location` and the link tables keyed by their pair | `id` plus a unique pair | Every table has `id` and `(tenant_id, id)`. |
| PIN uniqueness "with a trigger" (open question 1) | `pin_lookup` + `staff_is_active` + a partial unique index | An index cannot be raced; a trigger can. |
| Children of an order without `location_id` | `location_id` on each | The location policy needs the column (as `sale_line`, `payment`). |
| Orders readable by tenant and location (class L) | Class L plus `reports.read`; devices plus `devices.manage` | A waiter's or a cashier's login must not read shifts and payments by going around the API. |
| `sync_change` only | Plus `sync_counter` and two functions | `public` may hold no sequence, and a sequence would lose changes (above). |
| Unit prices are `numeric(20,6)` pesos (section 1) | `pos_order_line.unit_price` is `bigint` centavos | That is the contract's `OrderLine.unit_price`, and `sale_line.unit_price`. Section 1 speaks of ingredient prices. |

## 4. ERP tables (owner: Arturo)

### 4.1 Enum changes

New enums: `app.storage_area_kind (kitchen, bar, storeroom, other)`,
`app.stock_movement_kind (opening_balance, purchase, purchase_reversal, sale, sale_return,
production_in, production_out, waste, count_adjustment, manual_adjustment)`,
`app.count_status (open, closed)`, `app.purchase_status (draft, confirmed, reversed)`,
`app.capture_method (manual, cfdi, photo)`, `app.expense_kind (fixed, variable)`,
`app.recurring_period (weekly, biweekly, monthly)`.

### 4.2 Changes to existing tables

| Table | Add | Why |
|---|---|---|
| `ingredient` | `is_active boolean default true`, `is_prepared boolean default false`, `default_supplier_id` | Archive; sub-recipe output; order list. |
| `unit_conversion` | `is_default_purchase_unit boolean default false` | "caja = 12 pza" is already a row here with an `ingredient_id`; this marks the one to suggest. |
| `supplier` | `contact_name`, `phone`, `delivery_days smallint[]`, `notes`, `is_active` | Order list. |
| `purchase_doc` | `location_id`, `status app.purchase_status default 'confirmed'`, `capture app.capture_method`, `document_date`, `received_at`, `tax bigint`, `confirmed_by`, `confirmed_at`, `reverses_purchase_id`, `note`; `supplier_id` becomes nullable for drafts | Purchases are per location and start as drafts. |
| `purchase_line` | `qty_base numeric(18,6)`, `line_total bigint`, `match text` (`matched`, `suggested`, `unmatched`) | Stock in the base unit; review of captured lines. |
| `alert` | `kind`, `severity`, `title_es`, `body_es`, `subject_type`, `subject_id`, `data jsonb`, `first_seen_at`, `last_seen_at`, `acknowledged_by`, `acknowledged_at` | In-app alerts. Keep `rule`, `value`, `threshold`. |

### 4.3 New tables

| Table | Columns | Notes |
|---|---|---|
| `storage_area` | `location_id`, `name`, `kind`, `sort_order`, `is_active` | Class L. |
| `ingredient_location` | `ingredient_id`, `location_id`, `storage_area_id`, `min_qty`, `max_qty`, `tolerance_pct`, `shelf_order` | Unique `(tenant_id, ingredient_id, location_id)`. Class L. |
| `stock_movement` | `location_id`, `ingredient_id`, `kind`, `qty_delta numeric(18,6)`, `unit_cost numeric(20,6)`, `value bigint`, `occurred_at`, `business_date`, `source_type`, `source_id`, `source_line_id`, `created_by`, `note` | **Append-only.** Unique `(tenant_id, source_type, source_line_id, kind, ingredient_id)` so replaying a sale cannot discount twice. Index `(tenant_id, location_id, ingredient_id, occurred_at)`. Class L. |
| `stock_level` | `location_id`, `ingredient_id`, `on_hand numeric(18,6)`, `last_counted_at` | Maintained by a trigger on `stock_movement`. A pgTAP test asserts it always equals the sum. Class L. |
| `stock_count` | `location_id`, `storage_area_ids uuid[]`, `status`, `started_at`, `started_by`, `closed_at`, `closed_by`, `note` | Class L. |
| `stock_count_line` | `count_id`, `ingredient_id`, `storage_area_id`, `expected_qty` (frozen at start), `counted_qty` (null = not counted), `entries jsonb`, `counted_by`, `counted_at`, `unit_cost` (frozen at close) | Unique `(tenant_id, count_id, ingredient_id)`. `expected_qty` is not selectable by a role with only `inventory.count`. |
| `waste_entry` | `location_id`, `subject_type` (`ingredient`, `menu_item`), `subject_id`, `qty`, `unit`, `reason_code`, `note`, `photo_file_id`, `value bigint`, `occurred_at`, `business_date`, `created_by`, `source` (`erp`, `pos`, `void`), `order_line_id` | Class L. Its stock movements point back at it. |
| `production_batch` | `location_id`, `recipe_id`, `ingredient_id`, `produced_qty`, `expected_qty`, `unit_cost`, `produced_at`, `created_by`, `note` | Class L. |
| `expense_category` | `name`, `kind`, `is_active` | Class T. Seeded per tenant. |
| `expense` | `location_id`, `category_id`, `amount`, `business_date`, `payment_method`, `description`, `supplier_id`, `receipt_file_id`, `cash_movement_id` (unique), `created_by` | Class L, and only for roles with `finance.read`. |
| `recurring_expense` | `location_id`, `category_id`, `name`, `amount`, `period`, `proration` (`open_days`, `calendar_days`), `starts_on`, `ends_on` | Same access as `expense`. |
| `payroll_entry` | `location_id`, `period_start`, `period_end`, `amount`, `area`, `note` | Same access as `expense`. |
| `capture_usage` | `period char(7)` (`2026-12`), `kind`, `used int` | Unique `(tenant_id, period, kind)`. Backend-only. |

Functions to write with these tables (SQL, in centavos):

- `explode_sale_line(order_line)`: recipe in effect on the business date, plus modifier
  effects, to stock movements. A prepared ingredient with stock is discounted as itself.
- `daily_fixed_cost(location, date)`: recurring expenses and payroll spread over the open days.
- `income_statement(location, start, end, granularity)`.
- `count_variance(count)`.

## 5. Which contract model lives where

| Contract (`tamal_contracts`) | Table |
|---|---|
| `Order`, `Check`, `OrderLine`, `Payment`, `OrderEvent` | `pos_order`, `pos_check`, `pos_order_line`, `pos_payment`, `pos_order_event` |
| `Shift`, `CashMovement` | `pos_shift`, `pos_cash_movement` |
| `MenuItem` (`price`, `tax_rate`, `station_id`, `is_available`) | `menu_item` + the `menu_item_price` row in effect + the `menu_item_location` row of the location asked for |
| `ModifierGroup`, `ModifierOption`, `IngredientEffect` | `modifier_group`, `modifier_option`, `modifier_option_effect` |
| `Area`, `Table`, `Station` | `dining_area`, `dining_table`, `prep_station` |
| `Staff`, `PosStaff`, `Device` | `staff` (`role` is `pos_role`) + `staff_location`, `pos_device` |
| `Ingredient` (`purchase_units`, `levels`, `current_cost`) | `ingredient` + `unit_conversion` + `ingredient_location` + latest `ingredient_price` |
| `Recipe`, `RecipeLine` | `recipe`, `recipe_line` (a sub-recipe line is stored as `sub_recipe_id`; the contract shows the prepared ingredient) |
| `StockItem`, `StockMovement` | `stock_level`, `stock_movement` |
| `Count`, `Variance` | `stock_count`, `stock_count_line` |
| `Purchase`, `PurchaseLine` | `purchase_doc`, `purchase_line` |
| `Expense`, `RecurringExpense`, `PayrollEntry` | `expense`, `recurring_expense`, `payroll_entry` |
| `DishCost` | `dish_cost_snapshot` + the costing functions |
| `Alert` | `alert` |

## 6. Open questions

1. **PIN uniqueness.** Decided in TM-121: `staff_location.pin_lookup`, a second value derived
   from the PIN with a per-location secret, used only for that check (section 3.2). Where the
   secret lives is the backend's choice; the database only compares the values.
2. **Recipes per location.** Today a recipe is tenant-wide. A chain whose branches cook
   differently needs per-location recipes (it was already an open ticket). Decide before v1.1.
3. **Cost of goods basis.** The MVP uses the cost of each ingredient on the day of the sale.
   Moving-average cost is more accurate with volatile prices and can come later without a
   schema change, because every movement stores its `unit_cost`.
4. **Fiscal tables.** Customer invoices (CFDI) are not modelled until the provider is chosen.
