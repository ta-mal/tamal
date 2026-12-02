# 03 - Tamal API contract (v0)

Date: 2026-11-30. Status: **proposed, v0**. The POS half was drafted for Guillermo to build
against now; the ERP half is a first draft that Arturo owns and will reshape as he implements it.

| What | Where |
|---|---|
| The models | `packages/api-contracts/src/tamal_contracts/` |
| The contract of record (OpenAPI 3.1) | `packages/api-contracts/openapi/tamal.v1.json` |
| A server that answers every endpoint | `apps/mock-api` |
| The money rules as code, and their test cases | `tamal_contracts/money.py`, `packages/api-contracts/vectors/totals.json` |
| Roles and permissions | `tamal_contracts/permissions.py` |

```bash
uv run uvicorn tamal_mock_api.app:app --port 8600     # then open http://127.0.0.1:8600/docs
uv run python -m tamal_mock_api.export_openapi         # rewrite the OpenAPI file
uv run python -m tamal_mock_api.export_openapi --check # fail if it is stale (CI runs this as a test)
```

## 1. Wire rules

1. JSON, `snake_case`. The base path is `/v1`.
2. **Money is an integer number of centavos.** `2800` is $28.00. Never a float, never a string.
3. **Quantities, unit prices, percentages and rates are decimal strings**: `"1.5"`, `"0.168"`,
   `"34.1"` (percent points), `"0.16"` (a rate). A JSON number is refused, so no client ever
   rounds them through a float. Unit prices are pesos per unit, without IVA.
4. Instants are RFC 3339 with an offset. A `business_date` is a plain date in the location's
   time zone: a sale at 01:30 belongs to the day before when the cutoff is 05:00.
5. Ids are UUIDs. **Whatever a POS device creates gets its id on the device** (UUIDv7).
6. A request with an unknown field is refused (422); inside a pushed POS document it makes only
   that document `rejected` (section 5). A client must ignore unknown fields in a response, so
   the server can add fields without breaking old apps.
7. People read Spanish, developers read English: every error carries `message` and `message_es`.

## 2. Cross-cutting behaviour

**Authentication.** Two bearer tokens:

- `userAuth`: a person's session (Supabase Auth). Used by everything except `/v1/pos/*`.
- `deviceAuth`: the token a device received when a manager paired it. Used by `/v1/pos/*`. It
  only works for the device's location. Each fact inside a pushed document says which staff
  member did it (`by`) and who authorized it (`authorized_by`), because an offline action
  cannot be authenticated when it happens.

**Permissions.** Each operation names the permission it needs in `x-permission`. The role to
permission table is `tamal_contracts.permissions`; `GET /v1/me` returns the caller's list and
the app shows or hides modules from it. Without the permission: `403`.

**Tenancy.** The tenant comes from the token, never from the request. Asking for another
tenant's row answers `404`, not `403`.

**Errors.** One body for every non-2xx answer:

```json
{"error": {"code": "version_conflict", "message": "...", "message_es": "...",
           "details": [{"field": "price", "message": "..."}], "request_id": "..."}}
```

| Status | `code` | When |
|---|---|---|
| 401 | `unauthenticated` | No token, expired token, un-paired device |
| 403 | `forbidden` | Missing permission |
| 404 | `not_found` | Not there, or not yours |
| 409 | `version_conflict` | You sent a `version` that is no longer current |
| 409 | `conflict` | A rule was broken (confirming a purchase with unmatched lines) |
| 409 | `idempotency_conflict` | Same `Idempotency-Key`, different body |
| 402 | `plan_limit_reached` | The plan's photo captures for the month are used up |
| 422 | `validation_error` | The body does not match the contract |
| 426 | `upgrade_required` | The app version is below `min_app_version` |

**Lists.** `{"items": [...], "next_cursor": "..."}`. Send `next_cursor` back as `cursor`.
`limit` defaults to 50 or 100 and is at most 200.

