# 03 - Tamal API contract (v0.3)

Date: 2026-12-02. Status: **proposed, v0.3**. The POS half was drafted for Guillermo to build
against now; the ERP half is a first draft that Arturo owns and will reshape as he implements it.

v0.2 (TM-246) changed the POS documents only: every fact of an order that can change has its
own clock (`changed_at`), so the sync merge gives one result for any number of devices in any
order of arrival; two flags were added (`duplicate_folio`, `sync_conflict`) and cash movements
carry flags; a closed order must say when, and text is never blank. Section 5 is the whole
story.

v0.3 (TM-257) closed what the first client work found missing. Sync: a push no longer answers
a cursor, a snapshot carries what the open shifts are made of, and a pull carries a changed
location (section 5.5). Printing: the receipt header has a trade name and a tax regime, totals
have a `gross`, a line keeps the short name it was sold with, three order events say what
happened to a ticket, and a shift report names its place and its people (section 5.6). Every
whole number of a POS document stops at 9,999 (section 4), and the money rules suggest tips.

| What | Where |
|---|---|
| The models | `packages/api-contracts/src/tamal_contracts/` |
| The contract of record (OpenAPI 3.1) | `packages/api-contracts/openapi/tamal.v1.json` |
| A server that answers every endpoint | `apps/mock-api` |
| The TypeScript types and client, generated from the OpenAPI file | `packages/api-client` (`@tamal/api-client`) |
| The money rules as code, and their test cases | `tamal_contracts/money.py`, `packages/api-contracts/vectors/totals.json` |
| The same money rules for the client, compared with the server's on random orders | `packages/money` (`@tamal/money`) |
| The sync merge rules as code (no database, no HTTP) | `packages/pos-core` (`tamal_pos_core`) |
| Roles and permissions | `tamal_contracts/permissions.py` |

```bash
uv run uvicorn tamal_mock_api.app:app --port 8600     # then open http://127.0.0.1:8600/docs
uv run python -m tamal_mock_api.export_openapi         # rewrite the OpenAPI file
uv run python -m tamal_mock_api.export_openapi --check # fail if it is stale (CI runs this as a test)
pnpm generate:api                                      # then rewrite the TypeScript types (a test fails if they are stale)
```

## 1. Wire rules

1. JSON, `snake_case`. The base path is `/v1`.
2. **Money is an integer number of centavos.** `2800` is $28.00. Never a float, never a string.
   An amount is within ±(2^53 - 1), the integers a JSON number carries exactly in every client.
3. **Quantities, unit prices, percentages and rates are decimal strings**: `"1.5"`, `"0.168"`,
   `"34.1"` (percent points), `"0.16"` (a rate). A JSON number is refused, also a whole one
   (`2`), so no client ever rounds them through a float. Unit prices are pesos per unit,
   without IVA. Each kind has its digits: a quantity up to 12 before the point and 6 decimals,
   a percentage 3 and 4, a tax rate 1 and 4 and never negative (from `"0"` to `"9.9999"`).
   Zeros that change nothing (`"01.50"`) are not counted.
4. Instants are RFC 3339 with an offset. A `business_date` is a plain date in the location's
   time zone: a sale at 01:30 belongs to the day before when the cutoff is 05:00.
5. Ids are UUIDs. **Whatever a POS device creates gets its id on the device** (UUIDv7).
6. A request with an unknown field is refused (422). A client must ignore unknown fields in a
   response, so the server can add fields without breaking old apps.
7. People read Spanish, developers read English: every error carries `message` and `message_es`.
8. Text in a POS document is never blank: `null`, or at least one character that is not a
   space. The database refuses blank text, so the contract refuses it first.
9. The counts the money rules read (how many times a modifier is taken, the number `seq` of a
   check) are integers from 1 to 9,999: a JSON integer and nothing else, like money.

## 2. Cross-cutting behaviour

**Authentication.** Two bearer tokens:

- `userAuth`: a person's session (Supabase Auth). Used by everything except `/v1/pos/*`.
- `deviceAuth`: the token a device received when a manager paired it. Used by `/v1/pos/*`. It
  only works for the device's location. Each fact inside a pushed document says which staff
  member did it (`by`) and who authorized it (`authorized_by`), because an offline action
  cannot be authenticated when it happens.

