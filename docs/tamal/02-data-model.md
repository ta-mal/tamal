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

Built by `supabase/migrations/20261202100000_pos_tables.sql`, for contract v0.4
(`03-api-contract.md` sections 4 and 5). This section describes what it creates. **To read the whole POS schema in one page, go
to 3.7.** Where it differs from the first draft of this document, the reason is in 3.5; how
secrets are kept is in 3.6.

### 3.1 Enum changes

| Enum | Add |
|---|---|
| `app.member_role` | `cashier`, `waiter`, `kitchen` |
| `app.sale_channel` | `counter` |
| `app.menu_item_kind` | `other` |

New enums: `app.station_kind (kitchen, bar, other)`, `app.order_status (open, closed,
cancelled)`, `app.split_mode (none, by_item, equal)`, `app.check_status (open, paid)`,
`app.order_event_kind` (the fifteen values of `OrderEventKind`, `print_failed`,
`print_rerouted` and `reprinted` included; since v0.50.0 also `discount_removed`, #847), `app.shift_status (open,
closed)`, `app.cash_movement_kind (cash_in, cash_out, withdrawal, correction)`,
`app.device_platform (ios, android, macos, windows, web)`.

### 3.2 Changes to existing tables

| Table | Add | Why |
|---|---|---|
| `location` | `business_day_cutoff time not null default '05:00'`, `receipt jsonb not null default '{}'` | Business date of a late-night sale; receipt header. `closed_weekdays` already exists. #1201: `quick_notes jsonb not null default '[]'` (up to 12 notes, the one-tap chips of the POS note sheet) and `seats_enabled boolean not null default false` (the order's seat strip). #1250: `waiters_collect boolean not null default false` ("Los meseros pueden cobrar": a waiter holds `pos.pay` while it is on). |
| `tenant` | Settings stay in `settings jsonb`; the keys are `TenantSettings` in the contract | One typed shape instead of free keys. |
| `menu_category` | `sort_order int default 0`, `is_active boolean default true`; `target_food_cost_pct numeric(7,4)`, 0 to 100, null = none (#1236) | The contract's `MenuCategory` has them. The food-cost target of the category's dishes. |
| `menu_item` | `short_name text` (24 characters at most), `sort_order int default 0`, `sku text`; `open_price boolean not null default false` (#310); `sold_by_weight boolean not null default false` (#462); `min_weight_kg numeric(18,6)`, 0.001 to 1000, null = none (#477); `min_price bigint`, centavos, above 0, null = none (#750): an open-price dish's own price floor, held `price_changed` under it; `target_food_cost_pct numeric(7,4)`, 0 to 100, null = none (#1236): the dish's own food-cost target, over its category's and the restaurant's (`app.effective_food_cost_target`); `description text`, 1 to 240 characters, not blank, null = none (#1544): what the dish has, for the staff; `allergens text[] not null default '{}'` (#1544): only the 12 values of `tamal_contracts.catalog.Allergen`, no nulls, once each in that order (the write keeps them so); empty = the restaurant has not said | Kitchen tickets, order on the screen. Station and "86" are per location: `menu_item_location`. `open_price` ("precio abierto"): a POS line of it at any price raises no `price_changed`. `sold_by_weight` ("se vende por peso"): the price is per kilo and a POS line of it may have any quantity; its price is still checked. `min_weight_kg`: the least such a line may weigh; a new line under it is held `price_changed`. |
| `staff` | `pos_role app.member_role`, `is_active boolean default true`, `user_id` (nullable, to `app_user`, one staff row per login in a tenant), `pin_salt bytea` (16 bytes or more), `pin_key_sealed bytea`, `pin_iterations int` (100,000 to 5,000,000), `pin_digits` (4 to 6): all four or none | POS people. The free-text `role` stays for imported staff ("mesero"); `Staff.role` in the contract is `pos_role`. The PIN columns are not selectable by `authenticated`. The server keeps no verifier: it keeps the pin key (PBKDF2 of the PIN), **sealed** (3.6), and makes a verifier for each device when the device asks. |

`staff.location_id` stays for imported staff. POS staff use a link table:

| `staff_location` | |
|---|---|
| `staff_id`, `location_id` | Unique together. |
| `pin_lookup bytea` | Answers "does someone here already use this PIN". The backend derives it from the PIN with a key that is the same for everyone at the location, so equal PINs give equal values; the key comes from the server secret and is never stored (3.6). Backend-only: never sent to a device, not selectable by `authenticated`. |
| `staff_is_active` | A copy of `staff.is_active`, kept by two triggers, so the unique index `(tenant_id, location_id, pin_lookup) where staff_is_active` enforces "a PIN is unique among the active staff of a location". The backend changes a lookup only through `app.set_pin_lookups` (it cannot write the column itself, in an update or an insert, nor move a link to another person or location; a null or empty lookup removes the PIN) and re-activates a person who has a lookup only through `app.reactivate_staff` (a direct re-activation of such a person is refused, whether a PIN collides or not). Both are for a member of the tenant whose role holds `staff.manage`, scoped to the locations concerned. A PIN an active colleague uses, whether it is being set (also for an archived person) or a re-activated person's PIN was taken meanwhile, is answered `pin_taken` and written to `audit_log` (`staff.pin_collision`: who tried, for whom, where; never the colleague or the PIN); after 5 collisions of one manager in 24 hours, or 10 of all managers at one location, every PIN that manager sets there is answered `wait` until enough of them are a day old, so the answers cannot be used to collect the team's PINs. An owner keeps the limit per person but is not held back by the cap per location (the owner's collisions are still logged and counted there). Callers may make the limits stricter, never looser. The backend commits after `pin_taken`: a rollback would forget the collision (TM-273). |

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
| `pos_table_mark` | X | (#1923, contract 5.22) A table's hold and service, one row per table at most: `location_id`, `table_id` (to `dining_table`), `held`, `held_for` ("HH:MM" or null), `hold_name` (at most 24 characters, the only personal data, never logged), `hold_changed_at`, `hold_by`, `out_of_service`, `service_changed_at`, `service_by`. Unique `(tenant_id, table_id)`. Written only by `app.pos_set_table_mark` (security definer, the backend's): checks the device, the person's `pos.sell` (hold) or `pos.void` (service) at the location, the table and the clock, keeps the change that stands (contract 5.22 step 4) and writes `table.hold_set` or `table.service_set` audit rows with `has_name`, never the name. A change touches the table's catalog row for the pull (`sync_catalog`). |
| `modifier_group` | T | `name`, `min_select`, `max_select`, `is_active`. Check `min_select >= 0`, `max_select >= 1`, `min_select <= max_select`. |
| `modifier_option` | T | `group_id`, `name`, `price_delta bigint`, `sort_order`, `is_active` |
| `modifier_option_effect` | T + `costing.read` | `option_id`, `ingredient_id`, `qty_delta numeric(18,6)` (base unit, signed, not zero). Unique `(tenant_id, option_id, ingredient_id)`. |
| `menu_item_modifier_group` | T | `menu_item_id`, `group_id`, `sort_order`. Unique `(tenant_id, menu_item_id, group_id)`. |
| `pos_device` | L + `devices.manage` | `location_id`, `name`, `platform`, `app_version`, `folio_prefix` (1 to 6 capitals or digits; unique per location and never reused, not even after the device is un-paired), `token_hash` (SHA-256 of the bearer token, hex; unique across tenants because the backend finds the device by it), `paired_by` (to `app_user`), `paired_at` (the latest pairing: a new QR moves it; `created_at` is the first), `last_seen_at`, `revoked_at`, `verifier_key_salt` (32 bytes, new at each pairing with a new code) and `verifier_key_version`: what the device's verifier key is derived from; the key itself is not stored (3.6). `id` is the id the device generated. `token_hash` and the two `verifier_key_*` columns are not selectable by `authenticated`. `id`, `tenant_id` and `location_id` never change and the backend never deletes a device (un-pairing, `app.revoke_device` (TM-159), sets `revoked_at` and removes the device's `pos_session_token` rows; a push holds its device's lock shared and the un-pairing takes it exclusive, so no push lands after it and pushes cannot hold it off; the backend has no TRUNCATE either), so a device id stays with the place it was first paired to; a tablet moved to another location pairs there under a new id (TM-274). |
| `device_pairing_code` | X | `location_id`, `code_hash` (the SHA-256 of the pairing token, hex: 3.6; contract v0.5; for a typed code of 40 bits (v0.44.0, #319) an HMAC-SHA-256 under server secret v1, `ServerSecrets.typed_code_hash`), `device_name` (the name the manager gives on the phone, up to 120 characters; `20261208140000_qr_pairing.sql`), `expires_at`, `used_at`, `device_id` (the device that used it, set with `used_at`; a device of the code's own location: the key is `(tenant_id, location_id, device_id)`), `retry_hash` (the SHA-256 of the device's retry secret, hex, set with `used_at`; contract v0.7, `20261208233000_pairing_retry_proof.sql`), `created_by` (to `app_user`). Until it expires, the device that used a code can pair with it again (a lost answer) while it is not un-paired and only with the same retry secret, and no other can; a code spent with no `retry_hash` (before v0.7) pairs no one again. So a used code stays alive, and every stored code is unique across tenants (pairing has only the code, no tenant): the backend picks another code when the insert collides. When it makes a new one it deletes codes that expired or were used more than a day ago, never newer ones, so an old QR answers expired or used and never counts as a wrong code. |
| `device_pairing_failure` | X | `address` (a keyed hash of the caller's network address: an IPv4 address or an IPv6 /64), `site` (a keyed hash of the IPv6 /48; null when the address is its own site), `failed_at`, `forgiven_at`. One row per wrong pairing code; no tenant, because a wrong code belongs to none. `app.pairing_wait(address)` answers how many seconds the caller must wait (0: go) and locks the site until commit; `app.pairing_failed` and `app.pairing_succeeded` record the outcome (the address key is `<site>` or `<site>:<caller>`, TM-949). Five wrong codes in ten minutes per caller, fifty per site (a caller with no site above it: its five); a pairing sets `forgiven_at` on the caller's own wrong codes, which leave its budget but stay in the site's count. When all addresses together have 200 in the window (a site counts at most 5 of them), an address with any wrong code waits until its own leave the window or the count drops, and an address with none still goes unless its site already has 5 wrong codes: a flood cannot stop a restaurant from pairing (TM-272, TM-949). The count of all addresses is read under a lock, one caller at a time. Each number is an argument with that default. |

The existing `modifier_link` (an item used as a modifier of another item) stays for imported
data. The POS uses modifier groups.

**Orders** (class L, readable with `reports.read`). These are the live, mergeable documents of
`tamal_contracts.pos`. Checks, lines, payments and events carry `location_id` too, tied to the
order's by a composite foreign key.

| Table | Columns |
|---|---|
| `pos_order` | `location_id`, `business_date`, `folio`, `channel`, `table_id`, `table_label`, `guests`, `status`, `split_mode`, `reopen_count`, `opened_at`, `opened_by`, `assigned_to`, `device_id`, `closed_at`, `cancelled_at`, `merged_into_order_id`, `note`, `name` (#1246: the optional name of an order with no table, up to 40 characters), `discount jsonb`, `subtotal`, `discount_total`, `tax`, `total`, `tip`, `paid`, `due` (generated: `total - paid`), `gross` (generated: `total + discount_total`), `flags text[]`, `client_updated_at`, `change_seq bigint` (written by the database), and the seven clocks of `Order.changed_at`: `table_changed_at` (dates `table_id` and `table_label`), `guests_changed_at`, `assigned_to_changed_at`, `note_changed_at`, `name_changed_at`, `channel_changed_at`, `discount_changed_at`, `split_changed_at` (dates `split_mode`, which checks are in the split and their numbers). Index `(location_id, business_date, folio)`, **not unique** (TM-1655: without `tenant_id` first, so no tenant-led index can stand in for the push's folio twin lookup; a location id names one tenant's location, and the tenant is still checked). |
| `pos_check` | `order_id`, `seq`, `label`, `equal_part int`, `equal_parts int`, `in_split boolean default true`, `status app.check_status`, `fiscal_status`, the same eight total columns (six stored, `due` and `gross` generated). Unique `(tenant_id, order_id, seq)`, deferrable so a merge can renumber. A check that a line or a payment points at cannot be deleted; one that nothing points at can. `in_split` false: the last split leaves the check out, but something still points at it. `status`, `equal_part`, `in_split` and the amounts are written by the server. |
| `pos_order_line` | `order_id`, `check_id` (a check of the same order), `menu_item_id`, `name`, `short_name` (the item's short name when it was sold, 24 characters at most), `sold_by_weight boolean` (null: unknown, an older line; fixed once written; #760), `qty`, `price bigint` (centavos with IVA, as `sale_line.unit_price`), `price_approved_at`, `price_approved_by`, `price_authorization_proof` (a manager's PIN allowed a price under the dish's floor; all three or none; fixed once written; #750), `tax_rate`, `modifiers jsonb`, `note`, `allergy jsonb` (`OrderLine.allergy`, `{allergens, other}`, the guest's allergy marked "Alergia"; null: none; fixed once written; #1547), `seat`, `station_id`, `created_at_device`, `created_by`, `device_id`, `sent_at`, `void_at`, `void_by`, `void_authorized_by`, `void_authorization_proof`, `void_reason_code`, `void_note`, `void_was_prepared`, `replaces_line_id` (the line this one replaces, as sent), `superseded_by` (the line that counts in its place: computed by the server, a line of the same order, checked at commit), `discount jsonb`, `gross`, `discount_total`, `net`, `tax`, and the two clocks of `OrderLine.changed_at`: `check_changed_at`, `discount_changed_at`. |
| `pos_payment` | `order_id`, `check_id` (a check of the same order), `shift_id`, `method app.payment_method`, `amount`, `tip`, `tip_authorized_by`, `tip_authorization_proof` (a manager's PIN allowed a tip over 30 % of the check; both or neither; fixed once written; #858), `tendered`, `change`, `reference`, `created_at_device`, `created_by`, `device_id`, `reversal_at`, `reversal_by`, `reversal_authorized_by`, `reversal_authorization_proof`, `reversal_reason_code`, `reversal_note`. |
| `pos_order_event` | `order_id`, `kind app.order_event_kind`, `at`, `by`, `authorized_by`, `authorization_proof`, `device_id`, `reason_code`, `note`, `data jsonb`, `unproven boolean` (the server could not prove its person when it arrived; set once, #1575). **Append-only** (triggers and privileges as `audit_log`). |
| `pos_shift` | `location_id`, `device_id`, `business_date`, `opened_at`, `opened_by`, `opening_float`, `status`, `closed_at`, `closed_by`, `counted jsonb`, `counted_cash`, `device_expected_cash`, `expected_cash` (server), `difference` (server), `close_note`, `close_opening_float` (since contract v0.43, #718: the float the close's `device_expected_cash` was summed from; null for an open shift or a close from before v0.43; changes only with the close), `flags text[]`, `client_updated_at`, `change_seq`; since contract v0.8 `received jsonb` and `resolved_*` (#293), since v0.8.1 `recount jsonb`, the standing recount (#362); since v0.16 `close_received_at`, the database's clock when the close was first stored (set only by the `stamp_close` trigger; a shift report compares it with the `created_at` of payments, order events and shifts to list the sales that moved after the count, #383). |
| `pos_cash_movement` | `shift_id`, `location_id`, `kind`, `amount`, `reason_code`, `note`, `expense_category_id` (no foreign key until the ERP migration creates `expense_category`), `corrects_id`, `created_at_device`, `created_by`, `authorized_by`, `authorization_proof`, `device_id`, `change_seq`, `flags text[]` (written when the movement arrives). **Append-only.** |
| `pos_pin_session` | `location_id`, `staff_id` (as sent), `device_id` (a paired device: a session of another device than the one that pushes is rejected), `started_at`, `proof`, `flags text[]`. "This person typed their PIN on this device at this instant" (`PinSession`), as the device pushed it. **Append-only**, backend-only, and no `change_seq`: no device pulls one. Indexed to find the sessions of a person on a device that cover an instant. |
| `pos_session_token` | `location_id`, `pin_session_id`, `device_id`, `staff_id`, `token_hash` (SHA-256 of the token, unique), `expires_at`. The short-lived token a verified PIN session gets for the back office (`StaffSession`). Backend-only. Un-pairing the device ends its tokens because every call also checks the device and the person; setting the person's PIN again or clearing it deletes their rows (trigger `pin_change_ends_tokens` on `staff`, #593); rows expired 13 hours ago are deleted by the route for its device and by the hourly job for every device (`mermia_api.pin_token_cleanup`, #593). |
| `pos_push_key` | `location_id`, `device_id`, `key_hash` (SHA-256 of the `Idempotency-Key`), `fingerprint` (SHA-256 of the pushed documents without `sent_at`), `response jsonb` (the `PushResponse` to replay), `expires_at` (72 hours after it arrived). Unique per device and key; what a key stood for and its answer never change. Backend-only. |
| `sync_counter` | `location_id` (unique), `last_seq bigint`. Backend-only. One row per location: the number of its last change. It only goes up and is never deleted (triggers). `app.next_sync_seq(tenant, location)` adds one and returns it, and holds the row until the caller commits; `app.lock_sync` takes the same lock without a number; `app.sync_head` reads the last committed number. `xact_id` (xid8), `xact_started` and `xact_first_seq`: the transaction that took the location's last number, when it started, and the first number it took there; `app.next_sync_seq` sets them (see "A change to a part is a change of the order" below). |
| `sync_change` | `location_id`, `seq bigint` (unique per location; written by the database from `sync_counter`), `entity_type`, `entity_id`, `deleted boolean`, `at`. The pull reads this for everything that is not an order, a shift or a cash movement. Backend-only. A row never changes; old rows can be deleted. `app.record_sync_change(tenant, location, entity_type, entity_id, deleted)` writes it; a null location writes one row per location of the tenant (a tenant-level row: a menu item, a modifier group). **Every row is written by a trigger**, whoever makes the change: the catalog's (see "Sync numbers" below), and `location` (entity = the location) when its `name`, `timezone`, `address`, `business_day_cutoff`, `closed_weekdays`, `receipt`, `quick_notes`, `seats_enabled` or `waiters_collect` changes, and `settings` (entity = the tenant, one row per location) when `tenant.settings` changes. |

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
  and the two set-once facts below; its `short_name` and its `replaces_line_id` are fixed too,
  also when it has none; its `superseded_by` is the server's and changes like an amount. A payment, except its reversal. A shift's opening
  (`expected_cash`, `difference`, `business_date`, `flags`, `client_updated_at` and `change_seq`
  stay writable). Lines and payments cannot be deleted. Writing the same value again is not a
  change, so the merge can store a whole document without comparing column by column.
- **Set once, and the earliest stands.** A line's `sent_at`; a line's void (the `void_*`
  columns with its authorization proof, dated by `void_at`); a payment's reversal (`reversal_*`
  with its proof, dated by `reversal_at`); a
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
  `tamal_contracts.pos.SyncFlag`, ten of them. PIN sessions carry flags too. The list is `app.sync_flags()`, and `app.is_sync_flags` checks against it. A
  new flag in the contract needs a migration that replaces `app.sync_flags`; a test compares
  the two lists and fails until they are equal.
- **Proofs** (`03-api-contract.md` section 5.7). Beside every `authorized_by`
  there is an `authorization_proof`: 32 bytes in base64 (`^[A-Za-z0-9+/]{43}=$`), null when
  nobody authorized. A void's and a reversal's proof belongs to its group: written with it,
  replaced only with it, absent without it. A discount's proof is a key inside the `discount`
  object. The database stores proofs; checking them is the merge's work, which needs the keys
  of 3.6.
- **Bounds** (`03-api-contract.md` section 4). Every whole number of a POS
  document that is not money stops at 9,999: `guests`, `seat`, a check's `seq` and `equal_part`
  from 1, `equal_parts` from 2, `reopen_count` from 0. A line's `tax_rate` is not negative.
  The numbers inside `jsonb` columns (a modifier's `qty`, the `count` of a denomination in
  `pos_shift.counted`) are the contract's to check, like everything else in those columns.
- `pos_order.status`: `closed` needs `closed_at`; `cancelled` needs `cancelled_at`. A reopened
  order may keep the `closed_at` it had.
- Every other check constraint repeats a rule the contract already validates (a void or a
  reversal is whole, `tendered = amount + tip + change`, a correction points at a movement and
  is not zero), so a document that passed validation is not refused by the database. The POS
  documents also validate the database's two own rules: a
  closed or cancelled order carries its time, and no text in an order, a shift or a cash
  movement is blank (null, not `""` or spaces).
- **Blank text outside the documents is still the API's to refuse.** Every text column of the
  database refuses a blank, and the contract's other models do not: a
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
- **The database takes the number, in the statement that writes.** The lock alone only helps
  a writer that calls `next_sync_seq` in the same transaction as its write, and writes the
  number it got; a number taken on another connection, or written by hand, would reopen the
  hole. So `touch_sync` triggers set `change_seq` on every insert and update of an order or
  a shift and every insert of a cash movement, and `seq` on every insert into `sync_change`.
  **What the writer sends in those columns is ignored.** The triggers are named to run last,
  after the guards, so a refused write takes no lock.
- **A change to a part is a change of the order.** A statement that inserts, updates or deletes
  checks, lines, payments or events gives each order it touched a new number (the pull sends an
  order whole, so the order's number is the only one), except a part written in a transaction
  that already numbered its order: it takes no number, because the order commits whole at that number and no pull can have read it
  yet; so a push that writes an order and its parts takes one number for the order (an upsert of
  an existing order takes two: its insert's trigger, then its update's), not one per part. A
  part written in a later transaction still gives the order a new number. `touch_sync_order`
  renumbers an order only when its number is older than the first number its transaction took
  at the location (`sync_counter.xact_first_seq`). Gaps mean nothing.
- **A counter never goes back and is never deleted**, and an order or a shift cannot move to
  another location.

What the endpoints do with it:

- **Push.** One transaction per push (or per document). First `select app.lock_sync(tenant,
  location)`: it takes the location's lock without a number, so two pushes of one location run
  one after the other (also their read, merge and write of the same order) and neither can wait
  for a row the other holds. Then read, merge and write. Send nothing for `change_seq`. A push
  answers no cursor (`03-api-contract.md` section 5.5), so it never needs the numbers. Do not write an order the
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
- **Catalog changes** (menu, modifiers, floor, stations, staff) are recorded by the database
  (TM-161): a `sync_catalog` trigger on every catalog table records, at commit, the thing the
  row belongs to (a price, an "86", a group link or a recipe records its menu item; an option or
  its ingredient effect records its group; a staff link records the person) at the locations it
  concerns, old and new. A category that is added, removed, archived, restored, moved to
  another location or under another parent also records every category under it and their
  items; an area likewise records its tables, a modifier group the items that use it, and a
  station the items that print there (TM-289). Before it records, it locks the sequence of
  every location of the tenant in id order. A transaction that already holds one location's
  change number when a catalog trigger runs can still deadlock with another doing the reverse
  (Postgres aborts one with 40P01), so the caller of a catalog write must retry the
  transaction on 40P01. The confirmation backfill (`confirm/backfill.py`) and
  `apply_pending_change` (`confirm/apply.py`, when it owns the transaction) do; inside a
  caller's own transaction the caller retries. A
  writer no longer calls `app.record_sync_change` for them (calling it as well is harmless: one
  more row).
- **Membership and tombstones** (TM-161). `app.pos_sync_members(tenant, location)` is the
  catalog a device at the location holds: active categories under no category that is not
  held, active modifier groups, active menu items in a held category with a price at the
  location in effect today (`app.business_today`, the business day with the location's cutoff
  since #1497; imported `modifier` items excluded), the
  location's active areas and stations, its active tables in an active area, and active people
  with a POS role linked to it. A held thing never points at one that is not held: archiving
  or restoring a modifier group also records the menu items that use it, and a station the
  items that print there (TM-289), so a document built from them can leave out an archived
  group or station and every device follows. The snapshot
  sends these; the pull sends a changed thing that is still a member as an upsert and one that
  is not (archived, deleted, moved, unlinked, its category or area archived) as a deleted id.
  Every row membership depends on records the things it decides, so membership cannot change
  without a number; the day is recorded by the reads themselves (below).
- **Read functions** (TM-161). `app.pos_sync_page(tenant, location, after, head, limit)`: each
  thing with a number in `(after, head]` once, at its last number, oldest first, with
  `present` false for a tombstone. `app.pos_snapshot_documents(tenant, location)`: the ids of
  `open_orders`, `open_shifts`, `shift_orders` and `cash_movements`. The Python side, ids only,
  is `mermia_api.pos.sync_read`.
- **Pruning** (TM-161). `app.prune_sync_changes(tenant, location, through)` deletes the change
  rows up to `through` (at most the head) and raises `sync_counter.pruned_through`, which only
  goes up; `app.sync_floor` reads it. A pull from a cursor below the floor, above the head, or
  not given for this location answers `reset_required`.
- **The day** (TM-287). The day changes things without a write: a price or a recipe whose
  `effective_from` or `effective_to` is crossed changes an item's price, whether it is held, or
  its `has_recipe`. `app.record_sync_day(tenant, location)` records, at the location, every
  menu item with such a date between `sync_counter.dated_through` (the last day recorded there;
  null: none, so the first run records every dated item up to today) and the location's
  `app.business_today`, in either direction (a timezone or cutoff change can move the day back), then sets
  `dated_through` to today. It writes and takes the location's lock only on the first call of a
  day. The snapshot and the pull call it in a transaction of their own before they read, and
  read only when `app.sync_dated_through` equals the day they read with (else they record
  again). So whatever a device read on one day, every item a later day changes is recorded with
  a number above that read's head, and an old cursor still ends equal to a fresh snapshot. No
  scheduled job is needed for it (none exists yet). `app.prune_sync_changes` is not scheduled
  either (TODO in `app.pos_sync_page`).

**From live orders to facts.** When an order closes, the server writes it to `sale_ticket`,
`sale_line` and `payment` under the tenant's `mermia_pos` source, one live batch per location
and business date, with `external_id` = the order id. A reopened order supersedes its facts.
That is the only bridge the existing metrics and costing functions need. It is not part of
TM-121; the tables allow it. Two things the projection must handle: `sale_line.menu_item_id` and
`sale_ticket.staff_id` are foreign keys, so a line whose item the server does not know cannot be
projected as it is, and an unknown waiter projects as null.

Built in TM-291 (`20261208200000_pos_sales_facts.sql`, `mermia_api.pos.sales_facts`). After the
push writes an order, `app.pos_project_order` writes its facts, in a savepoint of their own (a
refused fact is logged at ERROR, leaves the order a gap and never refuses the sale):

- SR and POS meet at each location's **cut-over date**, its Tamal start (`pos_sales_cutover`,
  backend only; ERMO, 2026-12-07). Before it, the location's SR data counts and its POS orders
  project no facts (gap `before cut-over`); from it on, POS counts, the SR loader refuses a
  report that reaches it (`period.after_cutover`) and no SR batch of those days becomes
  `applied` (trigger `pos_sales_sr_guard`, which takes the location's cut-over lock, as a date
  change does; TM-316). With no date,
  no POS fact counts and SR works as before (open question in `docs/decisions/data-model.md`).
  An owner, admin or manager of the location sets, moves or removes it
  (`app.pos_sales_set_cutover`, audit-logged with what it removed; refused while SR sales are
  applied on the new date or later, or while a day it hands back to SR has a held order), and
  `mermia_api.pos.sales_approvals.set_cutover` re-projects the days it moved, up to the
  location's business tomorrow. Since TM-314 the date commits first, with the days left to
  re-count in `pos_sales_cutover_pending` (backend only: the days and the last order done), and
  the re-count runs in short chunks (`mermia_api.pos.cutover_drain`); until it is done its
  orders are `cut-over pending` in the reconcile, no SR batch of those days applies, and the
  sales readers count none of its days (they are missing days, `app.sales_recounting_days`);
  since TM-394 the readers also flag them by name (`recounting`, `app.sales_recounting_flag`).
- A **flagged change holds the facts** (ERMO, 2026-12-07): while an order carries
  `permission_missing`, `sync_conflict` or `identity_unverified`, nothing changes its facts.
  They keep the order's last clean version (none for a new order), and the order's gap says
  `held: <flag>`, with its live payments and total. An order merged into another while it still
  has a live line or payment is held the same way: it keeps its last clean facts (none if it
  never had any), so while held a sale paid before the merge also counts in the order it went
  into (the gap names the target and the money), whichever push came first. An owner, admin or manager of the location
  clears it (`app.pos_sales_clear_hold`, audit-logged; `sales_approvals.clear_hold`) for the
  `change_seq` the reconcile showed them (`changed` if the order moved since), which approves the
  order at that version (kept in `pos_sales_hold_clear`) and re-projects it. Its next change, if
  still flagged, is held again, except for a merged-away order held by `merged_into` alone: it
  stays cleared while its money is as the person cleared it (`pos_sales_hold_clear.money`; a
  table move or a note keeps it, a dish, quantity, price, discount, void, tip or payment holds it
  again; #317, ERMO 2026-12-10). Clearing a closed merged-away order from its `held: merged_into`
  row records where its lines go (`pos_sales_hold_clear.merge_target`: the order the row named,
  when its sale counts at the same location); its lines the merge did not void then count only
  there, and it keeps its voids and payments with total 0, listed `merged_away` until marked as
  seen. A clearance that recorded nowhere keeps the lines; if that changes later either way, the
  order is held again as `held: merged_into` for a person. A cancelled one keeps its whole
  cancellation (#318, decided by ERMO 2026-12-10).
- A `closed` order is a `paid` ticket, a `cancelled` one a `cancelled` ticket; an `open` order
  (also reopened) has none, and loses any it had. An empty order merged into another (no live
  line or payment) has a ticket as the order stands (its voided lines, no sale, no payment), and
  the gap says `merged_away` (TM-333), only when its close or cancel reached the server in an
  earlier write than its merge (TM-339: `pos_order.ended_seq` < `merged_seq`, the location's
  change sequence of the write that first stored each), or, in the same write, when one device's
  `closed` or `cancelled` event comes strictly before its `merged_out` event on that device's
  clock (its latest end-or-reopen event before the merge, with no `reopened` event from any
  device at or after it; a later duplicate end from any tablet is not read, #342). A merge that
  came first, or in the same write without that (equal instants, two devices, a missing event), is the merge of an open order: no ticket, no gap. In the same
  write, a closed order that took a payment (since reversed) still keeps its voids. Such a
  ticket is `sale_ticket.voids_only` (TM-337): no reader counts it as a paid ticket (not in the
  day's tickets, guests or average ticket, nor in the staff, channel, hour or payment
  breakdowns); a cancelled one still counts in the cancellations. The ticket's
  `business_date` is the order's, so a late fact changes the ticket on the day the order was
  opened, never on the day the fact arrived.
- A dish refund of a closed bill (`dish_refunded`; TM-1687) is a `sale_ticket` of its own with
  negative amounts, its lines and a negative payment, tied to the bill's by `refund_of` and dated
  on the business date it was refunded (never before the bill's). Every sum of tickets or lines is
  net of it; it is no ticket, its tip is no sale, and `app.v_item_sales_daily.refunded_units` says
  what to add back to work out a cost (the food was used). It is held, removed and re-projected
  with its bill, and one dated past tomorrow holds the bill as `out_of_window`. The money is
  `tamal_pos_core.dish_refund`'s, never worked out in SQL.
- A bill a guest left without paying (`walked_out`, "Se fue sin pagar"; #1994) is a `paid` ticket
  worth only what its payments took (`tamal_pos_core.walkout.sale_total` and `sale_tax`), so the
  payments add up to it and it is never `payments_differ`. Its lines keep every dish with its
  units (cooked: the cost counts them; never a void or waste) and share what was not paid out of
  their `net` and `tax`, so every sum of tickets or lines leaves the walkout amount out. Nothing
  is charged to the waiter. One the server marked `unproven` counts for nothing until vouched:
  the bill is held with money due. The money is `sales_facts.project`'s; the database adds only
  the enum value (20261230240000).
- The discount is on the lines (their own plus their share of the order's), and the ticket's
  `discount` is 0: the readers add the two, so a ticket day's line nets add up to its sales.
- A superseded line is no fact. A voided line is `is_void`, worth its gross less its own
  discount (what was voided). A reversed payment is no payment. A cancelled ticket is worth the
  sum of its lines. `unit_price` is the line's `price` (modifiers are inside `net`).
- Fact ids are `md5(tenant, kind, POS id)`: stable, so a re-push or a late fact rewrites the
  same rows; `external_id` is the POS id. Only what differs is written, so projecting again
  writes nothing, and nothing here takes a sync number.
- A line whose menu item is unknown is left out (the ticket's total still counts it). A re-push
  of the same order is `unchanged` and projects nothing, so it does not heal by itself: the order
  gets a gap (below).
- Only business dates from the day the location's first device was created (`created_at`, which
  a re-pair never moves) minus 1 day to its business today plus 1 day are projected, and only facts within the plausibility bounds (a line's qty at most 9999,
  a unit price at most 100,000.00 pesos, a line or a ticket at most 1,000,000.00, a
  location-day's POS sales at most 10,000,000.00; provisional, waiting on ERMO). Otherwise the
  order is stored and its facts are held (any it had stay).
- An order whose facts do not count yet (before the cut-over), are refused by the database,
  held, or written but not whole (a line left out; a paid ticket whose payments do not add up to
  its total, as after a cleared hold of a payment reversed after the close) gets a row in
  `pos_sales_gap` (backend only), which a whole projection
  deletes. `mermia_api.pos.sales_reproject.gaps` lists those orders and every closed or
  cancelled order whose ticket is missing or stale; `reproject` rebuilds the facts of an order,
  a location-day or a range from the stored orders, writing only what differs; an hourly job
  (`mermia_api.pos.reproject_job`, TM-313) runs it over the rows it can heal. A `merged_away`
  row is informational: once an owner, admin or manager of the location acknowledges it at the
  order's `change_seq` (`sales_approvals.acknowledge`, audit-logged; TM-338), `gaps` leaves it
  out until the order changes again.
- The day's batch moves its `applied_at` to the last change of its facts (`meta.as_of`), and it
  is never rolled back or superseded: its tickets follow their orders.
- **`pos_factura_request`** (#1904, proposed "nota-factura", `03-api-contract.md` section 5.16):
  a guest's invoice data, one row per request the device made (`id` the device's). `tenant_id`,
  `location_id`, `device_id`, `order_id` and `check_id` (no foreign key to the order: it may arrive
  later), `rfc`, `email`, `name`, `postal_code`, `tax_regime`, `flags` (what the server found
  wrong: `rfc_invalid`, `email_invalid`, `postal_code_invalid`, `order_unknown`), `requested_at`,
  `requested_by` (a staff id of the tenant, else null), `done_at` and `done_by`. Never rewritten by
  a later push; read only with `pos.reopen` (3.4).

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
| `reports.read` | `pos_order`, `pos_check`, `pos_order_line`, `pos_payment`, `pos_order_event`, `pos_shift`, `pos_cash_movement`; main's `sale_ticket`, `sale_line`, `payment`, `item_sales_agg`, `daily_sales_agg`, `daily_location_metrics`, `import_batch` (and `import_issue` through it), `source`, `pending_change`, `audit_log` |
| `costing.read` | `ingredient_price`, `recipe`, `recipe_line`, `dish_cost_snapshot`, `price_suggestion`; the POS's `modifier_option_effect` (TM-555); the ERP's `stock_movement`, `waste_entry_cost`, `production_batch_cost` (TM-562), `stock_count_expected` (TM-659) |
| `purchasing.read` | `supplier`, `ingredient_alias`, `purchase_doc`, `purchase_line`, `purchase_order`, `purchase_order_line` |
| `inventory.read` | `ingredient`, `unit_conversion`, `ingredient_import` |
| `alerts.read` | `alert` (a kind other than `low_stock` also asks for `costing.read`, TM-659) |
| `devices.manage` | `pos_device` |

**An open shift's money asks for `pos.reopen` too** (#1753, proposed "fondo-solo-reabre",
`20261228170000_pos_open_shift_reopen_only.sql`). A `pos_shift` row still open, and a
`pos_cash_movement` row unless the shift it names is a counted shift of its tenant and location,
also ask for `pos.reopen` (owner, admin, manager; by account or PIN), and so do their
`audit_log` rows (`entity_type` `pos_shift` or `pos_cash_movement`: a pushed shift's whole
document, a movement's amount, a cleared conflict's floats) until the shift is counted: its float with the cash
rows adds up to what the drawer should hold, which the blind count keeps from whoever may not
reopen (support reads them once the shift is counted). The rule follows `reports.read` in the
same policy, as the alert's `costing.read` does. The device's snapshot and pull read as the
backend and still carry the open shift to the paired tablet.

**A guest's invoice data asks for `pos.reopen`** (#1904, proposed "nota-factura",
`20261230200000_pos_factura_request.sql`). `pos_factura_request` holds what a device wrote down
when a guest asked for a factura: the RFC, the email and, when given, the name or business name,
the postal code and the SAT tax regime code, with the order, the check, who asked, the server's
flags and when a manager marked it done. The row's id is the device's; the device route writes it
with the service role (`app.pos_add_factura_request`, first write wins), and so does marking it
done (`app.set_factura_request_done`) once the route has checked the manager's PIN session and
`pos.reopen`; its audit row holds only the change of status. A session reads it only with `pos.reopen` (owner, admin, manager; by account or PIN; the
`finance.read` holders are among them): a waiter, cashier, cook or support reads nothing. The
order has no foreign key on purpose: the server stores a request whose order has not arrived yet.

Main's tables are on the list too (`20261202100200_main_tables_by_role.sql`): without it a
cashier, waiter or kitchen login would read costs, sales and purchases. Owner, admin, manager and support hold all five read permissions, so their reads and
the read RPCs (security invoker) are unchanged; a claim without `app_role` reads none of these
tables. The tenant, its locations, the menu, the floor and staff stay without a permission;
a modifier option's ingredient effects are recipe quantities, so they ask for `costing.read`
(`20261212170000_modifier_effect_costing_read.sql`, TM-555). The storeroom's money is costing
data too (`20261212210000_storeroom_costs_need_costing_read.sql`, TM-562): the stock ledger asks
for `costing.read`, and what a waste entry or a production batch cost lives in its own
`costing.read` table. The kitchen (`inventory.read`) keeps stock on hand, counts, waste and
production, without money: the only money columns it can read are the menu's sale prices (pgTAP
`69_storeroom_costs_by_role.test.sql`).

**A PIN session reads less** (`03-api-contract.md` section 5.7). A token of `pos_session_token` lets
a person who came in by PIN call the back office. When the backend reads for them as
`authenticated`, it adds the claim `session: "pin"`; a person's own login carries `session:
"account"`. `app.has_permission` gives the eight permissions of
`PIN_SESSION_EXCLUDED_PERMISSIONS` (`staff.manage`, `devices.manage`, `settings.manage`,
`finance.read`, `finance.write`, since contract v0.15 `sales.review`, since v0.30 `costing.read`,
#643, and since v0.32 `purchasing.read`, #648, both proposed) only when the claim says `account`:
a PIN session, a claim that does not say, and any other value do not hold them, whatever the
role. So no PIN session reads `pos_device`, nor will one read the finance tables that use
`require_permission`, nor any `costing.read` table (prices, recipes, dish costs, the stock ledger,
waste and batch costs: their cost columns come back null), migration
`20261214190000_pin_session_no_costing.sql`, nor any `purchasing.read` table (suppliers, aliases,
purchases and their lines with unit prices), migration `20261214230000_pin_session_no_purchasing.sql`.
A read RPC that refuses it says `a PIN session may not read this (needs …, which takes an
account)` when the role holds what is missing, not `role owner may not read this` (#648). A test
holds the list equal to the contract's. Since #659 (proposed), migration
`20261215110000_pin_session_no_count_or_alert_cost.sql`, a count's expected quantities and
`unit_cost` (`stock_count_expected`) ask for `costing.read`, not `inventory.write`, and an alert
of a kind other than `low_stock` asks for `costing.read` besides `alerts.read`: a PIN session reads
neither. `pending_change` (proposed prices) and `audit_log` are class F, and a PIN session is
always at its tablet's location alone, so it reads neither. Still behind `reports.read`, which a
PIN session keeps: the food cost in `daily_location_metrics`, which nothing writes or reads yet;
the route that first reads it gates that column on `costing.read` (#659 stays open for it). The
first route that reads `pending_change` or `audit_log` gates their price content on
`costing.read` too, so the rule does not rest on a PIN session's location list alone. The back-office writes the API leaves out of a PIN session's
list (`PIN_SESSION_HELD_WRITES`, #593) are not held back here: every database writer already
refuses a session without an account (`app.api_caller`).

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
| `sent_at`, a void, a reversal and a close are write-once | The earliest one stands: replaced by one that is not later, never cleared | With three or more devices the earliest fact can arrive last. |
| One clock for the order (`client_updated_at`) | A `*_changed_at` column per fact that can change, on orders and lines | A device that changes the note must not undo a change of table it never saw. |
| Checks replaced whole by the last writer | `pos_check.in_split`; the label, the order header and the check's order are fixed by trigger | Nothing is moved to make a split fit, and "never changed" is enforced where the contract says the tables enforce it. |
| `flags text[]`, any value | Only the contract's flags, on orders, shifts and cash movements | A typo in a flag would hide a document from `GET /v1/orders?flagged=true`. |
| `change_seq` and `sync_change.seq` written by the backend with `app.next_sync_seq` | Written by triggers, whatever the writer sends; a part of an order that changes moves the order; the counter never goes back | The lock only closed the commit-order hole for a writer that took its number in the writing transaction. Now no writer can do otherwise. |
| The backend records a change of the location or the settings | Triggers on `location` and `tenant` | They are written by code that knows nothing of the POS (the back office, approved changes, admin scripts). |
| A change of `name`, `timezone`, `business_day_cutoff` or `receipt` reaches the devices (the first list) | Also `address` and `closed_weekdays` | The contract's `Location` carries them, and a device keeps the location whole. |
| `pos_device.verifier_key`, 32 bytes, backend-only (the list of TM-265) | `verifier_key_salt` and `verifier_key_version`; the key is derived from a server secret and not stored | A reader of the database gets nothing to work with (3.6). |
| `staff.pin_hash` holds the pin key (the list of TM-265) | Renamed `pin_key_sealed`; holds the pin key encrypted by the backend, and the column refuses a bare 32 bytes | A pin key finds a 4-digit PIN in seconds. Nothing used the old name yet. |
| `device_pairing_code.code_hash` and the PIN lookup as plain hashes | Keyed hashes (HMAC with a key from the server secret) | Six digits under a plain hash are found by trying a million values. |
| "A used code now stays alive" with the unique index on unused codes (the list of TM-265) | Every stored code is unique; expired codes are deleted | The device that lost its answer must find exactly one row for its code. |
| `pos_pin_session.device_id` stored as sent (the list of TM-265) | A foreign key to `pos_device` | The contract rejects a session of another device than the one that pushes (`wrong_device`), so the device always exists. |
| `superseded_by` as a plain `uuid` (the list of TM-265) | Also a key to a line of the same order, checked at commit | The server computes it from the order's own lines; a dangling one would silently take a line out of the bill. |
| Pairing tries, PIN session tokens and push keys "left to the endpoints" | Three tables and three functions (TM-265) | So the schema is complete and the limits are counted where two requests cannot race. |
| A PIN session's shorter list of permissions enforced by the API | Also by the policies, through the `session` claim | A PIN session's token must not read `pos_device` by going around the API. |
| Six total columns on the order, "seven" on the check | Six stored plus `due` generated, on both | `Totals` has seven fields. |
| No enum for a check's status or an event's kind | `app.check_status`, `app.order_event_kind` | They are closed lists in the contract. |
| `staff_location` and the link tables keyed by their pair | `id` plus a unique pair | Every table has `id` and `(tenant_id, id)`. |
| PIN uniqueness "with a trigger" (open question 1) | `pin_lookup` + `staff_is_active` + a partial unique index | An index cannot be raced; a trigger can. |
| Children of an order without `location_id` | `location_id` on each | The location policy needs the column (as `sale_line`, `payment`). |
| Orders readable by tenant and location (class L) | Class L plus `reports.read`; devices plus `devices.manage` | A waiter's or a cashier's login must not read shifts and payments by going around the API. |
| `sync_change` only | Plus `sync_counter` and two functions | `public` may hold no sequence, and a sequence would lose changes (above). |
| Unit prices are `numeric(20,6)` pesos (section 1) | `pos_order_line.price` is `bigint` centavos | That is the contract's `OrderLine.price`, and `sale_line.unit_price`. Section 1 speaks of ingredient prices. |

### 3.6 Secrets at rest

The aim: someone who can **read** the whole database (a dump, a backup, a replica, a stolen
service key used for reads) gets nothing they can use to act as a device or as a person. The
rule that follows: the database keeps hashes, keyed hashes, sealed values and salts, and **one
server secret that is never in the database** turns them back into what the backend needs.

| Secret | Who must be able to use it | What the database keeps |
|---|---|---|
| A device's token (32 random bytes) | Only the device | `pos_device.token_hash`: its SHA-256. A new token replaces it when the device pairs again. |
| A PIN session's token (32 random bytes, minutes long) | Only the device | `pos_session_token.token_hash`: its SHA-256, with `expires_at`. |
| A pairing token (32 random bytes, 5 minutes, shown as a QR) | The manager's phone and the new device | `device_pairing_code.code_hash`: its SHA-256, like a device token. 32 random bytes cannot be found by trying values, so no key is needed. |
| A device's retry secret for one pairing code (32 random bytes, until an answer arrives) | Only the new device | `device_pairing_code.retry_hash`: its SHA-256, kept when the code is spent, so only that device can repeat the pairing (contract v0.7). |
| A device's **verifier key** (32 bytes) | The device, and the server each time it makes a verifier or checks a proof | Only `verifier_key_salt` and `verifier_key_version`. |
| A person's **pin key** (PBKDF2 of the PIN, 32 bytes) | The server, for the same two things | `staff.pin_key_sealed`: the key encrypted by the backend. `pin_salt`, `pin_iterations` and `pin_digits` are in the clear; every paired device has them anyway. |
| "Is this PIN already used here" | The server | `staff_location.pin_lookup`: a keyed hash of the PIN, keyed per location. |
| Who mistyped a pairing code | Nobody | `device_pairing_failure.address`: a keyed hash of the network address. |

**The verifier key: what the server must keep.** To make a `PinVerifier` for a device and a
person, and to check a proof that device sent in that person's name, the server needs the
device's verifier key and the person's pin key **as they are**: both go into an HMAC, so a hash
of either is useless (`03-api-contract.md` section 5.7). It needs them at every snapshot and
every push, for people and PINs that did not exist when the device was paired. So the least it
can keep is the ability to get the key back. Three ways were weighed:

| Option | What a read-only leak of the database gives | Cost |
|---|---|---|
| A plain `bytea` column, hidden by row-level security and column grants | Every verifier key. The grants stop a person's session, not a dump or the backend's own role. | None. |
| Supabase Vault (`vault.secrets`, read through `vault.decrypted_secrets`) | From a dump, a backup or a replica: ciphertext only. From SQL as a role that may read the decrypted view, which the backend's role would have to be: every key. | One Vault row per device; ties pairing to Supabase. Column encryption with pgsodium is not an option: Supabase advises against new use. |
| **Derived from a server secret outside the database (chosen)** | A salt and a version number: nothing to work with. | The backend holds one secret, and keeps its old versions while a device paired under them exists. |

Chosen: **derive it**.

```
verifier key = HMAC-SHA-256(server secret of version verifier_key_version,
                            "tamal/verifier-key/v1" + device id (16 bytes) + verifier_key_salt)