**Updates.** `PATCH` changes only the fields you send. Every mutable resource has a `version`;
send it back to get a `409` instead of overwriting someone else's change.

**Deletes.** `DELETE` archives. History that points at the row is kept, and reports still show it.

**Retries.** Creates accept an `Idempotency-Key` header: the same key replays the first answer.
The POS push needs none, because it is idempotent by design (section 5).

**App version.** The app sends `X-Tamal-App-Version` on every request. Below the minimum, the
API answers `426` and the app must update, after pushing its outbox.

## 3. Endpoint map

Generated from the OpenAPI file on 2026-11-30. If this table and the file disagree, the file wins.

**Session**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/me` | Who am I and what may I see | `any login` |

**POS sync**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/pos/snapshot` | Everything a device needs to sell at one location | `device token` |
| GET | `/v1/pos/sync/pull` | What changed after a cursor | `device token` |
| POST | `/v1/pos/sync/push` | Send what the device created or changed | `device token` |

**Orders and shifts**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/orders` | List orders | `reports.read` |
| GET | `/v1/orders/{id}` | Read an order with its full trail | `reports.read` |
| GET | `/v1/shifts` | List cash shifts | `reports.read` |
| GET | `/v1/shifts/{id}` | Read a shift report | `reports.read` |

**Menu**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/menu/categories` | List menu categories | `catalog.read` |
| POST | `/v1/menu/categories` | Create a menu category | `catalog.write` |
| GET | `/v1/menu/categories/{id}` | Read a menu category | `catalog.read` |
| PATCH | `/v1/menu/categories/{id}` | Update a menu category | `catalog.write` |
| DELETE | `/v1/menu/categories/{id}` | Archive a menu category | `catalog.write` |
| GET | `/v1/menu/items` | List menu items | `catalog.read` |
| POST | `/v1/menu/items` | Create a menu item | `catalog.write` |
| GET | `/v1/menu/items/{id}` | Read a menu item | `catalog.read` |
| PATCH | `/v1/menu/items/{id}` | Update a menu item | `catalog.write` |
| DELETE | `/v1/menu/items/{id}` | Archive a menu item | `catalog.write` |
| GET | `/v1/menu/modifier-groups` | List modifier groups | `catalog.read` |
| POST | `/v1/menu/modifier-groups` | Create a modifier group | `catalog.write` |
| GET | `/v1/menu/modifier-groups/{id}` | Read a modifier group | `catalog.read` |
| PATCH | `/v1/menu/modifier-groups/{id}` | Update a modifier group | `catalog.write` |
| DELETE | `/v1/menu/modifier-groups/{id}` | Archive a modifier group | `catalog.write` |

**Floor and stations**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/floor/areas` | List areas | `catalog.read` |
| POST | `/v1/floor/areas` | Create a area | `catalog.write` |
| GET | `/v1/floor/areas/{id}` | Read a area | `catalog.read` |
| PATCH | `/v1/floor/areas/{id}` | Update a area | `catalog.write` |
| DELETE | `/v1/floor/areas/{id}` | Archive a area | `catalog.write` |
| GET | `/v1/floor/tables` | List tables | `catalog.read` |
| POST | `/v1/floor/tables` | Create a table | `catalog.write` |
| GET | `/v1/floor/tables/{id}` | Read a table | `catalog.read` |
| PATCH | `/v1/floor/tables/{id}` | Update a table | `catalog.write` |
| DELETE | `/v1/floor/tables/{id}` | Archive a table | `catalog.write` |
| GET | `/v1/stations` | List stations | `catalog.read` |
| POST | `/v1/stations` | Create a station | `catalog.write` |
| GET | `/v1/stations/{id}` | Read a station | `catalog.read` |
| PATCH | `/v1/stations/{id}` | Update a station | `catalog.write` |
| DELETE | `/v1/stations/{id}` | Archive a station | `catalog.write` |

**Staff and devices**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/devices` | List paired devices | `devices.manage` |
| POST | `/v1/devices/pair` | Trade a pairing code for a device token | `pairing code` |
| POST | `/v1/devices/pairing-codes` | Create a code to pair a new device | `devices.manage` |
| DELETE | `/v1/devices/{id}` | Un-pair a device | `devices.manage` |
| GET | `/v1/staff` | List staff | `staff.manage` |
| POST | `/v1/staff` | Create a staff member | `staff.manage` |
| GET | `/v1/staff/{id}` | Read a staff member | `staff.manage` |
| PATCH | `/v1/staff/{id}` | Update a staff member | `staff.manage` |
| DELETE | `/v1/staff/{id}` | Archive a staff member | `staff.manage` |
| PUT | `/v1/staff/{id}/pin` | Set a person's PIN | `staff.manage` |