**Permissions.** Each operation names the permission it needs in `x-permission`. The role to
permission table is `tamal_contracts.permissions`, and the OpenAPI file carries it as
`x-role-permissions`; `GET /v1/me` returns the caller's list and the app shows or hides modules
from it. Without the permission: `403`.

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
Every `create...` operation takes it, also a menu item and a modifier group since v0.3; pairing
codes do not (a code is single-use by itself).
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
3. **Line gross** = `qty x (unit_price + sum(modifier.price_delta x modifier.qty))`, rounded
   half up, once, and never below 0 (modifiers can take off more than the price). `qty` can be
   a decimal (items sold by weight). The unit price with its modifiers is itself an amount:
   within ±(2^53 - 1) centavos.
4. **Line discount** comes off the gross: a percent (rounded half up), an amount (capped at
   the gross), or a courtesy (all of it).
5. **Order discount** comes off the sum of what is left of the lines, and is then shared out to
   the lines in proportion with the largest-remainder method (ties go to the earlier line), so
   the lines still add up to the order. A discount for one check of a split is simply a line
   discount on its lines. "Earlier" is the order every merged document has: by `created_at`,
   then by `id` (section 5). A device must keep its lines in that order before it computes.
6. **Line net** = gross - discounts. A voided line has net 0 and keeps its gross for the trail.
7. **IVA of a line** = `net - round_half_up(net / (1 + tax_rate))`. Tax is computed per line
   and summed, never recomputed on a total. A tax rate is never negative, so the tax is
   between 0 and the net.
8. **Totals**: `total` = sum of nets; `tax` = sum of line taxes; `subtotal` = `total - tax`;
   `gross` = `total + discount`, what it would cost with no discount (the sum of the gross of
   the lines that are not voided). It holds for the order and for every check, also in an
   equal split.
9. **Split by item**: each check sums its own lines.
10. **Split in N equal parts**: `total`, `tax` and `discount` are each divided by N; the
    leftover centavos go to the first checks. $1,000.00 in 3 is $333.34, $333.33, $333.33.
11. **Tips are not sales.** `tip` is the sum of the tips of the live payments; never taxed.
12. **Paid and due**: `paid` = sum of live payment amounts (a payment's `amount` is what was
    applied to the check, without tip and without change); `due` = `total - paid`.
13. **Cash**: `tendered = amount + tip + change`.
14. **Expected cash of a shift** = opening float + cash payments (amount + tip) + cash in
    - cash out - withdrawals + corrections.
15. **A check is paid** when it has a live payment and nothing is due (`paid > 0` and
    `due <= 0`); otherwise it is open. The status is computed with the amounts, never typed.
16. **A suggested tip** = `round_half_up(total x percent / 100)`, for each percent of
    `PosSettings.tip_presets_pct`, on the `total` of the check or order being paid: with IVA,
    after discounts. `tip_suggestions` in `tamal_contracts.money`, `tipSuggestions` in
    `@tamal/money`. A suggestion is printed or shown; it becomes a tip only when a payment
    carries it.

`vectors/totals.json` has 17 cases with hand-computed results. Any implementation passes when,
for each case, recomputing the order's amounts and check statuses from its facts gives back the
document exactly.
A property test checks 1,000 random orders: the checks always add up to the order.
The client's implementation is `@tamal/money` (`packages/money`, TypeScript). It reads the same
file, and CI computes thousands of random orders with both and compares every amount.

**Limits.** Both implementations refuse exactly the same facts, and neither rounds one to fit:

| Fact | Allowed |
|---|---|
| Any amount, given or computed (a gross, a total, a tip, what is due) | Integer centavos within ±(2^53 - 1); most cannot be negative |
| `unit_price` plus its modifiers | Within ±(2^53 - 1) centavos |
| `qty` of a line | Above 0, up to `999999999999.999999` |
| `percent` of a discount | Above 0, up to `100`, 4 decimals |
| `tax_rate` | From `0` to `9.9999`, 4 decimals |
| `qty` of a modifier, `seq` of a check, `seat` of a line, `guests` of an order, `part` and `parts` of an equal split (`parts` from 2) | 1 to 9,999, an integer and nothing else |
| `reopen_count` of an order, `count` of a denomination in a shift's close | 0 to 9,999, an integer and nothing else |
| A tip percent (`tip_presets_pct`) | From `0` to `999.9999`, 4 decimals |

