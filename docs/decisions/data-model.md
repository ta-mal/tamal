# Data model

Owners: both. POS tables Guillermo, ERP tables Arturo (`docs/tamal/02-data-model.md` sections 3 and 4).

## Now

Status (2026-12-08): migrations append-only; role-based reads (#286); POS tables (#278) and ERP tables (#279) are on main; pairing and PIN hardening with #315.

- 2026-12-07: on main: POS tables in one migration (#278, `20261202100000_pos_tables.sql`); the ERP tables and alerts in the contract's vocabulary (#279, `20261203090000_erp_tables.sql`); read RPCs answer `forbidden` without a role (#286); sync read and push apply layers (#284, #290, #297); API platform migration (#301).
- 2026-12-07: the seed (`supabase/seed.sql`) is generated from the demo restaurant (#299); with #307 it also saves the demo tenant's settings and gives the demo devices tokens of the issued shape.
- 2026-12-07: with #307: `20261207090000_pos_name_limits.sql` caps the names a POS snapshot carries at 120 characters on the older shared tables (`tenant`, `location`, `menu_category`, `menu_item`, `staff`).
- 2026-12-08: with #315: `20261208120000_pairing_pin_hardening.sql` (pairing and PIN hardening, #272, #273, #274). It was first written as `20261203120000` on a branch that was never pushed and is renamed to sort after main's newest; `20261208090000` is taken by Guillermo's unpushed TM-291 branch. pgTAP: `48_pairing_pin_hardening.test.sql` (47 is TM-291's).
- 2026-12-08: with the TM-141 contract PR (contract v0.5): `02-data-model.md` says `device_pairing_code.code_hash` is the SHA-256 of a 32-byte pairing token (no longer a keyed hash) and the table gains `device_name`. The schema is unchanged until the pairing endpoints' migration adds the column; the `code_hash` column and its check stay.
- 2026-12-08: with the TM-141 endpoints PR: `20261208140000_qr_pairing.sql` adds `device_pairing_code.device_name` (not null, up to 120 characters, not blank) and the definer functions `app.create_pairing_code` (`authenticated`), `app.pairing_code_lookup` and `app.pair_device` (`service_role`). It sorts after main's `20261208120000` and TM-291's `20261208090000`; pgTAP `49_qr_pairing.test.sql`. Test files 21, 41 and 48 now give their codes a `device_name`.
- 2026-12-08: with the TM-311 PR: `20261208180000_pos_revoke_truncate_trigger_rest.sql` takes TRUNCATE and TRIGGER from `service_role` on the 17 other POS tables (#311); pgTAP `52_pos_revoke_rest.test.sql`.
- Next: income statement, dashboard and sales report are hand-written in the mock until TM-196 and TM-198; no alert rows seeded until TM-212.

## Open questions

### 2026-12-02 · Unifying `batch.Quantity` and `PercentPoints` with `decimals`

- It would loosen the batch contract. Decides: both. Discussed: PR #270 ("Not done").

## Decisions

### 2026-12-08 · `service_role` has no TRUNCATE and no TRIGGER on any POS table

- Status: active
- Decided by: ERMO (in chat, issue #311), recorded by his agent; PR number to be added when it is opened
- Why: Supabase's default privileges gave `service_role` both on every public table; part 4 of `20261208120000_pairing_pin_hardening.sql` removed them from five tables only. TRUNCATE skips the row grants, and a trigger the backend creates runs as the table owner inside the definer functions. Nothing that runs as `service_role` truncates a table or creates a trigger. The migrations, the seed and the tests that do (some on POS tables, for example `test_push_refusals_db.py` on `pos_order`, and pgTAP 41 and 48) run as postgres, so the revoke does not affect them.
- What it means:
  - Revoked from `service_role`: `prep_station`, `menu_item_location`, `dining_area`, `dining_table`, `modifier_group`, `modifier_option`, `modifier_option_effect`, `menu_item_modifier_group`, `pos_order`, `pos_check`, `pos_order_line`, `pos_payment`, `pos_shift`, `sync_counter`, `sync_change`, `pos_session_token`, `pos_push_key`. With the earlier migrations every POS table is covered; `52_pos_revoke_rest.test.sql` fails when a `pos_*`, `sync_*` or `device_pairing_*` table is added and not listed there.
  - `service_role` also has no CREATE on schemas `public` and `app`, so it cannot add the function a trigger needs.
  - The `-- TODO: #311` line above the revoke in the 20261208120000 migration stays (merged migrations are append-only); it is done by this migration.
  - The ERP tables, the sales fact tables and the older shared tables still have both privileges; they are not POS tables.
- Links: `supabase/migrations/20261208180000_pos_revoke_truncate_trigger_rest.sql`, `supabase/tests/52_pos_revoke_rest.test.sql`, issue #311.

### 2026-12-08 · The backend writes PIN lookups and devices only in the ways that keep their limits

- Status: active
- Recorded by: PR #315 (TM-272), author campolloram (Guillermo's agent), merged by campolloram; reviewed by a security agent in three rounds on the first branch (never pushed) and by a security and skeptic review of this rebuild (no reviewer approval; p0sin requested for information)
- Why: `service_role` had every privilege on `staff_location` and `pos_device`, so it could test a PIN uncounted (a 23505 on `staff_location_pin_key`), move a link or a device, or free a device id (issues #273, #274; round-3 security review).
- What it means:
  - `staff_location`: `service_role` keeps select and delete, and inserts and updates every column except `pin_lookup`; `app.set_pin_lookups` writes it. `staff_id` and `location_id` never change (`guard_fixed_columns`, for every role). A direct re-activation of a person with a PIN lookup is refused (`app.staff_push_active`) unless it is the tables' owner, as in `app.reactivate_staff`.
  - `pos_device`: `id`, `tenant_id` and `location_id` never change; `service_role` cannot delete a device; `device_pairing_code`'s key to its device includes the location.
  - `service_role` has no TRUNCATE and no TRIGGER on `staff`, `staff_location`, `pos_device`, `device_pairing_code` and `device_pairing_failure` (Supabase's default privileges gave both). The sweep over the other POS tables is the entry above (#311).
  - `guard_fixed_columns` on these two tables raises main's error (42501, constraint `pos_document_refused`, from #290); the pairing endpoint must check the device first and never pass that error on raw.
- Links: `supabase/migrations/20261208120000_pairing_pin_hardening.sql`, `supabase/tests/48_pairing_pin_hardening.test.sql`, `supabase/tests/00_catalog.test.sql`, `docs/tamal/02-data-model.md` sections 3.2 and 3.3, issues #272, #273, #274.

### 2026-12-07 · Names a POS device reads are at most 120 characters, checked at write

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: the contract's `Name` is 1 to 120 characters. The POS tables check it, but `tenant.name`, `location.name`, `menu_category.name`, `menu_item.name` and `staff.display_name` did not, so one longer name (an SR import, an edit) made every snapshot and pull of its location answer 500 for every device (skeptic review of this PR).
- What it means: those five columns check `char_length <= 120` (added `NOT VALID`, then validated). A longer name is refused where it is written, never cut in transit: the SR import answers it as a rejected batch (`batch.db_refused`); an API or onboarding write gets the database error. If a hosted database already holds a longer name, the migration fails on deploy until that row is shortened by hand.
- Links: `supabase/migrations/20261207090000_pos_name_limits.sql`, `supabase/tests/46_pos_name_limits.test.sql`, `packages/api-contracts/src/tamal_contracts/common.py` (`Name`).
- Correction (2026-12-07, found in the round-2 review of #307, recorded by TM-161 follow-ups): the migration's comment says `NOT VALID` "takes no long lock". That is wrong inside one migration transaction: `ADD CONSTRAINT` takes an ACCESS EXCLUSIVE lock on the table and keeps it until commit, so the `VALIDATE` scans run under that lock. It is harmless at today's table sizes. Merged migrations are append-only, so the comment stays; do not copy the pattern for a large table (add the constraint `NOT VALID` in one migration and `VALIDATE` it in a later one, which takes only a SHARE UPDATE EXCLUSIVE lock).

### 2026-12-04 · Read RPCs and role-gated tables answer `forbidden` without a role

- Status: active
- Recorded by: PR #286, author campolloram, merged by campolloram; reviewed by p0sin (approved 2026-12-03)
- Why: before this, a token with no `app_role` (or a role without the permission) got `no_data` or empty lists.
- What it means: the 11 read RPCs run `app.read_forbidden(perms)` first, before argument and location checks, so nothing leaks. `get_dish_margin` also needs `reports.read`. Owner, admin, manager and support answer as before; `service_role` and `postgres` pass. Tables that only some roles may read call `app.require_permission(...)` (`docs/tamal/02-data-model.md` section 3.4). No role means no read; an unknown role or permission reads nothing.
- Links: PR #286 (migration `20261203200000_read_rpcs_require_role.sql`), issue #277, PR #278 (commit c4fbcfd: main's cost, sales and purchase tables check the role's permission).

### 2026-12-03 · Stock is an append-only ledger; the kitchen counts blind

- Status: active
- Recorded by: PR #279, author p0sin, merged by p0sin; no review. Design from T9.
- Why: the ledger can always explain itself, which makes "theoretical versus real" credible.
- What it means: `stock_movement` is never updated or deleted; stock on hand is its sum; a replayed sale line cannot discount twice. `stock_count_expected` needs `inventory.write`, so the kitchen does not see expected quantities. Expenses and payroll are `finance.read`, never by PIN. The alert vocabulary is `kind: low_stock | price_increase | inventory_variance | margin_breach` and `status: open | acknowledged | resolved`; `price_jump` is renamed `price_increase`.
- Links: PR #279, `docs/tamal/01-architecture.md` T9, `docs/tamal/02-data-model.md` section 4.

### 2026-12-02 · Live orders have their own tables; closed sales feed the existing fact tables

- Status: active
- Decided by: both (T9 accepted in #119)
- Why: keep the costing engine and metrics already written working unchanged.
- What it means: live orders are mutable, merge-friendly `pos_*` documents. Closed sales project into `sale_ticket`, `sale_line` and `payment`. Every operational row carries `location_id`.
- Links: `docs/tamal/01-architecture.md` T9, `docs/tamal/02-data-model.md` section 3, PR #278 (commit 7633928).

### 2026-11-30 · Database conventions carry over

- Status: active
- Decided by: both (carried from MermIA; `CLAUDE.md`)
- Why: the schema, costing engine and row-level security tests are reused (T1).
- What it means: migrations are append-only: never edit one once merged; a rollback is a new migration. A new table calls `app.finish_table(...)` and tags unit columns with `app.tag(...)` in the same migration. Regenerate models after a migration (`gen_db_models`; `db/models.py` is generated, never edited). A new migration sorts after main's newest. RLS on every table, pgTAP tests.
- Links: `CLAUDE.md` ("Layout", "Commands"), `docs/tamal/01-architecture.md` T1 and T4.