**Settings**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/locations` | List locations | `catalog.read` |
| POST | `/v1/locations` | Create a location | `settings.manage` |
| GET | `/v1/locations/{id}` | Read a location | `catalog.read` |
| PATCH | `/v1/locations/{id}` | Update a location | `settings.manage` |
| GET | `/v1/settings` | Read the restaurant's settings | `catalog.read` |
| PATCH | `/v1/settings` | Change the restaurant's settings | `settings.manage` |

**Inventory**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/ingredients` | List ingredients | `inventory.read` |
| POST | `/v1/ingredients` | Create a ingredient | `inventory.write` |
| GET | `/v1/ingredients/{id}` | Read a ingredient | `inventory.read` |
| PATCH | `/v1/ingredients/{id}` | Update a ingredient | `inventory.write` |
| DELETE | `/v1/ingredients/{id}` | Archive a ingredient | `inventory.write` |
| POST | `/v1/inventory/adjustments` | Opening balance or a manual adjustment | `inventory.write` |
| GET | `/v1/inventory/counts` | List physical counts | `inventory.count` |
| POST | `/v1/inventory/counts` | Start a physical count | `inventory.count` |
| GET | `/v1/inventory/counts/{id}` | Read a count | `inventory.count` |
| POST | `/v1/inventory/counts/{id}/close` | Close a count | `inventory.write` |
| PUT | `/v1/inventory/counts/{id}/lines` | Save counted quantities | `inventory.count` |
| GET | `/v1/inventory/counts/{id}/variance` | Theoretical versus real | `inventory.read` |
| GET | `/v1/inventory/movements` | The stock ledger | `inventory.read` |
| GET | `/v1/inventory/production` | List production batches | `inventory.read` |
| POST | `/v1/inventory/production` | Record a production batch | `inventory.write` |
| GET | `/v1/inventory/stock` | What should be on the shelf | `inventory.read` |
| GET | `/v1/inventory/waste` | List waste | `inventory.read` |
| POST | `/v1/inventory/waste` | Record waste | `inventory.waste` |
| GET | `/v1/recipes` | List recipes | `inventory.read` |
| POST | `/v1/recipes` | Create a recipe or a new version of one | `inventory.write` |
| GET | `/v1/recipes/{id}` | Read a recipe | `inventory.read` |
| GET | `/v1/storage-areas` | List storage areas | `inventory.read` |
| POST | `/v1/storage-areas` | Create a storage area | `inventory.write` |
| GET | `/v1/storage-areas/{id}` | Read a storage area | `inventory.read` |
| PATCH | `/v1/storage-areas/{id}` | Update a storage area | `inventory.write` |
| DELETE | `/v1/storage-areas/{id}` | Archive a storage area | `inventory.write` |