9,999 is the one limit of every whole number in a POS document that is not money: no
restaurant comes near it for any of them, and one limit is one rule to remember. `gross` is an
amount like the others: an order whose lines do not fit together before the discount is
`rejected`, whatever the discount leaves of them.

A fact outside its limit does not pass the models: the request answers `422`, and the device
gets a `MoneyError` before it ever sends it. Facts inside their limits can still add up to an
amount beyond 2^53 - 1; that order is `rejected` (section 5.2). CI checks both sides of every
limit with both implementations.

## 5. POS sync

A device makes three calls.

```
pair once ──► GET /v1/pos/snapshot ──► loop:  POST /v1/pos/sync/push   (when the outbox has something)
                                              GET  /v1/pos/sync/pull   (every few seconds, and after a push)
```

**Snapshot.** Everything for one location: settings, menu, modifier groups, areas, tables,
stations, staff with PIN verifiers, open orders, open shifts, what those shifts are made of
(section 5.5), and a `cursor`.

**Pull.** Everything that changed after a cursor: catalog rows as `upserts` and `deleted_ids`;
the `location` and the `settings`, whole, when they changed; orders, shifts and cash movements
as whole merged documents. It includes what the same device pushed, so the device converges on
exactly what the server has. `has_more` means call again now. `reset_required` means the
cursor cannot be trusted (too old, or not one this server gave out): push the outbox, then
take a snapshot.

**Push.** Up to 200 orders, 50 shifts and 200 cash movements, as whole documents. The answer
has one result per document (`applied`, `merged`, `unchanged`, `rejected`). It has no cursor
(section 5.5).

### 5.1 How documents merge

The rules are code in `packages/pos-core` (`tamal_pos_core.merge_push`): pure functions that
take the stored document and the pushed one, with no database. The mock calls it today and
the real API will, so the mock already shows the same conflicts and flags.

A document a device sends means "this is what I know", never "this is all there is". Something
missing from a push is unknown to that device, not deleted.

**The promise.** Any number of devices can work on one order offline. Whatever order their
pushes arrive in, however many times each is repeated, and whether a device pushes its own
copy or one it already merged with what it pulled, the server ends with the same order. This
holds because every part of an order has a rule that does not look at who arrived first:

| Kind of fact | Which | When two versions meet |
|---|---|---|
| **Added, and never changed** | Lines, payments and events of an order. What a line is: `menu_item_id`, `name`, `qty`, `unit_price`, `tax_rate`, `modifiers`, `note`, `seat`, `station_id`, who and when. A whole payment except `reversal`. A whole event. The order's `location_id`, `business_date`, `folio`, `opened_at`, `opened_by`, `device_id`. A check's `label`. | Union by id. Nothing is ever removed. |
| **Set once** | A line's `sent_at` and `void`. A payment's `reversal`. The order's `merged_into_order_id`. `closed_at` and `cancelled_at` within one `reopen_count`. A shift's `close`. | The earliest one stands (by its own instant: `sent_at`, `void.at`, `reversal.at`, `close.at`). A device that does not have it cannot clear it. |
| **Has its own clock** | In `Order.changed_at`: `table` (`table_id` and `table_label`), `guests`, `assigned_to`, `note`, `channel`, `discount`, `split` (`split_mode`, which checks are `in_split`, and their `seq`). In `OrderLine.changed_at`: `check` (`check_id`) and `discount`. | The value with the later clock wins, fact by fact. A fact with no clock is as it was created: older than any change. |
| **Only moves forward** | `status` with `reopen_count`. A check's `fiscal_status`. | The step that is further on wins (below). |
| **Computed by the server** | Every amount, a check's `status`, `equal_part`, `in_split`, the `seq` of a check outside the split, `flags`, the merged `updated_at` (the later one). | Worked out again after each merge. What a device sent is replaced. |

The details:

1. **One clock per fact.** Contract v0 had one clock for the whole order, so a device that
   wrote last put back every value it held, also the ones it never touched. Now the table,
   the guests, the waiter, the note, the channel, the order's discount and the split each
   carry the instant of their own last change, and so do the check and the discount of every
   line. A device that changes the note cannot undo a change of table it never saw. Removing a
   discount is a change: it moves the clock. `updated_at` decides nothing in a merge.
2. **Ties.** Two changes of one fact with the same clock: the value whose JSON sorts last
   wins. Two set-once facts at the same instant: the one whose JSON sorts first stands. Two
   different `merged_into_order_id` (it has no instant): the lower id. These choices mean
   nothing; they exist so that every server and every order of arrival picks the same one.
3. **Status.** Within a `reopen_count` it only moves forward: open, then closed or cancelled;
   closed beats cancelled, because one device was paid and the sale happened. A reopening
   adds a `reopened` event and raises `reopen_count`; the higher `reopen_count` wins and
   brings its own `closed_at` and `cancelled_at`. At the same step, the earliest `closed_at`
   (or `cancelled_at`) stands. A check's `fiscal_status` moves forward the same way: none,
   requested, in_global, stamped.
4. **The split and the checks.** The checks of an order are one fact, the split. The split
   that was written last gives `split_mode`, the checks that are `in_split` and their `seq`.
   Nothing is ever moved to make a split fit: a line keeps the check its own clock says, and
   a payment keeps the check it was taken for. So a check that the last split does not
   include **stays in the order while a line, a payment or an invoice (`fiscal_status` not
   `none`) points at it**, with `in_split: false` and the next free `seq`. When nothing
   points at it any more it leaves the document. In an equal split every check of the
   document shares the total, and `equal_part` is its position by `seq` over the number of
   checks. A check `in_split: false` raises `sync_conflict`: a person moves the line or
   settles the payment.
5. **Order inside a document.** Lines and payments are listed by `created_at`, then `id`;
   events by `at`, then `id`; checks by `seq`. This is the line order the money rules use for
   ties. An id that appears twice in one document counts once (the first).
6. **Shifts.** The opening is fixed at creation. Of two closes the earliest stands; `status`
   follows `close`. The cashier's count (`close`, with the expected cash the device computed)
   is stored as sent; the server's own expected cash is in the shift report.
7. **Cash movements** are append-only: the first version of an id is the one, with the flags
   it got when it arrived. A mistake is a new `correction` that points at it.
8. **Things that are not here yet.** A payment or a cash movement may point at a shift the
   server has not received. It is stored anyway.
9. **A push is processed** shifts first, then orders, then cash movements, and the results
   come in that order. The same id twice in one push merges in turn.

**What "never changed" means for a broken client.** The contract forbids sending a second,
different version of a line, a payment, an event, an order header or a check label. If a
client does it anyway, the server keeps the version it stored first (the tables are
append-only for these) and, when the money differs, raises `totals_mismatch`. This is the one
place where the order of arrival decides, and only a bug reaches it.

### 5.2 Results, rejections and flags

**Results.** `applied`: the id was new. `merged`: the stored document changed. `unchanged`:
it did not (a repeat, or an old copy). A result's `flags` are the flags of the stored document
after the merge, so a repeat gets the same answer. The `flags` a device sends are ignored.

**The server never refuses a sale that already happened.** `rejected` is only for a document
that is malformed or belongs to another location: its `location_id` is not the device's, its id
already belongs to another location's document, the push itself names another location (then
every document in it is rejected), a cash movement's shift is another location's, or its
amounts (or the number the merge would give one of its checks) are beyond what the contract
can carry. The same answer is given when the stored document is outside the limits of
section 4, which only a document stored before those limits can be. A document that does not
pass the models (a closed order without `closed_at`, blank text, two checks with one `seq`, a
fact outside its limit) never gets this far:
the whole push answers `422`, which is a bug in the client, not a sale refused.
Everything else is stored and flagged:

| Flag | Kind | Meaning |
|---|---|---|
| `totals_mismatch` | happened | The device's amounts differ from the server's. The server's are stored. |
| `unknown_menu_item` / `unknown_staff` | describes | The id is not in the catalog (archived, or never synced). |
| `permission_missing` | describes | A void, discount or reopening without the permission or an authorizer. |
| `business_date_adjusted` | happened | The device's business date did not match the location's cutoff. |
| `shift_closed` | happened | A payment arrived for a shift that was already closed. |
| `clock_skew` | happened | The device clock is far from the server's. |
| `duplicate_folio` | happened | Another order of the location has the same folio on that business date. |
| `sync_conflict` | describes | Devices disagreed: the merge kept everything, and a person has to make it fit. |