```

- It is the only option that stores nothing. OWASP: "The best way to protect sensitive
  information is to not store it in the first place" and "Where possible, encryption keys
  should be stored in a separate location from encrypted data" ([Cryptographic Storage Cheat
  Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)).
- Vault protects a dump, not a query: "anyone that has access to the view has access to
  decrypted secrets" ([Supabase Vault](https://supabase.com/docs/guides/database/vault)). The
  backend would need that access on every snapshot and push. Vault stays a sound second
  choice, since "the encryption key is never stored in the database alongside the encrypted
  data", and the plain column is the one to avoid.
- pgsodium's column encryption is out: "Supabase does not recommend the usage of pgsodium as
  it will be deprecated" ([pgsodium](https://supabase.com/docs/guides/database/extensions/pgsodium)).
- A pairing with a new code writes a new salt (`set verifier_key_salt = default`): a new key,
  as the contract asks. The same code from the same device keeps the salt: the same key again
  with a new token, so a lost answer loses nothing.

**The rest of the keyed values**, all from the same secret, each with its own label so that
none can stand in for another. These are the backend's to implement; the database checks sizes
and forms only.

| Value | How |
|---|---|
| `staff.pin_key_sealed` | One version byte, a 12-byte nonce, then AES-256-GCM of the pin key under HMAC-SHA-256(secret, "tamal/pin-key-seal/v1"), with the tenant id and the staff id as associated data, so a sealed key copied to another person does not open: 61 bytes. The column refuses 32 bytes, the size of a bare key. |
| `staff_location.pin_lookup` | HMAC-SHA-256(HMAC-SHA-256(secret v1, "tamal/pin-lookup/v1" + location id), the PIN's digits). Always secret version 1 (`ServerSecrets.pin_lookup`, TM-157): a newer version would give the same PIN another lookup and let two people share it, so v1 is never retired while a lookup made with it exists. |
| `device_pairing_failure.address` | HMAC-SHA-256(HMAC-SHA-256(secret, "tamal/pairing-address/v1"), the address), in hex. |

Sealing the pin key is OWASP's pepper, as encryption: "The pepper should be stored separately
from the password database" ([Password Storage Cheat
Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)).
The same page recommends 600,000 rounds for PBKDF2-HMAC-SHA256; the contract's default is
200,000 (the database takes 100,000 to 5,000,000). For a secret with ten thousand to a million
values no number of rounds is a defence. The device's key and the sealing are.

**The tokens.** Random, 32 bytes, meaningless, stored only as a hash, with the expiry in the
row and checked by the server on every call: "Session identifiers must have at least 64 bits
of entropy", "The session ID content (or value) must be meaningless" and "Session timeout
management and expiration must be enforced server-side" ([Session Management Cheat
Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html)).
A PIN session's token is a stored row and not a signed token because every call with it must
check anyway that the device is still paired and the person still active: the row is that
check, and a signed token would add a signing key and could still only be ended by the same
read. A device's token never expires (a founder's choice in the contract); un-pairing ends it.

**The pairing token** (contract v0.5) is 32 random bytes shown as a QR, so it cannot be
guessed; it is still single-use for all but its own device, expires in 5 minutes, and unknown
tokens are limited per address to bound junk and make probing visible: "Single use and expire
after an appropriate period" and "Implement appropriate protection to prevent users from
brute-forcing tokens ... such as rate limiting"
([Forgot Password Cheat
Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Forgot_Password_Cheat_Sheet.html)).

**The server secret.** 32 random bytes in the host's secret store, not in the repository, not
in the database and not in the Vault of the same database: "You should not store keys next to
the secrets they encrypt" ([Secrets Management Cheat
Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Secrets_Management_Cheat_Sheet.html)).
It has versions: `pos_device.verifier_key_version` says which one made a device's key, and a
sealed pin key starts with its version. To change it: new pairings and newly set PINs use the
new version, sealed pin keys are opened and sealed again in place, and the old version is kept
until no device names it. PIN lookups are made again as PINs are set again.

**What a leak still gives away.**

| Someone has | They get |
|---|---|
| The database, read-only, and not the secret | The business itself: sales, cash, staff first names and roles. Of the secrets: how many digits each PIN has, and hashes and proofs nothing can be made from. No PIN can be guessed against it, no device or session can be imitated, no pairing code read. |
| The secret and not the database | Nothing: every derivation needs a salt, an id or a sealed value from the database. |
| Both | Every verifier key by one sum and every pin key opened. From a pin key the PIN is found by trying them all: minutes for four digits on a laptop, hours for six, far less on a graphics card. To use any of it they still need a device's token, which is only a hash: they must pair a device or steal one. This is the case section 5.7 of the contract calls not defended. |
| Write access to the database | Everything: they can put their own token hash on a device. Row-level security and the service key are what stand in the way. |

Pages cited were read on 2026-12-01.

### 3.7 POS schema at v0.4

Every table of the POS on one page. "Session" is a person's own login or a PIN session's token,
filtered by tenant and location; "backend" is the service role. A device never reads the
database.

| Table | One line | Read by |
|---|---|---|
| **People and places** | | |
| `location` (existing) | A branch: name, time zone, when its business day ends, receipt header. | Session |
| `staff` (existing) | A person of the POS: first name, role, active or not, and their PIN as a sealed key. | Session, without the PIN columns |
| `staff_location` | Where a person works; makes a PIN unique among the active people of a place. | Session, without the PIN lookup |
| **What is sold and where** | | |
| `menu_category`, `menu_item` (existing) | The menu, shared by the tenant's locations; prices are in `menu_item_price`. | Session |
| `menu_item_location` | Per location: the station an item prints at, and whether it is sold out. | Session |
| `prep_station` | Where tickets are prepared: kitchen, bar. | Session |
| `modifier_group`, `modifier_option` | The choices of a dish: "salsa", "sin cebolla", with a price change. | Session |
| `modifier_option_effect` | What a choice adds to or takes from the recipe. | Session |
| `menu_item_modifier_group` | Which groups hang from which item. | Session |
| `dining_area`, `dining_table` | The floor. | Session |
| **Devices** | | |
| `pos_device` | A paired tablet: its place, its folio prefix, the hash of its token, the salt of its verifier key. | Session with `devices.manage`, never by PIN, without the token hash and the salt |
| `device_pairing_code` | A one-time pairing token (a QR) for one named device, as a SHA-256; remembers the device that used it. | Backend |
| `device_pairing_failure` | One row per wrong pairing code, to limit guessing. | Backend |
| **Sales** | | |
| `pos_order` | An order: folio, table, status, totals, flags, the clock of each fact that can change. | Session with `reports.read` |
| `pos_check` | A bill of an order (one, or several when it is split) with its totals. | Session with `reports.read` |
| `pos_order_line` | One thing sold: what it is (fixed), its void, its discount, the line that replaced it. | Session with `reports.read` |
| `pos_payment` | Money received for a check, and its reversal. Never edited, never deleted. | Session with `reports.read` |
| `pos_order_event` | The trail of an order: opened, sent, printed, closed, reopened. Append-only. | Session with `reports.read` |
| **Cash** | | |
| `pos_shift` | A drawer from opening to count, with the server's expected cash. | Session with `reports.read` |
| `pos_cash_movement` | Cash in or out of the drawer outside a sale. Append-only. | Session with `reports.read` |
| **Who did it** | | |
| `pos_pin_session` | "This person typed their PIN on this device at this instant", with its proof. Append-only. | Backend |
| `pos_session_token` | The minutes-long token a PIN session gets for the back office, as a hash. | Backend |
| **Sync** | | |
| `sync_counter` | Per location, the number of its last change. Only goes up. | Backend |
| `sync_change` | What changed that is not an order, a shift or a cash movement: menu, floor, staff, location, settings. | Backend |
| `pos_push_key` | A push's `Idempotency-Key` with the answer it got, kept 72 hours. | Backend |

What holds it together:

- **Ids come from the device** for everything a device creates; the tenant and the location
  come from its token, never from what it sends.
- **Nothing sold is refused or lost.** Lines, payments, events, cash movements and PIN
  sessions are never deleted; what looks wrong is stored and flagged (ten flags).
- **A fact is either fixed, set once (the earliest stands), or has its own clock.** Triggers
  hold the first two; the merge engine decides the third.
- **The database numbers every change** of a location in the order it becomes visible, so a
  device that pulls "everything after N" misses nothing.
- **A reader of the database cannot act**: tokens are hashes, keys are derived or sealed (3.6).
- Closed orders are copied into the existing sales facts (`sale_ticket`, `sale_line`,
  `payment`) by the backend, so costing and reports work unchanged (TM-291, section 3.3).

## 4. ERP tables (owner: Arturo)

### 4.1 Enum changes

New enums: `app.storage_area_kind (kitchen, bar, storeroom, other)`,
`app.stock_movement_kind (opening_balance, purchase, purchase_reversal, sale, sale_return,
production_in, production_out, waste, count_adjustment, manual_adjustment)`,
`app.count_status (open, closed)`, `app.purchase_status (draft, confirmed, reversed)`,
`app.expense_kind (fixed, variable)`, `app.recurring_period (weekly, biweekly, monthly)`,
`app.palette_color (naranja, lila, celeste, rosa, amarillo, azul, lima, arena, durazno, gris)`. A
purchase's capture method is the existing `purchase_doc.kind` (`cfdi`, `nota_photo`, `manual`);
the API calls `nota_photo` `photo`.

### 4.2 Changes to existing tables

| Table | Add | Why |
|---|---|---|
| `ingredient` | `is_active boolean default true`, `is_prepared boolean default false`, `default_supplier_id`, `buys_with_iva boolean default false` | Archive; sub-recipe output; order list; the last receipt's IVA box (#184). |
| `unit_conversion` | `is_default_purchase_unit boolean default false` | "caja = 12 pza" is already a row here with an `ingredient_id`; this marks the one to suggest. |
| `supplier` | `contact_name`, `phone`, `delivery_days smallint[]`, `notes`, `is_active` | Order list. Written by an account with `purchasing.write` (TM-2223, `20261230160000_supplier_writes.sql`), where two active ones do not share a name; an invoice may still bring a second company with the same one. |
| `ingredient_price` | `entered_by` (null for an import) | A price typed in the back office (a receipt's, or an ingredient's `unit_cost`; source `manual`, so its dishes stay `estimated`) wins over others that start the same day. Reversing a receipt deletes its row (`source_ref` = `purchase:<id>`), and undoing an import its rows (`import:<id>`, #186): the cost is again what it would be without it. An invoice (#202) writes one row per ingredient, source `cfdi`, from the invoice's date (never after today), with no `entered_by`: a newer cost and what a person typed for that day stay. A price a person approved (`pending_change_id`) ranks with the typed ones: the last written of the day wins (TM-1464). |
| `purchase_doc` | `location_id` (nullable: purchases imported before Tamal), `status app.purchase_status default 'confirmed'`, `document_date`, `received_at`, `tax bigint`, `created_by`, `confirmed_by`, `confirmed_at`, `reverses_purchase_id`, `note`; `folio`, `issuer_name`, `issuer_rfc` (who sold it: the supplier is created only on confirm, TM-202); `supplier_id` becomes nullable, required unless `draft` or `manual` (a receipt of `POST /v1/inventory/receipts` has no supplier) | Purchases are per location and start as drafts. One standing purchase per `cfdi_uuid`: a reversed one does not count. The XML is not kept. The table stays class T until the multi-branch epic. TM-2069: `replaced_by_purchase_id`, on a reversed purchase typed by hand, is the invoice saved over it (`same_goods`): while it stands, an order counts what that invoice brought. TM-2232: `rest_of_purchase_id`, on a purchase typed by hand, is the delivery it was a part of until an invoice took the other part (`app.split_delivery`); its lines moved with it, so a purchase's movements are found by `source_line_id`, not by `source_id`. |
| `purchase_line` | `qty_base numeric(18,6)`, `line_total bigint`, `match text` (`matched`, `suggested`, `unmatched`), `expense_category_id`, `unit_code` (the invoice's ClaveUnidad) (TM-202) | Stock in the base unit; review of captured lines. A confirmed line is an ingredient, an expense or neither. TM-2069: `purchase_order_line_id` (the line of the order it delivers), `invoiced_qty_base` (its share of what the invoice that replaced it brought) and `includes_iva` (typed by hand; null on an invoice and on what is older). TM-2232: the lines of an invoice linked to an order (`app.link_invoice_order`) have `purchase_order_line_id` too. |
| `ingredient_alias` | `expense_category_id` (exactly one of it and `ingredient_id`, which becomes nullable), `unit_code` (the SAT ClaveUnidad the pack is of), `purchase_doc_id` (the last purchase that taught it) | TM-202: what a supplier's text means, learned on confirm. In doubt it is forgotten and asked: a text with two answers in one invoice, a line left out, a cancelled purchase that no later one repeated, a deleted category. |
| `alert` | `rule` renamed `kind` (`low_stock`, `price_increase` (was `price_jump`), `inventory_variance`, `margin_breach`); status `resolved` replaces `dismissed`; `severity` (urgent exactly when MR-33's `urgent`, by trigger), `title_es`, `body_es`, `acknowledged_by`, `acknowledged_at`, `stock_count_id` | In-app alerts in the contract's vocabulary. The subject is one foreign key per kind (MR-33's `ingredient_id`, `menu_item_id`, and `stock_count_id`), not a generic `subject_id`. Since TM-212 (`20261225110000_alerts.sql`) a row with `data` is one problem of the Alertas screen, kept by `app.refresh_alerts()` when it is read, by one read at a time (`tenant.alerts_read_at`, written once, says that there was a first): one live row per problem (`alert_live_key`), `value` is how bad it is and `threshold` how bad it was when it was seen, and its subject is deleted with it (the only foreign keys that do not restrict). Rows without `data` are those of `app.evaluate_cost_alerts`, which nothing in production runs; the API never shows them. `first_seen_at` is `created_at`. |

### 4.3 New tables

| Table | Columns | Notes |
|---|---|---|
| `storage_area` | `location_id`, `name`, `kind`, `sort_order`, `is_active` | Class L. |
| `ingredient_location` | `ingredient_id`, `location_id`, `storage_area_id`, `min_qty`, `max_qty`, `tolerance_pct`, `shelf_order` | Unique `(tenant_id, ingredient_id, location_id)`. Class L. |
| `stock_movement` | `location_id`, `ingredient_id`, `kind`, `qty_delta numeric(18,6)`, `unit_cost numeric(20,6)`, `value bigint`, `occurred_at`, `business_date`, `source_type`, `source_id`, `source_line_id`, `created_by`, `note` | **Append-only.** Unique `(tenant_id, source_type, source_line_id, kind, ingredient_id)` so replaying a sale cannot discount twice. Index `(tenant_id, location_id, ingredient_id, occurred_at)`. Class L, read only with `costing.read` (TM-562): besides its money, a sale's or a dish's waste movements add up to the recipe. The kitchen reads stock on hand in `stock_level`. |
| `stock_level` | `location_id`, `ingredient_id`, `on_hand numeric(18,6)`, `last_counted_at` | Maintained by a trigger on `stock_movement` (a definer: the backend may write only `last_counted_at`). A pgTAP test asserts it always equals the sum. Class L. |
| `stock_count` | `location_id`, `storage_area_ids uuid[]`, `status`, `started_at`, `started_by`, `closed_at`, `closed_by`, `note` | Class L. |
| `stock_count_line` | `location_id`, `count_id`, `ingredient_id`, `storage_area_id`, `counted_qty` (null = not counted), `entries jsonb`, `counted_by`, `counted_at` | Unique `(tenant_id, count_id, ingredient_id)`. In its count's location (composite key). |
| `stock_count_expected` | `location_id`, `count_line_id`, `expected_qty` (frozen at start), `unit_cost` (frozen at close) | One per line. Read only with `inventory.write` until TM-659, with `costing.read` since (the unit cost is costing data, and the database leaves a PIN session `inventory.write`): RLS filters rows, not columns, and the kitchen holds `inventory.read` and `inventory.count`, so the count stays blind. |
| `waste_entry` | `location_id`, `ingredient_id` or `menu_item_id` (exactly one), `qty`, `unit`, `reason_code`, `note`, `photo_file_id`, `occurred_at`, `business_date`, `created_by`, `source` (`erp`, `pos`, `void`), `order_line_id` (foreign key; set exactly when `void`) | Class L. Its stock movements point back at it. What it cost is in `waste_entry_cost`. A `void` entry of a partial void takes only the units voided (the rest line, found as `tamal_pos_core.voided_qty` finds it, depletes itself; #1312). A remake's entry (`line_remade`, TM-1605) has the event's id and source `pos`. |
| `waste_entry_cost` | `location_id`, `waste_entry_id`, `value bigint` (not negative) | One per entry, when the cost is known; in its entry's location (composite key). Read only with `costing.read` (TM-562): RLS filters rows, not columns, and the kitchen holds `inventory.read`. |
| `production_batch` | `location_id`, `recipe_id`, `ingredient_id`, `produced_qty`, `expected_qty`, `produced_at`, `created_by`, `note` | Class L. No new ones since #184 (`409`); the old ones still list. What it cost is in `production_batch_cost`. |
| `production_batch_cost` | `location_id`, `production_batch_id`, `unit_cost` (pesos per base unit, not negative) | One per batch, when the cost is known; in its batch's location. Read only with `costing.read` (TM-562), as `waste_entry_cost`. |
| `ingredient_import` | `created_by`, `ingredient_ids uuid[]`, `recipes jsonb` (`[{id, before: {version id: its effective_to}}]`) | #186. What one import of the spreadsheet created, to undo it; its prices carry `source_ref` = `import:<id>`. Undoing deletes the row. Class T, read with `inventory.read`; written by `app.import_ingredients` and `app.undo_ingredient_import` only. |
| `purchase_order` | `location_id`, `supplier_id` (null = nobody said), `created_by`, `cancelled_at`, `cancelled_by` | TM-2069. What was asked of a supplier; it moves no stock, price or money. Class L, `purchasing.read`. |
| `purchase_order_line` | `location_id`, `purchase_order_id`, `ingredient_id`, `qty`, `unit` (as ordered), `qty_base` (as the pack was then) | TM-2069. One per ingredient of the order. Same access. |
| `expense_category` | `name`, `kind`, `is_active`, `color app.palette_color` (TM-2056) | Class T. Seeded per tenant. A row made without a color gets the one its tenant uses least, in the palette's order. |
| `expense` | `location_id`, `category_id`, `amount`, `business_date`, `payment_method`, `description`, `supplier_id`, `receipt_file_id`, `cash_movement_id` (unique), `purchase_line_id` (unique: the invoice line it was saved from, TM-202), `created_by` | Class L, and only for roles with `finance.read`. |
| `recurring_expense` | `location_id`, `category_id`, `name`, `amount`, `period`, `proration` (`open_days`, `calendar_days`), `starts_on`, `ends_on` | Same access as `expense`. |
| `payroll_entry` | `location_id`, `period_start`, `period_end`, `amount`, `area`, `note` | Same access as `expense`. |
| `sales_goal` | `location_id`, `weekday` (1 = Monday to 7), `amount` (centavos, above 0, without IVA) | TM-1357. One per location and weekday; no row = no goal; no history. Same access as `expense`. |
| `capture_usage` | `period char(7)` (`2026-12`), `kind`, `used int` | Unique `(tenant_id, period, kind)`. Backend-only. |

Functions to write with these tables (SQL, in centavos):

- `explode_sale_line(order_line)`: recipe in effect on the business date, plus modifier
  effects, to stock movements. A preparation has no stock (#184): what it holds is discounted, at any
  depth, by `app.explode_to_bought`, which the waste of a dish or a preparation uses too. Lines
  depleted before keep their movements and a void gives back exactly those. A remake the corte
  counts takes the same again as waste, on its own business day (`app.waste_remake`, TM-1605).
  What was counted wins (#1463): a sale, its void or waste from before a count but written after it
  gets the opposite `count_adjustment` in the first count after it (trigger `app.keep_counted_stock`),
  so the stock stays as counted and that count's shortage changes instead. So does the cancelling of a
  purchase or receipt that came in before the count (#202).
- A price that is deleted (trigger `app.recost_movements`, TM-1470) leaves what used it: movements, expected counts and
  waste entries take the cost left for their day. It is the only update the ledger allows (`app.block_movement_change`):
  `unit_cost` and `value`, never a quantity, a day or a source.
- `daily_fixed_cost(location, date)`: recurring expenses and payroll spread over the open days.
- `read_sales_goals(location, after, limit)` and `replace_sales_goals(location, goals)` over
  `sales_goal` (`location_id`, `weekday` 1 to 7, `amount` centavos above 0; one per location and
  weekday; `finance.read`, TM-1357).
- `income_statement(location, start, end, granularity)`. Gross profit is net sales less cost of
  goods, less waste (TM-1356) and less what the counts found missing (TM-1375). It also says since
  when there is data (`app.first_data_on`: the first sale, TM-2233).
- A count's variance (TM-208) is no function: `GET /v1/inventory/counts/{id}/variance` reads it as
  the caller, and row-level security keeps the ledger and `stock_count_expected` to `costing.read`,
  the tenant and the caller's locations. An ingredient's difference is the sum of the count's
  `count_adjustment` movements, those of `app.keep_counted_stock` included, so it equals the stock's
  and the income statement's shortage; what was expected is counted less that difference
  (`stock_count_expected.expected_qty` stays as it was at the count). The tolerance is
  `ingredient_location.tolerance_pct`, else the restaurant's `variance_tolerance_pct`, else 3.
  The
  kitchen never reads expected quantities (it counts blind), its count list gets
  `difference_value` null, and the variance route answers `403` without `costing.read`.

## 5. Which contract model lives where

| Contract (`tamal_contracts`) | Table |
|---|---|
| `Order`, `Check`, `OrderLine`, `Payment`, `OrderEvent` | `pos_order`, `pos_check`, `pos_order_line`, `pos_payment`, `pos_order_event` |
| `Shift`, `CashMovement` | `pos_shift`, `pos_cash_movement` |
| `MenuItem` (`price`, `tax_rate`, `station_id`, `is_available`) | `menu_item` + the `menu_item_price` row in effect + the `menu_item_location` row of the location asked for |
| `ModifierGroup`, `ModifierOption`, `IngredientEffect` | `modifier_group`, `modifier_option`, `modifier_option_effect` |
| `Area`, `Table`, `Station` | `dining_area`, `dining_table`, `prep_station` |
| `Staff`, `PosStaff`, `Device` | `staff` (`role` is `pos_role`) + `staff_location`, `pos_device`. A `PinVerifier` is made per device from `staff.pin_key_sealed` and the device's verifier key (3.6) |
| `PinSession`, `StaffSession` | `pos_pin_session`, `pos_session_token` |
| `Ingredient` (`purchase_units`, `levels`, `current_cost`) | `ingredient` + `unit_conversion` + `ingredient_location` + latest `ingredient_price` |
| `Recipe`, `RecipeLine` | `recipe`, `recipe_line` (a sub-recipe line is stored as `sub_recipe_id`; the contract shows the prepared ingredient) |
| `StockItem`, `StockMovement` | `stock_level`, `stock_movement` |
| `WasteEntry` (`value`), `ProductionBatch` (`unit_cost`) | `waste_entry` + `waste_entry_cost`, `production_batch` + `production_batch_cost` (a caller without `costing.read` gets the money as null, contract v0.27, #564; the ledger, recipes and a count's variance need `costing.read`) |
| `Count`, `Variance` | `stock_count`, `stock_count_line` |
| `Purchase`, `PurchaseLine` | `purchase_doc`, `purchase_line` |
| `PurchaseOrder`, `PurchaseOrderLine` | `purchase_order`, `purchase_order_line`; what came, what is pending and the status are read from the deliveries (`app.v_order_line`), never stored |
| `Expense`, `RecurringExpense`, `PayrollEntry` | `expense`, `recurring_expense`, `payroll_entry` |
| `SalesGoalWeek` | `sales_goal` (a branch's rows) |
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