**Purchasing**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/purchases` | List purchases | `purchasing.read` |
| POST | `/v1/purchases` | Create a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/import/cfdi` | Turn a supplier's CFDI XML into a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/import/photo` | Turn a photo of a supplier note into a draft purchase | `purchasing.write` |
| GET | `/v1/purchases/{id}` | Read a purchase | `purchasing.read` |
| PATCH | `/v1/purchases/{id}` | Edit a draft purchase | `purchasing.write` |
| POST | `/v1/purchases/{id}/confirm` | Confirm a purchase | `purchasing.write` |
| POST | `/v1/purchases/{id}/reverse` | Reverse a confirmed purchase | `purchasing.write` |
| GET | `/v1/purchasing/capture-usage` | Photo captures used this month | `purchasing.read` |
| GET | `/v1/purchasing/reorder-suggestions` | What to order, grouped by supplier | `purchasing.read` |
| GET | `/v1/suppliers` | List suppliers | `purchasing.read` |
| POST | `/v1/suppliers` | Create a supplier | `purchasing.write` |
| GET | `/v1/suppliers/{id}` | Read a supplier | `purchasing.read` |
| PATCH | `/v1/suppliers/{id}` | Update a supplier | `purchasing.write` |
| DELETE | `/v1/suppliers/{id}` | Archive a supplier | `purchasing.write` |

**Costing**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/costing/dishes` | Cost, food cost % and margin of every dish | `costing.read` |
| GET | `/v1/costing/dishes/{menu_item_id}` | Where a dish's cost comes from | `costing.read` |
| GET | `/v1/ingredients/{id}/price-history` | Price history of an ingredient | `costing.read` |

**Finance**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/finance/expense-categories` | List expense categories | `finance.read` |
| POST | `/v1/finance/expense-categories` | Create a expense category | `finance.write` |
| GET | `/v1/finance/expense-categories/{id}` | Read a expense category | `finance.read` |
| PATCH | `/v1/finance/expense-categories/{id}` | Update a expense category | `finance.write` |
| DELETE | `/v1/finance/expense-categories/{id}` | Archive a expense category | `finance.write` |
| GET | `/v1/finance/expenses` | List expenses | `finance.read` |
| POST | `/v1/finance/expenses` | Create a expense | `finance.write` |
| GET | `/v1/finance/expenses/{id}` | Read a expense | `finance.read` |
| PATCH | `/v1/finance/expenses/{id}` | Update a expense | `finance.write` |
| DELETE | `/v1/finance/expenses/{id}` | Archive a expense | `finance.write` |
| GET | `/v1/finance/income-statement` | Real profit for a period | `finance.read` |
| GET | `/v1/finance/payroll` | List payroll entries | `finance.read` |
| POST | `/v1/finance/payroll` | Create a payroll entry | `finance.write` |
| GET | `/v1/finance/payroll/{id}` | Read a payroll entry | `finance.read` |
| PATCH | `/v1/finance/payroll/{id}` | Update a payroll entry | `finance.write` |
| DELETE | `/v1/finance/payroll/{id}` | Archive a payroll entry | `finance.write` |
| GET | `/v1/finance/recurring-expenses` | List recurring expenses | `finance.read` |
| POST | `/v1/finance/recurring-expenses` | Create a recurring expense | `finance.write` |
| GET | `/v1/finance/recurring-expenses/{id}` | Read a recurring expense | `finance.read` |
| PATCH | `/v1/finance/recurring-expenses/{id}` | Update a recurring expense | `finance.write` |
| DELETE | `/v1/finance/recurring-expenses/{id}` | Archive a recurring expense | `finance.write` |