A flag that **happened** stays on the document (nothing in v0 clears it). A flag that
**describes** the document is worked out again on every push: it goes away when the document
is right again, and it never depends on who arrived first. Exactly when each one is raised:

- `totals_mismatch`: (a) the amounts on the pushed document are not what the money rules give
  for that same document. They are not compared with the merged document: a device that has
  not seen another device's line is not wrong. (b) For a line the server already has, the
  device sends facts that give another gross or another `tax_rate`; or for a payment, another
  `amount`, `tip` or `method`. The server keeps its own.
- `sync_conflict`, when the merged order has any of: a check that was paid more than it owes
  (two devices charged it, or a line was voided or discounted after it was paid); status
  closed with something still due; status cancelled with a live payment; a check with
  `in_split: false`. Each device may have been right about what it knew, and the money rules
  have nothing to report: this flag is for that.
- `unknown_menu_item`, `unknown_staff`, `permission_missing` look at the merged document.
  `permission_missing` covers what the permission table gives to `pos.void` (the void of a
  line that was sent, a payment reversal, a `cancelled` event), `pos.discount` (any discount)
  and `pos.reopen` (a `reopened` event). Either `by` or `authorized_by` must hold it.
- `business_date_adjusted`: decided once, on the first push, from `opened_at`, the location's
  time zone and its cutoff. The server's date is stored.
- `shift_closed`: a payment the server did not have, for a shift that was closed before this
  push arrived. A cash movement for such a shift raises it too. A shift closed by the same
  push does not count.
- `clock_skew`: the push's `sent_at` is more than 5 minutes from the server's clock, either
  way, or a document's `updated_at` (a cash movement's `created_at`) is more than 5 minutes
  ahead of it. Only documents the push changed are marked.
- `duplicate_folio`: the merge engine cannot raise it, because it only sees one order. The
  endpoint that stores the merged order looks for another order of the location with that
  `folio` and `business_date`, and adds the flag to both. The engine keeps it from then on.

Flags show up for managers (`GET /v1/orders?flagged=true`), never for the waiter.

### 5.3 What the client must do

