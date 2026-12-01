# 02 - Tamal data model

Date: 2026-11-30. Status: **proposed**. This is the spec for the two migration tickets
("Migration: the POS tables", "Migration: the ERP tables"). It says what to add to the schema
that already exists; it is not SQL. Section and column conventions come from
`docs/kickoff/09-architecture.md` section 2 and from the existing migrations.

## 1. Conventions (unchanged)

- Every table: `id uuid` (UUIDv7, `app.uuid_v7()`), `tenant_id`, `created_at`, `updated_at`,
  `version int`. Append-only tables have no `updated_at` and no `version`.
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

### 3.1 Enum changes

| Enum | Add |
|---|---|
| `app.member_role` | `cashier`, `waiter`, `kitchen` |
| `app.sale_channel` | `counter` |
| `app.menu_item_kind` | `other` |

New enums: `app.station_kind (kitchen, bar, other)`, `app.order_status (open, closed,
cancelled)`, `app.split_mode (none, by_item, equal)`, `app.shift_status (open, closed)`,
`app.cash_movement_kind (cash_in, cash_out, withdrawal, correction)`,
`app.device_platform (ios, android, macos, windows, web)`.

### 3.2 Changes to existing tables

| Table | Add | Why |
|---|---|---|
| `location` | `business_day_cutoff time not null default '05:00'`, `receipt jsonb not null default '{}'` | Business date of a late-night sale; receipt header. `closed_weekdays` already exists. |
| `tenant` | Settings stay in `settings jsonb`; the keys are `TenantSettings` in the contract | One typed shape instead of free keys. |
| `menu_item` | `short_name text`, `station_id`, `sort_order int default 0`, `is_available boolean default true`, `sku text` | Kitchen tickets, routing, "86". |
| `staff` | `role app.member_role` (replaces the free-text `role`), `is_active boolean default true`, `user_id` (nullable, to `app_user`), `pin_salt bytea`, `pin_hash bytea`, `pin_iterations int` | POS people. PIN columns are never selectable by `authenticated`. |

`staff.location_id` stays for imported staff. POS staff use a new link table:

| `staff_location` | |
|---|---|
| `staff_id`, `location_id` | Primary key together. A PIN must be unique among the active staff of a location: enforce with a trigger on `staff_location` and `staff` (compare hashes computed with a per-location salt, or keep a per-location `pin_lookup` hash column in this table). |

### 3.3 New tables

**Setup** (row-level security class L, by `location_id`)

| Table | Columns (besides the shared ones) |
|---|---|
| `prep_station` | `location_id`, `name`, `kind app.station_kind`, `is_active` |
| `dining_area` | `location_id`, `name`, `sort_order`, `is_active` |
| `dining_table` | `location_id`, `area_id`, `label`, `seats`, `sort_order`, `is_active`. Unique `(tenant_id, area_id, label)` among active rows. |
| `modifier_group` | `name`, `min_select`, `max_select`, `is_active`. Check `max_select >= 1 and min_select <= max_select`. Tenant-level (class T). |
| `modifier_option` | `group_id`, `name`, `price_delta bigint`, `sort_order`, `is_active` |
| `modifier_option_effect` | `option_id`, `ingredient_id`, `qty_delta numeric(18,6)` (base unit, signed) |
| `menu_item_modifier_group` | `menu_item_id`, `group_id`, `sort_order`. Unique `(tenant_id, menu_item_id, group_id)`. |
| `pos_device` | `location_id`, `name`, `platform`, `app_version`, `folio_prefix` (unique per location), `token_hash`, `paired_by`, `paired_at`, `last_seen_at`, `revoked_at`. `token_hash` is not selectable by clients. |
| `device_pairing_code` | `location_id`, `code_hash`, `expires_at`, `used_at`, `created_by`. Backend-only (class X). |

The existing `modifier_link` (an item used as a modifier of another item) stays for imported
data. The POS uses modifier groups.

**Orders** (class L). These are the live, mergeable documents of `tamal_contracts.pos`.