**Reports**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/reports/dashboard` | The owner's home screen in one call | `finance.read` |
| GET | `/v1/reports/sales` | Sales grouped one way | `reports.read` |

**Alerts**

| Method | Path | What it does | Needs |
|---|---|---|---|
| GET | `/v1/alerts` | List alerts | `alerts.read` |
| POST | `/v1/alerts/{id}/ack` | Mark an alert as seen | `alerts.read` |

**Files**

| Method | Path | What it does | Needs |
|---|---|---|---|
| POST | `/v1/files` | Upload a photo or a document | `any login` |
| GET | `/v1/files/{id}` | Get a short-lived link to a file | `any login` |

Not in v0, on purpose: customer invoicing (waits for the provider decision), registering
push-notification tokens, subscription billing, transfers between locations.

## 4. Money rules

The device computes every amount offline and the server computes it again. Both must get the
same centavos. The rules, implemented in `tamal_contracts.money`:

1. **Integer centavos.** No float appears in any implementation.
2. **Prices include IVA.**
3. **Line gross** = `qty x (price + sum(modifier.price_delta x modifier.qty))`, rounded
   half up, once. `qty` can be a decimal (items sold by weight).
4. **Line discount** comes off the gross: a percent (rounded half up), an amount (capped at
   the gross), or a courtesy (all of it).
5. **Order discount** comes off the sum of what is left of the lines, and is then shared out to
   the lines in proportion with the largest-remainder method (ties go to the earlier line), so
   the lines still add up to the order. A discount for one check of a split is simply a line
   discount on its lines.
6. **Line net** = gross - discounts. A voided line has net 0 and keeps its gross for the trail.
7. **IVA of a line** = `net - round_half_up(net / (1 + tax_rate))`. Tax is computed per line
   and summed, never recomputed on a total.
8. **Totals**: `total` = sum of nets; `tax` = sum of line taxes; `subtotal` = `total - tax`.
9. **Split by item**: each check sums its own lines.
10. **Split in N equal parts**: `total`, `tax` and `discount` are each divided by N, the
    number of checks; the leftover centavos go to the first checks in `seq` order. $1,000.00
    in 3 is $333.34, $333.33, $333.33. Every check carries `equal_part` with `parts` = N, and
    the `part` values in `seq` order are exactly 1..N (what the receipt prints: "1 de 3");
    any other numbering does not pass the models.
11. **Tips are not sales.** `tip` is the sum of the tips of the live payments; never taxed.
12. **Paid and due**: `paid` = sum of live payment amounts (a payment's `amount` is what was
    applied to the check, without tip and without change); `due` = `total - paid`.
13. **Cash**: `tendered = amount + tip + change`.
14. **Expected cash of a shift** = opening float + cash payments (amount + tip) + cash in
    - cash out - withdrawals + corrections.

`vectors/totals.json` has 17 cases with hand-computed results. Any implementation passes when,
for each case, recomputing the order's amounts from its facts gives back the document exactly.
A property test checks 1,000 random orders: the checks always add up to the order.

## 5. POS sync

A device makes three calls.

```
pair once ──► GET /v1/pos/snapshot ──► loop:  POST /v1/pos/sync/push   (when the outbox has something)
                                              GET  /v1/pos/sync/pull   (every few seconds, and after a push)