For the outbox (#143) and the local database (#142). Each line is a rule the merge relies on.

1. **Ids come from the device** (UUIDv7) for every order, line, check, payment, event, shift
   and cash movement. An id is never reused.
2. **Never rewrite a fact.** Once created, a line, a payment and an event do not change, and
   neither do the order's folio and opening or a check's label. To change a quantity, a
   price, a note on a line or a seat: void the line and add another.
3. **Move the clock of what you change.** When the app changes the table, the guests, the
   waiter, the note, the channel, the order's discount or the split, it sets that fact's
   entry in `changed_at`; when it moves a line to another check or changes its discount, the
   line's. The new clock is the device's time, or one millisecond after the clock the fact
   already had if the device's time is behind it. Removing a discount moves its clock too.
   Also set `updated_at` on every change.
4. **Set-once facts are set once.** `sent_at`, a void, a reversal, a close: write them and
   never clear them. If a pull brings a different one (another device was earlier), keep the
   server's.
5. **Changing the split** is one action: set `split_mode`, decide `in_split` for every check
   in the document, give a new check the highest `seq` in the order plus one, set
   `changed_at.split`, and for every line you move set its `check_id` and its
   `changed_at.check`. Never drop a check that a line or a payment points at. When no other
   action changes the split, send `in_split` back as it came.
6. **Compute before you push**, with the money rules of section 4: first drop any check with
   `in_split: false` that no line and no payment points at any more (the server does), then
   lines in order (`created_at`, then `id`), `equal_part` as position by `seq` over the
   number of checks, every amount, every check's `status`. Otherwise the server answers
   `totals_mismatch`.
7. **A closed order has `closed_at`, a cancelled one `cancelled_at`.** A reopening raises
   `reopen_count` and adds a `reopened` event.
8. **No blank text.** Send `null`, not `""` or spaces, in a name, a label, a reference or a
   note. A blank is a `422` for the whole push.
9. **Push whole documents, and repeat freely.** A push is safe to send twice. A `422` or a
   `rejected` is a bug to report, not something to retry.
10. **After a push, pull from the cursor you hold**, and replace the local copy of each order
    with the server's. If the order changed locally in the meantime, push again first: the
    server merges. Move the cursor only with a pull or a snapshot, in the same local
    transaction as what came with it. A push answers no cursor (section 5.5).
11. **Push a shift before, or together with, the payments and cash movements that point at
    it**, and the payments of a shift no later than the push that closes it.
12. **Keep the device clock right.** Clocks decide who changed a fact last. The server flags
    a device that is more than 5 minutes off.
13. **Flags are for managers.** Show `sync_conflict`, `totals_mismatch` and the rest in the
    back office or to a manager, never to the waiter in the middle of a service.
14. **Copy the short name when you sell.** A new line takes `name` and `short_name` from the
    menu item as it is at that moment; like the rest of what a line is, they never change.
15. **Write what happens to a ticket.** A ticket that did not print, went to another printer
    or was printed again is an event of its order (section 5.6), pushed like any other.

### 5.4 After a push

**What follows a push.** The server writes the audit log from the difference, projects closed
orders into the sales fact tables, and emits the events that discount inventory: a sent line
consumes its recipe; a void of something not yet prepared gives it back; a void of something
prepared becomes waste. Each is idempotent per line. Because the earliest void stands, a later
push can replace a void the server already had with an earlier one: the inventory event for
that line follows the void that stands.

**Folios.** A device issues human numbers by itself: its `folio_prefix` plus a counter
(`B-0017`). A device that lost its counter can repeat one: both orders are stored and flagged
`duplicate_folio`. Fiscal folios are assigned by the server when invoicing exists.

**What the merge does not solve.**

- Clocks are the devices' own. A device whose clock is wrong can win or lose a change it
  should not; `clock_skew` tells a manager which documents it touched.
- A second version of something that never changes (a broken client) is settled by arrival,
  as said above.
- A check's label cannot be changed after the check is created.
- Cash movements are not merged at all: the first version of an id is the only one.

### 5.5 Cursors, and a device that starts in the middle of a shift

**One sequence per location.** Every change the server stores for a location gets the next
number of one sequence: a pushed order, shift or cash movement after it is merged; a catalog
row, the location or the settings when the back office changes them. Numbers are handed out
one at a time and a change is visible with its number or not at all, so no change can appear
later with a number lower than one already read. A **cursor** is a place in that sequence. It
is opaque: a device only ever sends back one the server gave it.

**Only a snapshot and a pull give a cursor.**

- A snapshot's cursor is where the location stood when the snapshot was read: the first pull
  from it misses nothing and repeats nothing of the snapshot.
- A pull answers what has a number after the cursor, oldest change first, at most `limit`
  things, and the cursor of the last thing it sent, never "now". A document that changed
  several times since the cursor arrives once, as it is now, where its last change stands.
- A device keeps the cursor of a page in the same local transaction as the changes of that
  page. If it dies in between, it asks again from the old cursor and gets the same changes:
  applying a document twice changes nothing.

**A push gives none, on purpose.** Until v0.2 the push answered "pull from here", with the
place after its own changes. A device that took it skipped whatever other devices had changed
since its last pull, for good, and never received its own documents merged. No cursor a push
could answer is safe: the place before its changes still skips the others'. So a push never
moves a device. After a push the device pulls from the cursor it already holds. That pull
brings what it pushed, merged, exactly once (this is how it learns the flags and what other
devices added to the same order), together with everything else, and its cursor moves past
all of it.

**A device that starts in the middle of a shift.** A shift does not hold its payments: they
are on the orders. So besides `open_orders` and `open_shifts` a snapshot carries:

| Field | What |
|---|---|
| `shift_orders` | Every order that is no longer open (closed or cancelled) and has a payment for one of `open_shifts`. |
| `cash_movements` | Every cash movement of `open_shifts`. |

With these the device holds every payment and every cash movement of each open shift, so the
expected cash it works out (rule 14) is the server's, and it can reprint the receipt of an
order paid before it arrived. `tamal_pos_core.expected_cash_of` is that sum on the server's
side. What a snapshot does not carry: an order closed with no payment at all (a courtesy), and
anything of a shift that is already closed; the back office has those. From the snapshot's
cursor on, pulls keep all of it up to date.

### 5.6 What a printed ticket needs

Everything a ticket prints is on the document, or in the snapshot: no template looks
something up or works something out.

| Ticket | Where it comes from |
|---|---|
| The first line of a bill or a receipt | `Location.receipt.trade_name`; the location's name when there is none |
| Legal name, RFC, tax regime, address, phone, footer | `Location.receipt` (`tax_regime` is printed as it is written: the SAT code and its name) |
| The amount before discounts | `Totals.gross`, of the order or of the check |
| The dish on a kitchen ticket | `OrderLine.short_name`, copied from `MenuItem.short_name` (up to 24 characters) when the line was sold; `name` when there is none |
| Suggested tips on a bill | Money rule 16, with `PosSettings.tip_presets_pct` |
| The place and the people on a shift report | `ShiftReport.location_name` and `ShiftReport.staff_names` (staff id to name, for who opened and closed the shift and who recorded and authorized each cash movement) |

**What happened to a ticket** is part of the order's trail. Three kinds of `OrderEvent` join
`sent`, `precheck_printed` and `receipt_printed`. They are added like any event (union by id),
on an order in any status, and need no permission:

| `kind` | When |
|---|---|
| `print_failed` | A ticket did not come out, or may have come out half. |
| `print_rerouted` | It was printed on another printer than its own. |
| `reprinted` | A copy was printed on request. |

Their `data` says which ticket:

| Key | Value |
|---|---|
| `ticket` | `kitchen`, `precheck` or `receipt`. Always there. |
| `station_id` | The station of a kitchen ticket. |
| `line_ids` | The lines on a kitchen ticket. |
| `check_id` | The check of a bill or a receipt, when it was for one check of a split. |
| `printer` | The name of the printer it was sent to: the one that failed, or the one it went to instead. |
| `from_printer` | For `print_rerouted`: the printer it should have gone to. |
| `reason` | For `print_failed`: why, in a word (`paper_out`, `offline`, `cover_open`, `timeout`). |

A printer's name is the device's own (printers are configured on each device), so it is text,
not an id. `data` is a free dictionary in the models; these keys are the convention.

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
2. Run `uv run python -m tamal_mock_api.export_openapi`, then `pnpm generate:api`, and commit
   the OpenAPI file and `packages/api-client/src/generated/`.
3. If money rules changed: add a case to `tests/build_vectors.py`, run it, commit the JSON.
4. Open a pull request. **Both devs approve** (CODEOWNERS).
5. Adding an optional field or a new endpoint is safe. Renaming, removing or changing the
   meaning of a field is a breaking change: add the new one, migrate the app, then remove the
   old one. After the pilot starts, a breaking change needs `/v2`.

## 8. Known gaps in v0

- The mock stores what POS devices push and a changed menu item, location or settings; other
  ERP creates and updates echo and are forgotten.
- The POS tables (TM-121) were written for contract v0. The columns v0.2 and v0.3 need (the
  clocks, `in_split`, flags on cash movements, set-once columns that an earlier fact may
  replace; `short_name` on a line, `gross` on orders and checks, the new event kinds, the
  9,999 limits, the receipt header's new keys) are a follow-up migration.
- A device cannot read a shift report from the server: `GET /v1/shifts/{id}` takes a person's
  token. It builds its own from the snapshot and the pulls (section 5.5).
- No copy of a device's printers on the server: a replaced tablet is set up by hand again.
- `ReceiptHeader` has no place of issue (the postal code a CFDI needs); it comes with
  customer invoicing.
- `Alert.data` is a free dictionary; type it per kind when the alert rules are implemented.
- `Recipe` shows a sub-recipe as its prepared ingredient; the database stores a `sub_recipe_id`.
- No endpoint yet to mark an item sold out from a POS device (it is a `PATCH` on the menu item
  with a user token today). Decide whether a device may do it.
- Real-time updates are a pull every few seconds. A push channel can replace the polling later
  without changing the documents.