| Table | Columns |
|---|---|
| `pos_order` | `location_id`, `business_date`, `folio`, `channel`, `table_id`, `table_label`, `guests`, `status`, `split_mode`, `reopen_count`, `opened_at`, `opened_by`, `assigned_to`, `device_id`, `closed_at`, `cancelled_at`, `merged_into_order_id`, `note`, `discount jsonb`, `subtotal`, `discount_total`, `tax`, `total`, `tip`, `paid`, `flags text[]`, `client_updated_at`, `change_seq bigint`. Unique `(tenant_id, location_id, folio, business_date)`. |
| `pos_check` | `order_id`, `seq`, `label`, `equal_part int`, `equal_parts int`, `status`, `fiscal_status`, the same seven total columns. Unique `(tenant_id, order_id, seq)`. |
| `pos_order_line` | `order_id`, `check_id`, `menu_item_id` (nullable: an unknown item is stored and flagged), `name`, `qty`, `unit_price`, `tax_rate`, `modifiers jsonb`, `note`, `seat`, `station_id`, `created_at_device`, `created_by`, `device_id`, `sent_at`, `void_at`, `void_by`, `void_authorized_by`, `void_reason_code`, `void_note`, `void_was_prepared`, `discount jsonb`, `gross`, `discount_total`, `net`, `tax`. |
| `pos_payment` | `order_id`, `check_id`, `shift_id`, `method app.payment_method`, `amount`, `tip`, `tendered`, `change`, `reference`, `created_at_device`, `created_by`, `device_id`, `reversal_at`, `reversal_by`, `reversal_authorized_by`, `reversal_reason_code`, `reversal_note`. |
| `pos_order_event` | `order_id`, `kind`, `at`, `by`, `authorized_by`, `device_id`, `reason_code`, `note`, `data jsonb`. **Append-only** (same triggers as `audit_log`). |
| `pos_shift` | `location_id`, `device_id`, `business_date`, `opened_at`, `opened_by`, `opening_float`, `status`, `closed_at`, `closed_by`, `counted jsonb`, `counted_cash`, `device_expected_cash`, `expected_cash` (server), `difference`, `close_note`, `flags text[]`, `client_updated_at`, `change_seq`. |
| `pos_cash_movement` | `shift_id`, `location_id`, `kind`, `amount`, `reason_code`, `note`, `expense_category_id`, `corrects_id`, `created_at_device`, `created_by`, `authorized_by`, `device_id`, `change_seq`. **Append-only.** |
| `sync_change` | `location_id`, `seq bigint` (one increasing sequence per location), `entity_type`, `entity_id`, `deleted boolean`, `at`. The pull reads this. Backend-only. |

Rules the migration must enforce:

- A line, a payment or a movement, once inserted, changes only in the columns the merge rules
  allow (`sent_at` set once, `void_*` set once, `reversal_*` set once, `check_id`, `discount`).
  A trigger rejects any other update.
- `pos_order.status`: `closed` needs `closed_at`; `cancelled` needs `cancelled_at`.
- A row of another tenant or location is invisible (pgTAP isolation tests, as for every table).

**From live orders to facts.** When an order closes, the server writes it to `sale_ticket`,
`sale_line` and `payment` under the tenant's `mermia_pos` source, one live batch per location
and business date, with `external_id` = the order id. A reopened order supersedes its facts.
That is the only bridge the existing metrics and costing functions need.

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
| `MenuItem` (`price`, `tax_rate`) | `menu_item` + the `menu_item_price` row in effect |
| `ModifierGroup`, `ModifierOption`, `IngredientEffect` | `modifier_group`, `modifier_option`, `modifier_option_effect` |
| `Area`, `Table`, `Station` | `dining_area`, `dining_table`, `prep_station` |
| `Staff`, `PosStaff`, `Device` | `staff` + `staff_location`, `pos_device` |
| `Ingredient` (`purchase_units`, `levels`, `current_cost`) | `ingredient` + `unit_conversion` + `ingredient_location` + latest `ingredient_price` |
| `Recipe`, `RecipeLine` | `recipe`, `recipe_line` (a sub-recipe line is stored as `sub_recipe_id`; the contract shows the prepared ingredient) |
| `StockItem`, `StockMovement` | `stock_level`, `stock_movement` |
| `Count`, `Variance` | `stock_count`, `stock_count_line` |
| `Purchase`, `PurchaseLine` | `purchase_doc`, `purchase_line` |
| `Expense`, `RecurringExpense`, `PayrollEntry` | `expense`, `recurring_expense`, `payroll_entry` |
| `DishCost` | `dish_cost_snapshot` + the costing functions |
| `Alert` | `alert` |

## 6. Open questions

1. **PIN uniqueness.** Checking "no two people in a location share a PIN" needs a comparable
   value. Proposed: a second hash with a per-location salt, used only for that check.
2. **Recipes per location.** Today a recipe is tenant-wide. A chain whose branches cook
   differently needs per-location recipes (it was already an open ticket). Decide before v1.1.
3. **Cost of goods basis.** The MVP uses the cost of each ingredient on the day of the sale.
   Moving-average cost is more accurate with volatile prices and can come later without a
   schema change, because every movement stores its `unit_cost`.
4. **Fiscal tables.** Customer invoices (CFDI) are not modelled until the provider is chosen.