```

**Snapshot.** Everything for one location: settings, menu, modifier groups, areas, tables,
stations, staff with PIN verifiers, open orders, open shifts, and a `cursor`.

**Pull.** Everything that changed after a cursor: catalog rows as `upserts` and `deleted_ids`;
orders, shifts and cash movements as whole merged documents. It includes what the same device
pushed, so the device converges on exactly what the server has. `has_more` means call again
now. `reset_required` means the cursor is too old: push the outbox, then take a snapshot.

**Push.** Up to 200 orders, 50 shifts and 200 cash movements, as whole documents. The answer
has one result per document (`applied`, `merged`, `unchanged`, `rejected`) and a cursor.

Each document is checked on its own. One that does not pass the contract's models (a negative
amount, an unknown field, a line pointing at a check that is not in the order, two checks
with the same `seq`) comes back as
`rejected` with `code: "invalid"` and a `message` that lists the failing fields and rules.
It may name ids and field names the device sent (a line's id, an unknown field), never
free-text values such as names or notes; every other document of the push is merged as usual. Nothing to retry:
the device shows the document to a person. The whole push answers `422` only when the envelope
is wrong (`device_id`, `location_id`, `sent_at`, an unknown field, a list over its limit) or a
document has no readable `id` (a UUID), because no result could name it.

### Merge rules (the server's side; the mock only replaces by id)

A document a device sends means "this is what I know", never "this is all there is". Something
missing from a push is unknown to that device, not deleted.

| Part | Rule |
|---|---|
| Lines, payments, events of an order | Union by id. Never removed. |
| A line's facts (`menu_item_id`, `qty`, `price`, `modifiers`, ...) | Fixed at creation. A later push cannot change them. |
| `sent_at`, `void`, a payment's `reversal` | Set once. The first one the server sees wins. |
| A line's `check_id`, a line's `discount`, the order's `discount`, `split_mode`, the checks | Last writer wins, by the order's `updated_at`. |
| `table_id`, `guests`, `assigned_to`, `note` | Last writer wins, by `updated_at`. |
| `status` | Only moves forward within a `reopen_count`: open, then closed or cancelled. A reopening adds a `reopened` event and raises `reopen_count`; the higher `reopen_count` wins. |
| Cash movements | Append-only: the first version of an id wins. A mistake is a new `correction` that points at it. |
| Shifts | `close` is set once. |
| Amounts | Recomputed by the server with the money rules after merging. |

**The server never refuses a sale that already happened.** `rejected` is only for a document
that does not pass the models (`invalid`) or belongs to another location. Everything else is
stored and flagged:

| Flag | Meaning |
|---|---|
| `totals_mismatch` | The device's amounts differ from the server's. The server's are stored. |
| `unknown_menu_item` / `unknown_staff` | The id is not in the catalog (archived, or never synced). |
| `permission_missing` | A void, discount or reopening without the permission or an authorizer. |
| `business_date_adjusted` | The device's business date did not match the location's cutoff. |
| `shift_closed` | A payment arrived for a shift that was already closed. |
| `clock_skew` | The device clock is far from the server's. |

Flags show up for managers (`GET /v1/orders?flagged=true`), never for the waiter.

**What follows a push.** The server writes the audit log from the difference, projects closed
orders into the sales fact tables, and emits the events that discount inventory: a sent line
consumes its recipe; a void of something not yet prepared gives it back; a void of something
prepared becomes waste. Each is idempotent per line.

**Folios.** A device issues human numbers by itself: its `folio_prefix` plus a counter
(`B-0017`). Fiscal folios are assigned by the server when invoicing exists.

## 6. Alert data

`Alert.data` carries the figures behind the Spanish text, by kind:

| `kind` | Keys |
|---|---|
| `low_stock` | `on_hand`, `min_qty`, `suggested_qty` (decimal strings, base unit) |
| `price_increase` | `old_unit_price`, `new_unit_price`, `change_pct`, `affected_menu_item_ids` |
| `inventory_variance` | `count_id`, `difference_value`, `over_tolerance_value` (centavos) |
| `margin_breach` | `food_cost_pct`, `target_food_cost_pct`, `suggested_price` |

## 7. Changing the contract

1. Change the models in `tamal_contracts` and the route or the demo data in `apps/mock-api`.
2. Run `uv run python -m tamal_mock_api.export_openapi` and commit the file.
3. If money rules changed: add a case to `tests/build_vectors.py`, run it, commit the JSON.
4. Open a pull request. **Both devs approve** (CODEOWNERS).
5. Adding an optional field or a new endpoint is safe. Renaming, removing or changing the
   meaning of a field is a breaking change: add the new one, migrate the app, then remove the
   old one. After the pilot starts, a breaking change needs `/v2`.

## 8. Known gaps in v0

- The mock stores only what POS devices push; ERP creates and updates echo and are forgotten.
- `Alert.data` is a free dictionary; type it per kind when the alert rules are implemented.
- `Recipe` shows a sub-recipe as its prepared ingredient; the database stores a `sub_recipe_id`.
- No endpoint yet to mark an item sold out from a POS device (it is a `PATCH` on the menu item
  with a user token today). Decide whether a device may do it.
- Real-time updates are a pull every few seconds. A push channel can replace the polling later
  without changing the documents.
