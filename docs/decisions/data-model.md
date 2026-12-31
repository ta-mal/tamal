# Data model

Owners: both. POS tables Guillermo, ERP tables Arturo (`docs/tamal/02-data-model.md` sections 3 and 4).

## Now

Status (2026-12-22): `card_terminal` (TM-1400, contract v0.73.0, migration `20261222160000_card_terminals.sql`; class L, `finance.read`, written with `settings.manage`, never deleted) waits on ERMO's approval; `sales_goal` (TM-1357, contract v0.70.0) waits on ERMO's approval; migrations append-only; role-based reads (#286); POS tables (#278) and ERP tables (#279) are on main; pairing and PIN hardening with #315; POS orders into the sales facts with TM-291 (#291), counting from each location's cut-over date (decided 2026-12-07). Contract v0.6 defines the routes that set the date and clear a hold; no real route serves them yet (#312).

- 2026-12-30: TM-2232 (on main once its PR merges, migration `20261230190000_invoice_of_an_order.sql`): an invoice can be a delivery of an order, or take only a part of a delivery typed by hand; new column `purchase_doc.rest_of_purchase_id`. ERMO has not reviewed it. Entry below.
- 2026-12-30: with TM-2233: migration `20261230180000_income_statement_data_since.sql` adds the internal function `app.first_data_on` (no client may call it) and one key to `app.read_income_statement`; no table, column or index. Entry in `product-scope.md`.
- 2026-12-29: TM-2069 (in progress, branch `TM-2069`, migration `20261230102059_purchase_orders.sql`): `purchase_order` and `purchase_order_line` (94 tables now), four columns on `purchase_doc` and `purchase_line`; Arturo merges it without waiting for Guillermo, who has not reviewed it. Entry below.
- 2026-12-29: with TM-2056 (Arturo merged it in #2145 without waiting for ERMO, who has not reviewed it): migration `20261230102056_expense_category_colors.sql` adds the enum `app.palette_color`, `expense_category.color` (not null; the trigger `fill_color` picks the least used one when a row comes without it) and the key `chart_colors` of `tenant.settings`. Entry in `contracts-api.md`.
- 2026-12-27: #1687 (in progress, branch `TM-1687-refunds-in-sales`, no contract change, migration `20261229050100_sales_dish_refunds.sql`): a dish refund is a `sale_ticket` of its own with negative amounts; the new column `sale_ticket.refund_of` names the ticket it refunds, and a refund never counts as a ticket. `app.v_item_sales_daily` gains `refunded_units` and `refunded_net` (positive; `units` and `net` are already net of them). Rules in `money.md`, entry "A dish refund is subtracted from the sales on the day it was refunded".
- 2026-12-27: in the TM-1605 PR (migration `20261227180000_remake_uses_stock.sql`, no contract change): a remade dish ("Rehacer") takes its ingredients from stock again as waste, once per event (entry below, proposed). Part 2 of #1605, the floor tile, is not in it.
- 2026-12-07: on main: POS tables in one migration (#278, `20261202100000_pos_tables.sql`); the ERP tables and alerts in the contract's vocabulary (#279, `20261203090000_erp_tables.sql`); read RPCs answer `forbidden` without a role (#286); sync read and push apply layers (#284, #290, #297); API platform migration (#301).
- 2026-12-07: the seed (`supabase/seed.sql`) is generated from the demo restaurant (#299); with #307 it also saves the demo tenant's settings and gives the demo devices tokens of the issued shape.
- 2026-12-07: with #307: `20261207090000_pos_name_limits.sql` caps the names a POS snapshot carries at 120 characters on the older shared tables (`tenant`, `location`, `menu_category`, `menu_item`, `staff`).
- 2026-12-07: TM-291 (written then as `20261208090000`, landed as `20261208200000`): `20261208200000_pos_sales_facts.sql` projects closed POS orders into `sale_ticket`, `sale_line` and `payment` (entry "How a POS order maps onto the sales facts" below).
- 2026-12-07: TM-291 round 2 (same migration, unmerged): a new backend table `pos_sales_gap` (81 tables now); every money column the sales readers sum is bounded to +-100,000,000.00 pesos per row; a POS day's batch is never rolled back and its `applied_at` follows its last change. Entries "Sales readers never overflow int8" and "A POS day's batch follows its orders" below. The open question "SR and POS sales on one location-day" was answered on 2026-12-07 (next bullet).
- 2026-12-07: TM-291 round 3 (same migration, unmerged): two new backend tables, `pos_sales_cutover` (each location's Tamal start date) and `pos_sales_hold_clear` (the holds a manager cleared), 83 tables now; a trigger `pos_sales_sr_guard` on `import_batch` keeps SR batches from applying on or after the cut-over date. Entry "SR and POS meet at a cut-over date per location" below; holds are `pos-sync.md`, "Flagged changes hold the sales facts at their last clean version".
- 2026-12-07: TM-291 round 4 (same migration, unmerged): the SR guard takes the location's sync lock; a date change is refused over held orders (`held_orders`) or a re-project of more than 2,000 orders (`too_many_orders`, batching is #314), re-projects up to the location's business tomorrow, and audits what it removed. What "no date" means is open (below). Setting the date has no route yet (#312).
- 2026-12-08: with #315: `20261208120000_pairing_pin_hardening.sql` (pairing and PIN hardening, #272, #273, #274). It was first written as `20261203120000` on a branch that was never pushed and is renamed to sort after main's newest; `20261208090000` is taken by Guillermo's unpushed TM-291 branch. pgTAP: `48_pairing_pin_hardening.test.sql` (47 is TM-291's).
- 2026-12-08: with the TM-141 contract PR (contract v0.5): `02-data-model.md` says `device_pairing_code.code_hash` is the SHA-256 of a 32-byte pairing token (no longer a keyed hash) and the table gains `device_name`. The schema is unchanged until the pairing endpoints' migration adds the column; the `code_hash` column and its check stay.
- 2026-12-08: with the TM-141 endpoints PR: `20261208140000_qr_pairing.sql` adds `device_pairing_code.device_name` (not null, up to 120 characters, not blank) and the definer functions `app.create_pairing_code` (`authenticated`), `app.pairing_code_lookup` and `app.pair_device` (`service_role`). It sorts after main's `20261208120000` and TM-291's `20261208090000`; pgTAP `49_qr_pairing.test.sql`. Test files 21, 41 and 48 now give their codes a `device_name`.
- 2026-12-08: with the TM-321 contract PR: `20261208233000_pairing_retry_proof.sql` adds `device_pairing_code.retry_hash` (nullable, a SHA-256 in hex, set when the code is spent) and replaces `app.pair_device` with a ninth argument `p_retry_hash` (the old signature is dropped; still `service_role` only). It sorts after main's `20261208230000`. See `pos-auth-pairing.md`, 2026-12-08 "A repeated pairing proves it is the first device: contract v0.7".
- 2026-12-08: with #328 (TM-311): `20261208180000_pos_revoke_truncate_trigger_rest.sql` takes TRUNCATE and TRIGGER from `service_role` on the 17 other POS tables (#311); pgTAP `52_pos_revoke_rest.test.sql`.
- 2026-12-08: with #332 (TM-291): the sales-facts migration lands as `20261208200000_pos_sales_facts.sql` (renamed from the unmerged `20261208090000` to sort after main's newest). A location's first POS day is now its first device's `created_at`, which a re-pair never moves (resolves the `TODO: #291` in `20261208160000_device_admin.sql`; that merged file keeps the line). TRUNCATE and TRIGGER are revoked from `service_role` on its three tables (`pos_sales_gap`, `pos_sales_cutover`, `pos_sales_hold_clear`), checked in `52_pos_revoke_rest.test.sql`. It lands with today's approval rule: an owner, admin or manager may clear holds and set the cut-over date; no route calls either function yet, and the two open questions (who may act, what no start date means) are applied in #312 before any route exposes them.
- 2026-12-08: TM-316 (branch `TM-313-reproject-job`): `20261209090000_pos_sales_cutover_lock.sql` gives the cut-over date a per-location advisory lock; the SR guard takes it instead of the sync counter, and a date change takes it before the sync counter. No table changes. Entry "The cut-over date has its own lock" in `pos-sync.md`.
- 2026-12-08: TM-314 (branch `TM-314-cutover-batch`): `20261209200000_pos_cutover_batches.sql` adds a backend table `pos_sales_cutover_pending` (84 tables now: what a move of a location's Tamal start date has left to re-count, one row per location), an index `pos_order_day_id_idx`, and replaces `app.pos_sales_set_cutover(uuid, uuid, date, uuid, integer)` with a four-argument version (no order cap); TRUNCATE and TRIGGER revoked from `service_role` on the new table. Entry "A move of the Tamal start date re-counts its days in short chunks" in `pos-sync.md`.
- 2026-12-24: #212 (in progress, branch `TM-212-alerts`, contract v0.90.0, migration `20261225110000_alerts.sql`): the alerts of the Alertas screen are rows of `public.alert` with `data`, one per problem, made to match what is wrong when they are read (rules in `money.md`, entry "When an alert starts, comes back and ends", proposed).
- 2026-12-11: on main with TM-555: `20261212170000_modifier_effect_costing_read.sql` makes `modifier_option_effect` ask for `costing.read` (`rls_class=T;perm=costing.read`), like `recipe` and `recipe_line`: a cashier, waiter or kitchen session reading it directly (REST) sees no recipe quantities. No new rule; it applies the role-based reads of `20261202100200_main_tables_by_role.sql` to a POS table that missed them. pgTAP `68_modifier_effect_by_role.test.sql`.
- 2026-12-11: on main with TM-562: `20261212210000_storeroom_costs_need_costing_read.sql` (renamed twice: #560 took `20261212180000` and #558 `20261212200000` first) puts the storeroom's money behind `costing.read`: the stock ledger (`stock_movement`) asks for it, and `waste_entry.value` and `production_batch.unit_cost` move to two new tables, `waste_entry_cost` and `production_batch_cost` (88 tables now). The kitchen keeps stock on hand, counts, waste and production without money. Entry "The storeroom's money and its ledger are costing data" below (proposed). pgTAP `69_storeroom_costs_by_role.test.sql`. The contract's inventory routes follow in #564.
- 2026-12-11: on main with TM-564: contract v0.27.0 matches TM-562: the ledger route, recipes and a count's variance need `costing.read`, and the kitchen's inventory reads answer every cost as null (entry in `contracts-api.md`, proposed). No migration; it resolves the `TODO: #564` in `20261212210000_storeroom_costs_need_costing_read.sql` (that merged file keeps the line). The real routes read the costs with a left join on the `costing.read` tables when they are built (#178, #205).
- Next: income statement, dashboard and sales report are hand-written in the mock until TM-196 and TM-198; the seed has no alert rows: the first read writes them (TM-212).

## Open questions

### 2026-12-02 · Unifying `batch.Quantity` and `PercentPoints` with `decimals`

- It would loosen the batch contract. Decides: both. Discussed: PR #270 ("Not done").

### 2026-12-07 · What does a location with no Tamal start date count?

- Today a location with no cut-over date counts no POS sale at all (SR-only); the only signs are an INFO log line and `before cut-over` rows in a reconcile only developers run. A pilot, or a restaurant with no SR, that goes live without a date would answer "no sales" for every day, and nothing would tell the owner why (skeptic review of TM-291, round 2, N2). This default is his agent's reading of ERMO's "cut-over date" decision, not his words.
- Options: (a) keep SR-only as the default, and show a warning in the reconcile list and in reports that POS sales are not counted until a start date is set; (b) default the date to the location's first pairing when it has no SR batches; (c) block a device from pairing until the date is set (onboarding, #305).
- Recommendation: (a), with the warning in the back office (#312) and the agent saying why it has no POS sales. Decides: ERMO, before the pilot.
- 2026-12-08: TM-291 lands with today's default (no date: SR-only, no POS fact counts). ERMO's answer is applied in #312, before any route sets a date.
- 2026-12-08: contract v0.6 (TM-312 contract PR, `pos-sync.md` entry "Held sales and the Tamal start date are contract v0.6") leaves this open: `LocationCutover.status` is `not_set` for option (a), called `warn` there (`pos_counts_from` null, `warning_es` set), or `from_first_pairing` for option (b), called `autostart` (`pos_counts_from` = `first_paired_on`). Option (c) needs no field: the date would always be set. The mock answers today's default, `not_set`.
- 2026-12-08: the #312 routes PR ships the recommended `warn` as proposed, switchable in one place (`mermia_api.pos.sales_rules.NO_DATE`; `autostart` is built and tested too: pairing a location's first tablet, with no stored POS order and no SR sales on or after that day, writes a start date with no `set_by`, read as `from_first_pairing`). Still open: ERMO's answer replaces the constant. See `pos-sync.md`, entry "The held-sales routes ship the stricter pair of ERMO's open rules, switchable in one place".
- 2026-12-08: DECIDED by ERMO, in chat (option `warn`, "Wait for date"): a branch with no cut-over date keeps tablet sales out of reports until the date is set, with a notice. `mermia_api.pos.sales_rules.NO_DATE = warn` is now his decision; "Decides: ERMO" above and the "proposed" and "Still open" lines are superseded.

## Decisions

### 2026-12-30 · An invoice is a delivery of its order, or takes only its part of one typed by hand: TM-2232

- Status: active for what the ticket says; the points marked (proposed) are the TM-2232 branch's and nobody has confirmed them.
- Decided by: Arturo (issue #2232, its decisions and assumptions). ERMO has not reviewed it.
- Why: an invoice saved with no delivery typed left its order "Por recibir", so receiving it later counted the goods twice; and an invoice of a part of a delivery needed three steps by hand.
- What it means:
  1. The person says which order it is, or that it is of none; nothing is chosen beforehand. One invoice, one order. Goods the order did not ask for enter the stock and count for nothing; more than what was asked is extra.
  2. An invoice of a part of a delivery replaces only the lines it brings, each one whole. The rest moves, untouched, to a purchase of its own (`rest_of_purchase_id`): no stock movement, no price change.
  3. (proposed) Reversing the invoice does not bring back the line typed by hand that it replaced, as with a whole delivery since #1469: its stock goes out and the order has it pending again. The rest stays. Bringing it back would guess that the goods did come.
  4. (proposed) `same_goods` takes only a delivery that still stands. One that another standing invoice took, whole or in part, or that somebody cancelled meanwhile (also with the invoice that had taken it), is `409` and nothing is saved; the review asks again, and its order can be linked. Only the same save sent again answers as before. This changes TM-2069, where a delivery undone before the invoice was saved was still accepted and counted for its order: its tests expect the `409` now.
  5. (proposed) An invoice that takes a delivery of an order counts for that order without asking. The app names it all the same (`purchase_order`, as the person saw it) while something of it is to come: received or cancelled meanwhile, the save is `409` and nothing is saved; another order there is `422`. Seen cancelled, it is not named: the invoice of goods that came before the cancellation is saved. So "cancelled while I looked" is told, once, and "already cancelled" is no obstacle. An app that does not name it saves as before, with no such check.
  6. An order that names no supplier is offered to any invoice of its location with something in common, and is not given one when linked. It widens the ticket's "del mismo proveedor". Decided by Arturo (2026-12-30, in the session); ERMO has not reviewed it. An order of another known supplier is refused as one that does not exist, and a delivery of one is not the same goods (`422`). One received in part before can be linked when the person saw it so: the question shows what already came.
  7. The total of a split delivery is conserved to the cent; the IVA of each part is worked out from its unit prices and can be a cent off the one typed, as it was never kept by line.
  8. What was typed by hand of an order is asked about whatever its date, before the order is (`GET /v1/purchases?deliveries_for=`, the 100 newest); the 3 days (`NEAR_DAYS`) stay for goods typed with no order.
  9. A save with no answer is sent again as it went only when the invoice is no longer a draft. While it is one nothing was saved, and the review reads and asks as usual. If the slow first save arrives after that, the second one is `409` while something it would cancel stands.
  Known limits: an invoice over deliveries of two orders names, and checks, only one of them; goods of a second order in the same invoice enter without counting for it; an order made to a supplier written by hand with no RFC is of another supplier for the invoice when the names differ, so neither it nor its deliveries are asked about.
- Replaces two known limits of TM-2069 (a delivery with an ingredient the invoice does not bring was `422`; an invoice imported again could not be linked) and point 7 of "Inventario orders and adds from the same page (TM-2070)".
- Links: #2232, `supabase/migrations/20261230190000_invoice_of_an_order.sql`, `apps/api/tests/pos/test_purchase_orders_route_db.py`.

### 2026-12-29 · A purchase order is its own table and each delivery is a purchase: TM-2069

- Status: proposed (Guillermo has not confirmed)
- Recorded by: the TM-2069 ticket (its assumptions) and its branch, author Arturo; the points marked * are his agent's choice.
- Why: ordering is not receiving. A purchase was only a draft, confirmed or reversed, so nobody could see what was still to come.
- What it means:
  - `purchase_order` and `purchase_order_line` move nothing. A delivery is a confirmed `purchase_doc`, entered by the same code as a receipt (`app.enter_goods`), whose lines name the order's lines.
  - What came, what is pending and the status are never stored*: they are read from the deliveries that stand, so reversing one needs no second write.
  - More than what was ordered can come and is said (`extra_base`). An order with nothing pending takes no more (`409`)*, so one delivery typed by two people enters once.
  - Cancelling is only for what is pending; an order that came whole answers `409`*.
  - An invoice saved over a delivery (`same_goods`) stands for it (`purchase_doc.replaced_by_purchase_id`), and its quantity wins over the one typed by hand, both ways: when it
    brings less, the rest is pending again; when it brings more, that counts. Decided by Arturo (in chat, 2026-12-29). It holds too for a delivery that was
    reversed before the invoice was saved*. When one invoice replaces several deliveries, its quantity of each ingredient is shared among them in the
    proportion they were typed (`purchase_line.invoiced_qty_base`)*.
    An ingredient of the order that nobody typed and the invoice brings counts too, for the first line still pending*.
    Known limits: that ingredient is not split when the invoice replaces deliveries of several orders that wait for it, so the first takes all of it and the others stay pending;
    a standing delivery with an ingredient the invoice does not bring is not the same goods (`422`, the rule from before), so one delivery split over two
    invoices cannot be replaced; `same_goods` sent again for an invoice already saved without it changes nothing when the delivery is reversed; and an invoice reversed and imported again is a new document, so the order stays pending unless `same_goods` names the delivery again.
  - A difference of up to a hundred-thousandth of what was ordered, and never more than 0.01 of the base unit, is rounding and not something pending or extra*.
  - The IVA box is per line (`purchase_line.includes_iva`)*, as one delivery can mix both.
- Links: #2069, #2070, `supabase/migrations/20261230102059_purchase_orders.sql`, `apps/api/tests/pos/test_purchase_orders_route_db.py`.

### 2026-12-27 · A remake takes its ingredients from stock as waste: TM-1605

- Status: proposed (Arturo decided the rule; ERMO has not confirmed)
- Decided by: Arturo (in chat, 2026-12-27, recorded by his agent), only this: a remake takes its ingredients from stock as waste. What follows is how his agent built it.
- Why: the second dish is cooked with real food, but the depletion only took what was sold, so every remake showed up later as a shortage in a count.
- What it means:
  - The remakes that count are the corte's (`tamal_pos_core.remakes.remake_totals`): the event names a sent line of its order that is still on it. Replacing a ticket the kitchen had not started counts too, until #1682 changes both.
  - The depletion job takes what the sale of the whole line takes (recipe, preparations, yields, modifiers), on the remake's own business day: one `waste_entry` with the event's id and source `pos`, and its `waste` movements.
  - A dish taken off after its remake counts as its void only: the remake's waste is undone. A table merge voids the dish too, so its remake stops counting, as on the corte. So does a dish of which only some units are taken off, whose line is voided whole and written again for the rest.
  - Making again one station's part of a combo takes the whole line, as the corte costs the whole dish.
  - Money: the remake is in `waste_value` and "Dinero perdido" once, never in `cost_of_goods`. `OrderEvent.waste_cost` stays the corte's figure and enters no statement; the two can differ, as it leaves out the modifiers and uses the order's business date.
  - The job looks at the remakes stored in the last 7 days, so its first run takes those of the week before the migration, as it did with sales. Older ones are not corrected: a new count is.
- Links: #1605, #1597, #1682, #1463, `supabase/migrations/20261227180000_remake_uses_stock.sql`, `apps/api/tests/pos/test_remake_stock_db_1605.py`, `supabase/tests/99_sales_before_a_count.test.sql`.

### 2026-12-22 · A sales goal per weekday and branch: TM-1357

- Status: proposed (Arturo decided the feature; ERMO has not confirmed)
- Decided by: Arturo (issue #1357 and its sketch, approved 2026-12-22).
- Why: a Monday and a Saturday are not the same day; one goal for the week says nothing about today.
- What it means:
  - New table `sales_goal` (branch, ISO weekday, centavos without IVA), read with `finance.read`, written with `finance.write`; contract v0.70.0, migration `20261222100000_sales_goals.sql`.
  - `PUT` replaces the branch's week; no history, so a changed goal also changes how past weeks read.
  - "Todas las sucursales" is worked out by the screen (a sum only when every branch open that day has a goal); the server stores per branch.
- Links: #1357, `apps/api/tests/pos/test_sales_goals_db.py`, `supabase/tests/99_sales_goals.test.sql`.

### 2026-12-11 · The storeroom's money and its ledger are costing data

- Status: proposed, recommended default (ERMO's agent, TM-562; Arturo owns the ERP tables and has not answered)
- Recorded by: PR #565, author campolloram
- Why: the kitchen holds `inventory.read`, and RLS filters rows, not columns, so a kitchen session reading the tables directly saw `stock_movement.unit_cost` and `value`, `waste_entry.value` and `production_batch.unit_cost` (security review of #561, issue #562). The ledger also adds up to recipes: a sale line's movements, and a dish's waste, take each ingredient in the recipe's quantity, which TM-555 hid on `modifier_option_effect`.
- What it means:
  - Owner, admin, manager and support (`costing.read`) read everything as before, by account or by PIN; costs of waste and production now through `waste_entry_cost` and `production_batch_cost`.
  - The kitchen reads stock on hand (`stock_level`), counts, waste entries and production batches, with no money; it reads no ledger row. Cashier and waiter read none of these.
  - The money split into its own tables follows `stock_count_expected` ("the kitchen counts blind", 2026-12-03); writes stay the backend's.
  - Accepted, not closed: `stock_level.on_hand` (which the kitchen keeps) changes with each sale, so reading it just before and after one sale still shows what that sale took. Pieced together one sale at a time, not read off a table.
  - Options weighed: (a) the whole ledger needs `costing.read` (chosen: simplest, and the ledger no longer lists recipes row by row); (b) the ledger's money in a side table and the kitchen reads non-sale rows (more rules for a history the kitchen does not use; a dish's waste rows still show its recipe); (c) column grants (they apply to every role the same, so the owner would lose the costs over REST too).
  - The contract still gives the ledger route to `inventory.read` (#564).
- Links: issue #562, PR #561, `supabase/migrations/20261212210000_storeroom_costs_need_costing_read.sql`, `docs/tamal/02-data-model.md` sections 3.4 and 4.

### 2026-12-08 · `service_role` has no TRUNCATE and no TRIGGER on any POS table

- Status: active
- Decided by: ERMO (in chat, issue #311), recorded by his agent; PR #328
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

### 2026-12-07 · SR and POS meet at a cut-over date per location

- Status: active
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-07: "SR vs POS: cut-over date", option (a) of the open question "SR and POS sales on one location-day" (removed with this entry). His agent's choices, not his words: what no date means (open question "What does a location with no Tamal start date count?" above), refusing an SR report on Tamal's days rather than holding it, and who may set the date (`pos-sync.md`, open question "Who may clear a held sale, and who may set or move a location's Tamal start date?").
- Why: the readers (`app.v_daily_sales`, `app.v_item_sales_daily`) switch a whole location-day to ticket grain as soon as it has one paid ticket, so one Tamal ticket hid that day's SR aggregates, and SR ticket-grain rows would add to the POS tickets and count a sale twice (skeptic review finding 2, security review F3).
- What it means: each location may have one cut-over date, its Tamal start (`public.pos_sales_cutover`, backend only). Before it, its SR data counts: POS orders of those days project no facts and the reconcile lists them as `before cut-over`. From it on, POS counts: the SR loader rejects a report that reaches the date (issue `period.after_cutover`, "Desde el … las ventas de esta sucursal vienen de Tamal; no cargué el reporte …"), and a trigger (`pos_sales_sr_guard`) stops any SR batch of those days from becoming `applied`, also one staged for review before the date was set. Refusing was chosen over holding because the loader already has a clean rejected status with an issue for the manager, and a held SR batch would only wait for an approval that must never come. With no date, no POS fact counts and SR works as before (open question above). An owner, admin or manager of the location sets, moves or removes the date with `app.pos_sales_set_cutover` (through `mermia_api.pos.sales_approvals.set_cutover`), audit-logged with the POS tickets and paid total it removes, refusals too. It is refused (`sr_sales_on_or_after`) while an applied SR sales batch covers the new date or a later day, so no applied SR day ever lies on or after the date; the SR guard and the date change both take the location's sync lock, so an SR apply racing a date change sees it. It is refused (`held_orders`) when a day it would hand back to SR has a held order: the held facts would be removed and moving the date back would not restore them, since a held order is never re-written; refusing is simpler and safer than keeping a copy of the facts to restore (security round 2 N4). It is refused (`too_many_orders`) when the re-project would read more than 2,000 orders (one transaction under the push lock; batching is #314). Moving it re-projects the days between the old and the new date (from the date on, up to the location's business tomorrow, when one side is none).
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` (sections 2b, 4, 5b and 6), `apps/api/src/mermia_api/pos/sales_approvals.py`, `apps/api/src/mermia_api/ingestion/loader.py` (`_after_cutover`), `apps/api/tests/pos/test_sales_facts_cutover_db.py`, `apps/api/tests/pos/test_sales_facts_cutover_guards_db.py`, `apps/api/tests/ingestion/test_loader.py`, `docs/tamal/02-data-model.md` section 3.3, `handoffs/issue291-skeptic.md` finding 2, `handoffs/issue291-security.md` F3, `handoffs/issue291-security-r2.md` N4 to N6 and N8, issues #291, #312, #314.

### 2026-12-07 · Sales readers never overflow int8

- Status: active
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); security review FIX FIRST (F4), fixed in round 2 on the same branch
- Why: the readers sum money as `sum(...)::bigint`. About a thousand rows at the contract's cap (2^53 - 1 centavos) on one location-day pass int8, and the cast then fails every read RPC that covers that day, tenant-wide comparisons too.
- What it means: every money column the readers sum (`sale_ticket`, `sale_line`, `payment`, `item_sales_agg`, `daily_sales_agg`) has a check of -10^10 to 10^10 centavos (100,000,000.00 pesos) per row, so a sum needs over 9 * 10^8 rows to overflow, far more than any tenant's period. The readers stay as they are. An SR import with a larger row is refused (23514). The POS projection has tighter bounds of its own (`money.md`, "Plausibility bounds on POS sales facts").
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` section 1, `supabase/tests/47_pos_sales_facts.test.sql`, issue #291.

### 2026-12-07 · A POS day's batch follows its orders

- Status: active
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); skeptic review (findings 3 and 4) and security review (F7), fixed in round 2 on the same branch
- Why: a manager could approve an `import_batch.rollback` of a POS day's batch. Its tickets would vanish from the readers, the next projection would start a new batch holding only the orders it touched, and the rest could never be restored. And the batch's `applied_at` was the first sale's, so `meta.as_of` said 08:10 for figures that ran to 23:00.
- What it means: a trigger on `import_batch` refuses taking a `tamal_pos@v1` batch out of `applied` (55000, "correct the orders in Tamal"), so an approved rollback ends `failed` with that message and nothing changes. Wrong POS sales are fixed in Tamal (void, cancel, reopen), and the facts follow. The batch's `applied_at` moves to now whenever its facts change, and stays when a projection writes nothing.
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` section 6, `apps/api/tests/pos/test_sales_facts_bounds_db.py`, issue #291.

### 2026-12-07 · How a POS order maps onto the sales facts

- Status: active
- Recorded by: PR #332 (branch `TM-291-closed-orders-to-sales`), author campolloram (Guillermo's agent); reviewed by skeptic and security agents in TM-291 rounds 1 to 5 and the final review (SHIP, `handoffs/issue291-final-review.md`); no review by Arturo (p0sin) yet
- Why: the MermIA readers (`app.v_ticket_days`, `app.v_item_sales_daily`, `app.cancellation_detail`, `app.discount_detail`) were written for SR rows. They add the ticket's discount to its lines' discounts, skip `is_void` lines for sales, and value a cancelled ticket by its `total`. POS amounts already carry the order discount on the lines (money rule 4), so a direct copy would count it twice.
- What it means: a POS ticket's `discount` is 0 and its lines carry their own discount plus their share of the order's, so a ticket day's line nets add up to its sales. A superseded line is no row; a voided line is `is_void`, worth its gross less its own discount; a reversed payment is no row; a cancelled ticket's `total` is the sum of its lines; `unit_price` is the line's `price` without modifiers. Rows sit in the tenant's one `mermia_pos` source and one `applied` batch per location and business date (`slice_key` `mermia_pos:<location>:<date>`, parser `tamal_pos@v1`). Ids are `md5(tenant, kind, POS id)`, so a device can never aim one at an imported row or at another tenant's; `external_id` is the POS id. An unknown menu item leaves its line out (with a gap, see `pos-sync.md`, "No POS sale is lost to the sales facts"), and an unknown waiter or voider is null.
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql`, `apps/api/src/mermia_api/pos/sales_facts.py`, `docs/tamal/02-data-model.md` section 3.3, issue #291.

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
- What it means: `stock_movement` is never updated or deleted (since TM-1470 its `unit_cost` and `value` are corrected when their price is taken back, nothing else); stock on hand is its sum; a replayed sale line cannot discount twice. `stock_count_expected` needs `inventory.write`, so the kitchen does not see expected quantities. Expenses and payroll are `finance.read`, never by PIN. The alert vocabulary is `kind: low_stock | price_increase | inventory_variance | margin_breach` and `status: open | acknowledged | resolved`; `price_jump` is renamed `price_increase`.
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
