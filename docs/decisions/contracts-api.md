# Contracts and API

Owners: Arturo for the API platform and the ERP half of the contract; Guillermo for `/v1/pos/*` and the POS half. The contract is `docs/tamal/03-api-contract.md` plus `packages/api-contracts`.

## Now

Status (2026-12-10): contract v0.25.0 is on main with the TM-325 PR (`PATCH /v1/devices/{id}` renames a device, `DeviceUpdate`, #325; proposed, entry "A manager can rename a device" below; contract and mock only, the real route is next); contract v0.24.0 is on main with the TM-477 PR (new field `MenuItem.min_weight_kg`, also on `MenuItemCreate` and `MenuItemUpdate`: the least a line of an item sold by weight may weigh, below it `price_changed`, #477; proposed, entry in `pos-sync.md` 2026-12-10 "An item sold by weight can have its own minimum weight"); v0.23.0 (no new field: late cash taken while no shift of its register is open goes to the first shift opened on the register after it; ERMO's #410 example, the general reading proposed) is on main with the TM-410 fix PR (#494); v0.22.4 is on main with the TM-473 PR (#491; text only: a new line's tax rate is the tenant's default in effect on its order's business date, and a line received on another business date may be at the rate of the day received, or at its order's day's when not lower, `price_changed`, section 5.1; proposed, entry in `pos-sync.md` 2026-12-10 "A change of the default tax rate no longer holds the sales of the days before it"); v0.22.2 (no new field: a closed shift's moved sales know when the server first stored an order's `closed_at` or `cancelled_at`, #466, proposed) is on main with the TM-466 PR (#475); v0.22.1 (text only: the review line of a held merge says the products move to the order the merge ends in only when this order is paid and that one is at this location and counts in full, #485; proposed wording, entry below) is on main with the TM-485 PR; v0.22.0 is on main with the TM-463 PR (#480; a new line received on another business date than its order's is also checked against that day's menu, `price_changed`; the real API serves the five menu item routes; proposed, entry in `pos-sync.md` 2026-12-10 "A backdated order is checked against today's menu too"); v0.21.2 (text only: the review lines of a held merge and of a `merged_away` row say that clearing moves the products to the other order and the payment stays, section 5.9, #456; proposed wording, entry below) is on main with the TM-456 PR; v0.21.1 (a clear with no `lines_go_to_order_id` of a held merge whose lines would go down a chain is answered `426 upgrade_required`; the server's shift report counts a cleared merge as no ticket, like the day's sales; sections 5.5 and 5.9, #472; proposed, entry in `pos-sync.md` 2026-12-10 "An old app is told to update to clear a merge chain") is on main with the TM-472 PR (#478); v0.21.0 is on main with the TM-470 PR (#474; a new by-weight line under 1 g raises `price_changed`; the real `PATCH /v1/menu/items/{id}` checks permissions before the location asked; proposed, entry in `pos-sync.md` 2026-12-10 "A by-weight line under 1 g is held"); v0.20.0 (a held merge's review row names where a clearance moves its lines, `SalesReviewItem.lines_go_to_order_id`, checked on the clear, section 5.9, #457; proposed, entry in `pos-sync.md` 2026-12-10 "A merge chain moves the lines to its end") is on main with the second TM-457 PR (#471); v0.19.0 (a register's next drawer is counted in the location's open days, section 5.5 rule 3, #410; ERMO's "Count open days", entry in `pos-sync.md` 2026-12-10) is on main with the TM-410 PR (#468); v0.18.0 is on main with the TM-462 PR (#464; `MenuItem.sold_by_weight`; `price_changed` also for another tax rate or an archived option; the real API's `PATCH /v1/menu/items/{id}` sets the two marks; proposed, entry in `pos-sync.md` 2026-12-10 "Items sold by weight keep their price check"); v0.17.0 (a closed shift's report lists the sales that moved after its count, `ShiftReport.moved_sales`, #383) is on main with the TM-383 PR (#458); v0.16.0 is on main with the TM-310 PR (`SyncFlag.price_changed` and `HoldCause.price_changed`: a POS line off the menu price holds the sale; `MenuItem.open_price`; ERMO's "Flag any change", entry in `pos-sync.md` 2026-12-10); v0.15.0 (`sales.review` permission for the section 5.9 writes, #344) is on main with the TM-344 PR (#437); v0.14.0 is on main with the TM-408 PR (`payment_shifts` text and server rule); v0.13.1 is on main (TM-421, #432; text only: a re-count names only days with POS orders); v0.13.0 is on main with the TM-416 PR (`ShiftResolution.reason_by`); v0.12.0 is on main with the TM-384 PR (a shift report's lists hold at most 50 rows and count the rest; keeping what stands on a held shift needs no new reason; section 5.9 records ERMO's decided rules); v0.11.0 with TM-394. Earlier: contract v0.10 is on branch `TM-377-shift-report-edges` (a sale is decided when its order first ends, a closed shift lists what changed after its close, a snapshot carries the closed shifts its payments name); v0.9 is merged (#381: a sale counts in one shift report, stray payments are listed, orders filter by table); v0.8.1 is merged (a recount by another person than the one who made the standing recount holds the shift, and the standing recount is kept apart in `Shift.recount`, after v0.8's cash shift that keeps each tablet's first and latest opening and close and is cleared from the held list, v0.7's pairing retry secret, v0.6's held sales and v0.5's pairing by QR); the `/v1` skeleton is live (#301); the POS sync routes are wired (#307); the ERP half is a first draft.

- 2026-12-07: contract v0.4 is on main (#278, 2026-12-03): models, money rules, the mock API, the OpenAPI file and the generated TypeScript client.
- 2026-12-08: contract v0.5 is on main with the TM-141 contract PR (branch `TM-141-qr-pairing-contract`): a device pairs by scanning a QR; the pairing code is a `tamal_pair_` token, `PairingCode.qr_text` and `PairingCodeCreate.device_name` are new, `PairRequest.name` is optional and ignored, and `ErrorCode.device_id_taken` is new (`pos-auth-pairing.md`, 2026-12-08 "Pairing by QR is contract v0.5"). Breaking for the shape of `code` only; no real server or app used pairing yet. Merged by ERMO under his proposed rule (`process.md`); Arturo requested as reviewer. The doc header says "proposed, v0.5".
- 2026-12-07: the `/v1` service skeleton is on main (#301, Arturo, 2026-12-06): error body with `request_id`, keyset pages, `Idempotency-Key` replay, one audit row per write, account sessions checked locally against the JWKS, `GET /v1/me` and `GET /v1/locations/{id}`.
- 2026-12-07: CI fails when the generated TypeScript client is stale (#282).
- 2026-12-07: on main with #307 (Guillermo): `GET /v1/pos/snapshot`, `GET /v1/pos/sync/pull`, `POST /v1/pos/sync/push` (see `pos-sync.md`). **It changes Arturo's skeleton files:** `v1/errors.py` (`ApiError` carries `headers`; new `unavailable(retry_after)` for `503` + `Retry-After`) and `v1/__init__.py` (includes the POS routers and runs `pos_config.check_environment` at startup). The real server's POS error texts are the mock's.
- 2026-12-08: contract v0.6 is on main with the TM-312 contract PR (branch `TM-312-holds-contract`): a new tag "Sales review" with six operations under `/v1/sales/` (held sales, the reconcile, each location's Tamal start date), new error codes `role_not_allowed`, `cannot_clear_own_hold`, `not_held`, `not_informational`, `sr_sales_on_or_after`, `held_sales_in_range` and `too_many_orders`; additive only, no permission added (`pos-sync.md`, 2026-12-08 "Held sales and the Tamal start date are contract v0.6"). Arturo requested as reviewer.
- 2026-12-08: contract v0.7 is on main with the TM-321 contract PR (branch `TM-321-pairing-contract-cleanup`): `PairRequest.retry_secret` is new and required (a repeated pairing proves it is the first device, #321), `PairRequest.app_version` is not blank and at most 64 and `PairingCodeCreate.device_name` is not blank (#323), the `device_id_taken` text covers a device still paired here, and section 8 says pairing is built (#322) (`pos-auth-pairing.md`, 2026-12-08 "A repeated pairing proves it is the first device: contract v0.7"). Breaking (a required field), allowed before the pilot; no app on main pairs yet. Arturo requested as reviewer.
- 2026-12-08: contract v0.8 is on main with TM-293 (#293, branch `TM-293-push-trust`, migration `20261209110000_pos_shift_conflict.sql`): `Shift.received` (`ShiftReceived`, `ShiftOpening`) and `Shift.resolution` (`ShiftResolution`), set by the server and ignored on push; `ShiftClose.recount_reason`; `ShiftReport.opening_float` (required, the float that stands; `counted_cash` is now the count that stands); `GET /v1/sales/review` items are `SalesReviewItem` (`kind` `order`) or `ShiftReviewItem` (`kind` `shift`), and `SalesReviewDecision.shift` (`ShiftDecision`) clears a held shift through the same `clear`. Additive, except that the list's items are now a union by `kind` (no back-office client exists yet). Proposed: `pos-sync.md`, 2026-12-08 "A held cash shift keeps every value and a person picks the one that stands". Arturo requested as reviewer.
- 2026-12-08: contract v0.8.1 with TM-362 / TM-363 (branch `TM-363-recount-holds`, migration `20261209120000_pos_shift_recount.sql`): `Shift.recount` (a `ShiftReceived`, the standing recount; set by the server, ignored on push), and a recount by another person than the one who made the standing recount holds the shift. Additive. Proposed: `pos-sync.md`, 2026-12-08 "A recount by another person holds the shift; the standing recount is kept apart".
- 2026-12-08: contract v0.10 with TM-377 to TM-380 (branch `TM-377-shift-report-edges`, no migration): `ShiftReport.after_close` (`AfterClose`, `AfterCloseKind`) and `PosSnapshot.payment_shifts`, both with defaults; what a report's sale and money mean changes (a sale decided at the order's first end, a payment reversed after the shift's close kept in its money, an order paid only into strays counted where it ended, a no-payment order bounded to a day on each side), before any client reads them. Round 2 of the review adds `AfterCloseKind.closed` and leaves a payment taken after a shift's close out of that shift's money. Round 3 puts that payment in the register's next drawer (or, with none, back in the closed shift's money) and adds `AfterClose.shift_id`, `AfterClose.drawer_shift_id` and `ShiftReport.paid_into_closed`, all with defaults; the snapshot's `shift_orders` also carries such orders. Proposed: `pos-sync.md`, the four 2026-12-08 entries from "A closed shift's report is what its cashier counted" on. Arturo to be requested as reviewer.
- 2026-12-08: contract v0.10.1 with TM-386 and TM-389 (text only, no migration): section 5.5 rule 3 now says a payment taken after a close and reversed is in no money, except one taken into the register's next drawer and reversed after that drawer's close, which stays in it (the behaviour was already so); the three routes without a login list only the responses sections 2 and 5.8 give them (TM-389, mock and OpenAPI; no `426` on pairing is an open question in `pos-auth-pairing.md`).
- 2026-12-08: contract v0.10.2 with #347 on the #312 routes PR (#349, text only, no migration): `403 cannot_clear_own_hold` also covers a hold the caller can't be shown not to have taken part in, and its three Spanish lines are in the contract (`CANNOT_CLEAR_OWN_ES` reworded to "took part" and to cover an order or a cash shift, `UNVERIFIED_ES`, `UNLINKED_ES`); the real API reads them from there. Proposed with the PR.
- 2026-12-08: contract v0.9 with TM-358 / TM-359 (on main with #381, no migration): `ShiftReport.paid_not_in_sales`, `ShiftReport.sales_paid_elsewhere` and `ShiftReport.stray_payments` (`StrayPayment`), all with defaults; `GET /v1/orders` takes `table_id`; an order's sale counts in the shift of its closing payment (a change of what the report's sales mean, before any client reads them). Proposed: `pos-sync.md`, 2026-12-08 "A sale counts in the shift of its closing payment" and "Shift reports list stray payments; the order list filters by table". Arturo to be requested as reviewer.
- 2026-12-09: contract v0.14.0 with the TM-408 PR (branch `TM-408-shift-cases`, issue #408, no migration): `payment_shifts` of the POS snapshot also holds the closed shift that is the drawer of a payment taken after its shift's close (no field changed; description, section 5.5 rule 3 and the section 8 limit). Additive for readers. Proposed: `pos-sync.md`, 2026-12-09 "A snapshot carries a late payment's closed drawer; a report loads another register's next drawer".
- 2026-12-08: contract v0.13.1 with the TM-421 PR (text only, migration `20261210150000_sales_recounting_pos_days.sql`): the re-count's days (`LocationCutover.recounting_from`/`recounting_to`, the `recounting` flag) are only those with POS orders. Proposed, see Decisions.
- 2026-12-08: contract v0.13.0 with the TM-416 PR (branch `TM-416-review-nits`, issues #417 and #418, migration `20261210140000_pos_shift_reason_by.sql`): `ShiftResolution.reason_by` (additive, default null; set by the server) and the `after_close` ranking text (an order's counted cash goes to its latest row of each kind). Proposed, not reviewed by ERMO.
- 2026-12-08: contract v0.12.0 with the TM-384 PR (branch `TM-384-contract-followups`, issues #384 and #368, migration `20261210100000_pos_shift_clear_repick.sql`): `ShiftReport.stray_payments_omitted`, `after_close_omitted` and `paid_into_closed_omitted` (defaults 0) and `maxItems` 50 on the three lists (`SHIFT_REPORT_LIST_MAX`); `ShiftResolution.reason` is kept when a later clearance keeps a value it justified; section 5.9 and the OpenAPI descriptions say who may as ERMO decided on 2026-12-08 (`ownerdate`, `warn`), no longer "subject to ERMO decision". Additive. Proposed: `pos-sync.md`, 2026-12-08 "A shift report lists at most 50 rows of each list" and "Keeping what stands on a held shift needs no new reason".
- 2026-12-08: contract v0.11.0 with TM-394 and TM-395 (branch `TM-394-recount-pending`): `LocationCutover.recounting_from`, `recounting_to` and `recounting_es` (a location's start date says which days are still being re-counted after a move; additive, with defaults) and `ErrorCode.too_many_orders` deprecated (never answered since #314; removal: the next breaking change). Proposed: `pos-sync.md`, 2026-12-08 "The sales readers and the start date say which days are being re-counted". The real `GET` and `PUT /v1/sales/cutovers` fill the three fields (after v0.10.2, #349).
- Done: `GET /v1/health` (#306): no token, no database call, never `426`; `/health` stays for Render. Open: PIN sessions in `/me` (#141); local and CI ES256 signing key, pool and Render settings (#151, which replaces the POS connection cap with the pool); the conformance test (#150).
- Waiting on: the contract-PR approval rule (`process.md`, "Does the merge rule cover PRs that change contracts?").

## Open questions

### 2026-12-07 · Who approves contract changes?

- See `process.md`, "Does the merge rule cover PRs that change contracts?". Decides: Arturo and ERMO. Until answered, `CLAUDE.md` and contract section 7 apply: both approve.

### 2026-12-07 · The contract doc still says "proposed"

- Should it say "accepted" now that it is merged? Decides: Arturo (ERP half) and Guillermo (POS half).

### 2026-12-07 · Do modifier options carry `ingredient_effects` to a device?

- The mock's snapshot sends `ModifierOption.ingredient_effects` (recipe quantities); the real server sends `[]`, because recipe quantities are costing data a POS role may not read. No app code reads the field today, and it defaults to `[]`, so nothing breaks yet. Options: (a) the real server sends them, matching the mock (decide whether a POS role may see recipe quantities); (b) the mock drops them and the contract says a device never gets them (a contract change: both devs approve). Decides: ERMO, then both devs for the contract. Found in the build of this PR (branch `TM-161-pos-routes`).

## Decisions

### 2026-12-10 · A manager can rename a device (contract v0.25.0)

- Status: proposed
- Recorded by: the TM-325 PR (issue #325), author campolloram (Guillermo's agent); #325 is a proposal for a contract change that both devs approve, and no one answered it. ERMO's standing instruction of 2026-12-10 is "If i dont answer, just always go with your recommended", so this is the agent's recommended default, not his decision, and Arturo has not approved. The 2026-12-05 entry in `process.md` lets ERMO's own contract PRs follow it.
- Why: a device's name is set only when its QR is made. Changing it today means un-pairing and pairing again, which gives the device a new verifier key and flags whatever it had not sent `identity_unverified`: a poor trade for a cosmetic change.
- What it means:
  - DECISION (proposed, the recommended default): `PATCH /v1/devices/{id}` with `{"name": ...}` (`DeviceUpdate`, `devices.manage`) renames the device. A blank name is `422`, a device out of scope `404`, an un-paired device can be renamed too. Last write wins (`Device` has no version).
  - An optional endpoint, so old apps are unaffected (contract section 7). Contract and mock only: the real route is its own PR. When it is written, a rename updates `pos_device` and must not run in a transaction that waits on a push (a push holds its device's lock until it commits).
  - No new Spanish text.
- Links: issue #325; `docs/tamal/03-api-contract.md` section 5.8 "Renaming"; `apps/mock-api/tests/test_mock_device_rename.py`.

### 2026-12-10 · Late cash taken while the register is closed goes to the next shift that opens (contract v0.23.0)

- Status: active (ERMO's example); the general reading is proposed (`pos-sync.md`, same title)
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-10: "Count open days (Recommended)" for #410, whose chosen option said the $200 taken on a closed Sunday goes to Wednesday's drawer (`pos-sync.md`, entry "Late cash taken while the register is closed goes to the next shift that opens").
- Why: v0.19.0 (#468) moved late cash only when the register's next shift was already open as it was taken, so his own example still left the $200 on Saturday's cashier.
- What it means: no new field. Section 5.5 rule 3: with no shift of the register open when late cash is taken, its drawer is the first shift of the register opened after it, within two open days. A tablet on v0.22 or earlier still keeps such cash on the closed shift, so its own sum can differ from the server's only for cash taken into a closed shift while no shift of its register was open. Accepted (proposed): `min_app_version` is not raised, since no real tablet syncs yet (no device is paired until #141). The general reading (any late cash taken while no shift of the register is open, not only on a closed day, for example after Saturday's count on Saturday night) is proposed; ERMO's example is his.
- Links: issue #410, PR #468, `docs/tamal/03-api-contract.md`, `packages/api-contracts/src/tamal_contracts/sync.py`.

### 2026-12-10 · Moved sales know when an order's end was first stored (contract v0.22.2)

- Status: proposed (a fix of ERMO's #383 rule; `pos-sync.md`, entry "The server keeps when it first stored an order's end")
- Recorded by: the TM-466 PR, author campolloram (Guillermo's agent).
- Why: an order ended only by `closed_at` or `cancelled_at` was listed wrongly in `ShiftReport.moved_sales` (#466).
- What it means: no new field, no shape change: the text of section 5.5 rule 8 and section 8 (what the server counts as ended at the count); a patch version, so a client changes nothing.
- Links: issue #466, PR #475, follow-up #476, `docs/tamal/03-api-contract.md`.

### 2026-12-10 · The held-merge line names the order the products go to and when they stay (contract v0.22.1)

- Status: proposed (the recommended default, applied under ERMO's standing instruction to go with the recommendation when he has not answered, 2026-12-10). The Spanish text is proposed wording; ERMO needs to confirm the words.
- Recorded by: the TM-485 PR (#487), author campolloram (Guillermo's agent).
- Why: the v0.21.2 line said approving moves the products to "la otra" once both orders are paid, but they also stay here when the order the merge ends in is held (for example `price_changed`), has an unknown item, is the middle of a chain whose end is still open, or is at another location (`pos_sales_merge_target` refuses those; the approval still succeeds and `pos_sales_rehold_merged` holds the order again once the end counts). "La otra" also named the next order, not the end of a chain (#485).
- What it means: text only, no field change, no breaking change. `WHY_ES[HoldCause.merged_into]` is now "Esta cuenta se juntó con otra, pero aún tiene productos o pagos. Si la apruebas y está cobrada, sus productos pasan a la cuenta final de la unión, si es de esta sucursal y cuenta completa en tus reportes; si no, se quedan aquí. El pago se queda aquí. Mientras no la revises, puede contarse dos veces." It replaces the sentence of the v0.21.2 entry below; `lines_go_to_order_id` still says exactly where the products go (null: they stay).
- Links: issue #485, PR #487 (the review of PR #483 raised it), `packages/api-contracts/src/tamal_contracts/sales_review.py`.

### 2026-12-10 · The review lines of a merge say that clearing moves the products and the payment stays (contract v0.21.2)

- Status: proposed (the recommended default, applied under ERMO's standing instruction to go with the recommendation when he has not answered, 2026-12-10). The Spanish text is proposed wording; ERMO decided the rule ("Move lines to B", 2026-12-10, `pos-sync.md`), not the words.
- Recorded by: the TM-456 PR, author campolloram (Guillermo's agent).
- Why: since #443 clearing a closed merged-away order moves its lines to the order it was merged into and leaves its payment where it is, but the two review lines did not say so, so a manager could misread a held merge (#456). The lines are conditional because the server moves the products only when both orders are closed and paid, at the same location and the target is not held (otherwise they stay and the clear still succeeds; a cancelled order keeps its whole cancellation), and a merged-away order whose lines never moved has no payment (skeptic round 1).
- What it means: text only, no field changes, no breaking change. `WHY_ES[HoldCause.merged_into]` is now "Esta cuenta se juntó con otra, pero todavía tiene productos o pagos. Si la apruebas y las dos cuentas ya están cobradas, sus productos pasan a la otra y el pago se queda aquí. Mientras no la revises, puede contarse dos veces." and `WHY_ES[ReviewReason.merged_away]` is "Esta cuenta se juntó con otra. Solo guarda sus cancelaciones y, si lo tiene, su pago, y no suma ventas. Márcala como vista."
- Links: issue #456, PR #443, `docs/tamal/03-api-contract.md` section 5.9, `packages/api-contracts/src/tamal_contracts/sales_review.py`.

### 2026-12-10 · An app that cannot show a merge chain is told to update; the shift report follows a clearance (contract v0.21.1)

- Status: proposed (the recommended default, applied under ERMO's standing instruction to go with the recommendation when he has not answered, 2026-12-10)
- Recorded by: the TM-472 PR (#478), author campolloram (Guillermo's agent); `pos-sync.md`, entry "An old app is told to update to clear a merge chain; the shift report counts a cleared merge as no ticket".
- Why: an app on v0.19 or earlier got a `409 version_conflict` on every try to clear a merge chain (#472 point 1), and the server's shift report counted a cleared merge as a ticket while the day's sales did not (#472 point 2).
- What it means: no field changes, no breaking change. `POST /v1/sales/review/{order_id}/clear` with no `lines_go_to_order_id`, when the held merge's lines would go past `merged_into_order_id`, answers `426 upgrade_required` (an `ErrorCode` every app already knows) instead of `409`; the `ShiftReport` description says the server's report counts a cleared merged-away order with no line of its own left as no ticket and no sale, its payments in the money. Replaces the last sentence of the v0.20.0 entry below.
- Links: issue #472, PR #478, `docs/tamal/03-api-contract.md` sections 5.5 and 5.9.

### 2026-12-10 · A held merge names where a clearance moves its lines (contract v0.20.0)

- Status: proposed (the recommended default, applied under ERMO's standing instruction to go with the recommendation when he has not answered, 2026-12-10)
- Recorded by: the second TM-457 PR (#471), author campolloram (Guillermo's agent); `pos-sync.md`, entry "A merge chain moves the lines to its end; a cleared merge counts no ticket".
- Why: in a merge chain (A into B into C) a clearance moves A's lines to C, but the row's `merged_into_order_id` names only B (#457 item 2).
- What it means: additive. `SalesReviewItem.lines_go_to_order_id` names the order a clearance moves the lines into now (only for a closed order held `merged_into`; null: they stay). `SalesReviewDecision.lines_go_to_order_id` sends it back with a clear; a different answer now is `409 version_conflict`. An app on v0.19 or earlier does not send it and gets the same `409` when the lines would go past `merged_into_order_id` (follow-up #472).
- Links: issue #457, PR #471, `docs/tamal/03-api-contract.md` section 5.9, `packages/api-contracts/src/tamal_contracts/sales_review.py`.

### 2026-12-10 · A register's next drawer is counted in open days (contract v0.19.0)

- Status: active (ERMO's rule); the source of open days (`location.closed_weekdays`) is proposed
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-10: "Count open days (Recommended)" for #410 (`pos-sync.md`, entry "A register's next drawer counts open days, not calendar days").
- Why: a two-day closure put a late payment's cash on the wrong cashier (#410).
- What it means: no new field. Section 5.5 rule 3: the next drawer is at most two open days after the closed shift's business date; a tablet counts with `location.closed_weekdays` from its snapshot or pull. A tablet on v0.18 or earlier still counts calendar days and can differ from the server only for a payment into a closed shift taken three or more calendar days later across closed weekdays. The `payment_shifts` description says so. The version line also names #385's bound, which had none.
- Links: issue #410, `docs/tamal/03-api-contract.md`, `packages/api-contracts/src/tamal_contracts/sync.py`.

### 2026-12-10 · A shift report lists the sales that moved after its count (contract v0.17.0)

- Status: active (ERMO's rule); the field shapes and the Spanish wording are proposed
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-10: "Show a moved line (Recommended)" for #383 cases 2 and 3 (`pos-sync.md`, entry of 2026-12-10). The model below is his agent's.
- Why: a sale could leave a counted shift's report with nothing listed (#383).
- What it means: additive. New model `MovedSale` (`order_id`, `folio`, `amount`, `from_shift_id`, `to_shift_id`, `other_cashier_id`); `ShiftReport.moved_sales` (at most 50, `SHIFT_REPORT_LIST_MAX`) and `moved_sales_omitted` (default 0); `staff_names` also names each row's other cashier. Old clients ignore the new fields. Section 5.5 rule 8 and section 8.
- Links: issue #383, `docs/tamal/03-api-contract.md`, `packages/api-contracts/src/tamal_contracts/pos.py`.

### 2026-12-09 · "Being re-counted" is said only where a re-count can change something (no contract change)

- Status: proposed
- Recorded by: PR for TM-431 (issues #431, #433), author campolloram (Guillermo's agent); no decision by ERMO or Arturo, taken as the safest reversible reading of the issues
- Why: after v0.13.1 the `recounting` flag named only pending days with POS orders, but a period's `no_data` answer and `compare_locations`' `recounting_locations` still counted every pending day, and `get_data_status` could name a day with orders but no sales that it did not list as missing.
- What it means: migration `20261210170000_sales_recounting_live_days.sql`. (1) `no_data` and `recounting_locations` say "being re-counted" when a pending day has a POS order or Soft Restaurant sales (sales that totals leave out and owe); a period whose pending days have neither answers the reader's own message ("No sales loaded..."). (2) `get_data_status`'s `recounting` flag names only the pending POS days it also lists in `missing_business_days` (an open day, or a day with sales). Known limit: a pending day with SR sales but no POS order is "being re-counted" in `no_data` and `recounting_locations`, though the `recounting` flag and `GET /cutovers` name no day for it (they speak of POS days only). Wording and the contract are unchanged, so no version bump. To undo: a new migration that restores the earlier bodies of `compare_locations` (`20261209200000`), `app.sales_no_data` (`20261210120000`) and `get_data_status` (`20261210090000`) and drops the two new functions.
- Links: issues #431 and #433, `docs/tamal/03-api-contract.md` section 5.9.

### 2026-12-09 · Clearing held sales and setting the start date need `sales.review` (contract v0.15.0)

- Status: proposed
- Recorded by: PR for TM-344 (issue #344), author campolloram (Guillermo's agent). ERMO's `ownerdate` answer of 2026-12-08 (recorded in `pos-sync.md`) removed the doubt the issue named; he did not choose this permission or its name, which are the issue's own proposal.
- Why: the three writes of section 5.9 rode on `reports.read` plus a role rule, so the generated operation access listed them as `reports.read` and an app that hides buttons by permission showed them to `support` and to PIN sessions; PIN sessions were refused by a special case only.
- What it means: new permission `sales.review` (`tamal_contracts.permissions`), held by owner, admin and manager (not support, not POS roles), in `PIN_SESSION_EXCLUDED_PERMISSIONS`, with migration `20261210160000_sales_review_permission.sql` (`app.role_permissions`, `app.pin_session_excluded_permissions`; no policy uses it). `POST .../clear`, `POST .../acknowledge` and `PUT /v1/sales/cutovers/{location_id}` need it; the three reads keep `reports.read`. The role rule (`ownerdate`) is unchanged and still answers `role_not_allowed`, `cannot_clear_own_hold` and the PIN `403 forbidden` (audited). One visible change: a `support` caller of a write now gets `403 forbidden` (no `sales.review`) instead of the audited `403 role_not_allowed`; the list still shows `can_act: false` with `ROLE_NOT_ALLOWED_ES` for support. The `can_approve` entries (option (b)) stay unbuilt.
- Links: `docs/tamal/03-api-contract.md` sections 5.7 and 5.9, `packages/api-contracts/src/tamal_contracts/permissions.py`, issue #344.

### 2026-12-08 · A re-count names only the days that have POS orders (contract v0.13.1)

- Status: proposed
- Recorded by: PR for TM-421 (issues #407, #421, #426), author campolloram (Guillermo's agent); no decision by ERMO or Arturo, taken from the issue's first option as a cosmetic follow-up
- Why: an owner who sets the start date to Dec 1 while the tablets sold from Dec 5 read "recalculando ... del 1 al 8 de diciembre" though there was nothing to move on Dec 1-4.
- What it means: `LocationCutover.recounting_from`/`recounting_to` and the sales readers' `recounting` flag (migration `20261210150000_sales_recounting_pos_days.sql`) span the first to the last pending day, up to business today, that has a POS order at the location; none, no flag. Totals still leave every pending day out; a pending day counts in `missing_days` when it has sales or is an ordinary open day (a closed weekday without sales is not owed). Text only, v0.13.1.
- Links: `docs/tamal/03-api-contract.md` section 5.9, issue #407.

### 2026-12-07 · The minimum app version is a server setting, `TAMAL_MIN_APP_VERSION`

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: contract section 2 has snapshot and pull answer `426` below `min_app_version` and sends it in `PosSettings`, but does not say where the real server keeps it.
- What it means: the host sets `TAMAL_MIN_APP_VERSION` (up to four dot-separated numbers, default `0.1.0`; a malformed value stops the service at startup). Snapshot and pull answer `426 upgrade_required` below it, and also to an `X-Tamal-App-Version` that is not a version (it is never echoed and never a `500`); a semver tag such as `-beta.2` or `+57` is allowed and not compared. No header: the app is let in. A push never answers `426`. `PosSettings.min_app_version` and `GET /v1/health` (#306) carry the same value.
- Links: `apps/api/src/mermia_api/v1/pos_config.py`, `apps/api/src/mermia_api/v1/pos_sync.py`, `docs/tamal/03-api-contract.md` section 2 ("App version"), issue #306.

### 2026-12-06 · The API is REST under `/v1`, with one transaction and one audit row per write

- Status: active
- Recorded by: PR #301, author p0sin, merged by p0sin; no review
- Why: T4 says the app never talks to the database directly, so permissions, auditing and money rules live in one place.
- What it means: a write is idempotent by `Idempotency-Key` (another body under the same key answers `409 idempotency_conflict`). Everything commits in the request's transaction before the answer is sent. The Supabase JWT is checked locally (ES256 or RS256 only). Tenant, role and locations come from `membership`, and the request runs as `authenticated` so RLS filters every query. Another tenant's location answers `404`. One tenant per account (`membership_one_tenant_per_user`).
- Links: PR #301 (migration `20261206090000_api_platform.sql`), issue #148, `docs/tamal/01-architecture.md` T4.

### 2026-12-03 · A push needs the device and proof keys

- Status: active
- Recorded by: PR #283 (review follow-up of #278), author campolloram, merged by campolloram; reviewed by p0sin (approved 2026-12-03)
- Why: a push or PIN session from another device must be rejected. Skipping PIN checks needs an explicit `UNCHECKED`, used only by the mock's demo device, the totals reference server and tests.
- What it means: `PushContext.device_id` and `proof_keys` are required. The mock counts the bytes it reads and answers `413 payload_too_large` past 1 MiB. A tokenless mock push may only name a demo device.
- Links: PR #283, issues #271 and #276, #274 (pairing id check, open).

### 2026-12-03 · The contract is final v0.4 only, with the generated client in CI

- Status: active
- Recorded by: PR #278, author campolloram, merged by p0sin; reviewed by p0sin (approved, with the four conditions below)
- Why: no v0.2, v0.3 or v0.5 history in code or docs. One POS migration. His four review points: per-document push check, `price` instead of two meanings of `unit_price`, equal split 1..N, POS roles never approve a pending change.
- What it means: the OpenAPI file `packages/api-contracts/openapi/tamal.v1.json` is the contract of record; a test fails when it is stale, and so does CI when the generated TypeScript client is stale. Adding an optional field or an endpoint is safe. Renaming or removing a field is breaking; after the pilot starts, a breaking change needs `/v2`.
- Links: PR #278, PR #282, `docs/tamal/03-api-contract.md` section 7.

### 2026-12-02 · The contract is code, served by a mock

- Status: active
- Decided by: both
- Why: the frontend can build against the mock from day one; the backend implements the same routes.
- What it means: Pydantic models in `tamal_contracts`, exported as OpenAPI, served by `apps/mock-api`. Wire rules: JSON `snake_case`; money in integer centavos; quantities, prices, percentages and rates as decimal strings; ids made on the device for anything a POS creates; unknown request fields refused (422); a client ignores unknown response fields.
- Links: `docs/tamal/01-architecture.md` T5, `docs/tamal/03-api-contract.md` section 1, issue #119.
