# Contracts and API

Owners: Arturo for the API platform and the ERP half of the contract; Guillermo for `/v1/pos/*` and the POS half. The contract is `docs/tamal/03-api-contract.md` plus `packages/api-contracts`.

## Now

Status (2026-12-11): contract v0.27.0 (the stock ledger, recipes and a count's variance need `costing.read`, and the kitchen's inventory reads answer every cost as null, #564; proposed, entry below "The ledger, recipes and the storeroom's money need `costing.read` in the contract too") is on main with the TM-564 PR (contract and mock; no real inventory route yet, #178, #205); contract v0.26.0 (`GET /v1/shifts/{id}/stray-payments` pages every stray payment of a shift, biggest first, `sales.review`, #416; proposed, the recommended default, entry in `pos-sync.md` 2026-12-10 "A paged "see all" read of a shift's stray payments") is on main with the TM-416 PR (contract, mock and real route); contract v0.25.1 (text only: a table merge's copies of lines are checked against the lines they came from, not the menu, `price_changed`, section 5.1, #481, proposed, entry in `pos-sync.md` 2026-12-10 "A table merge's copies are checked against the lines they came from, not the menu") is on main with the TM-481 PR; v0.25.0 is on main with the TM-325 PR (`PATCH /v1/devices/{id}` renames a device, `DeviceUpdate`, #325; proposed, entry "A manager can rename a device" below; contract and mock; the real route is on main with the TM-513 PR); contract v0.24.1 (no new field: a closed shift's moved sales read an order's end columns as the server last stored them by the count, `pos_order.end_history`, #476, proposed, entry in `pos-sync.md` 2026-12-10 "Moved sales read an order's end columns as the server had them at the count") is on main with the TM-476 PR; v0.24.0 is on main with the TM-477 PR (new field `MenuItem.min_weight_kg`, also on `MenuItemCreate` and `MenuItemUpdate`: the least a line of an item sold by weight may weigh, below it `price_changed`, #477; proposed, entry in `pos-sync.md` 2026-12-10 "An item sold by weight can have its own minimum weight"); v0.23.0 (no new field: late cash taken while no shift of its register is open goes to the first shift opened on the register after it; ERMO's #410 example, the general reading proposed) is on main with the TM-410 fix PR (#494); v0.22.4 is on main with the TM-473 PR (#491; text only: a new line's tax rate is the tenant's default in effect on its order's business date, and a line received on another business date may be at the rate of the day received, or at its order's day's when not lower, `price_changed`, section 5.1; proposed, entry in `pos-sync.md` 2026-12-10 "A change of the default tax rate no longer holds the sales of the days before it"); v0.22.3 (a void, reversal or shift close dated before the line, payment or shift it acts on is a reset clock, is left out when the server already holds one and raises `clock_skew`, section 5.1 rule 2a, #296; proposed, entry in `pos-sync.md` 2026-12-10 "A void, reversal or close older than what it acts on is a reset clock and is not kept") is on main with the TM-296 PR (#492); v0.22.2 (no new field: a closed shift's moved sales know when the server first stored an order's `closed_at` or `cancelled_at`, #466, proposed) is on main with the TM-466 PR (#475); v0.22.1 (text only: the review line of a held merge says the products move to the order the merge ends in only when this order is paid and that one is at this location and counts in full, #485; proposed wording, entry below) is on main with the TM-485 PR; v0.22.0 is on main with the TM-463 PR (#480; a new line received on another business date than its order's is also checked against that day's menu, `price_changed`; the real API serves the five menu item routes; proposed, entry in `pos-sync.md` 2026-12-10 "A backdated order is checked against today's menu too"); v0.21.2 (text only: the review lines of a held merge and of a `merged_away` row say that clearing moves the products to the other order and the payment stays, section 5.9, #456; proposed wording, entry below) is on main with the TM-456 PR; v0.21.1 (a clear with no `lines_go_to_order_id` of a held merge whose lines would go down a chain is answered `426 upgrade_required`; the server's shift report counts a cleared merge as no ticket, like the day's sales; sections 5.5 and 5.9, #472; proposed, entry in `pos-sync.md` 2026-12-10 "An old app is told to update to clear a merge chain") is on main with the TM-472 PR (#478); v0.21.0 is on main with the TM-470 PR (#474; a new by-weight line under 1 g raises `price_changed`; the real `PATCH /v1/menu/items/{id}` checks permissions before the location asked; proposed, entry in `pos-sync.md` 2026-12-10 "A by-weight line under 1 g is held"); v0.20.0 (a held merge's review row names where a clearance moves its lines, `SalesReviewItem.lines_go_to_order_id`, checked on the clear, section 5.9, #457; proposed, entry in `pos-sync.md` 2026-12-10 "A merge chain moves the lines to its end") is on main with the second TM-457 PR (#471); v0.19.0 (a register's next drawer is counted in the location's open days, section 5.5 rule 3, #410; ERMO's "Count open days", entry in `pos-sync.md` 2026-12-10) is on main with the TM-410 PR (#468); v0.18.0 is on main with the TM-462 PR (#464; `MenuItem.sold_by_weight`; `price_changed` also for another tax rate or an archived option; the real API's `PATCH /v1/menu/items/{id}` sets the two marks; proposed, entry in `pos-sync.md` 2026-12-10 "Items sold by weight keep their price check"); v0.17.0 (a closed shift's report lists the sales that moved after its count, `ShiftReport.moved_sales`, #383) is on main with the TM-383 PR (#458); v0.16.0 is on main with the TM-310 PR (`SyncFlag.price_changed` and `HoldCause.price_changed`: a POS line off the menu price holds the sale; `MenuItem.open_price`; ERMO's "Flag any change", entry in `pos-sync.md` 2026-12-10); v0.15.0 (`sales.review` permission for the section 5.9 writes, #344) is on main with the TM-344 PR (#437); v0.14.0 is on main with the TM-408 PR (`payment_shifts` text and server rule); v0.13.1 is on main (TM-421, #432; text only: a re-count names only days with POS orders); v0.13.0 is on main with the TM-416 PR (`ShiftResolution.reason_by`); v0.12.0 is on main with the TM-384 PR (a shift report's lists hold at most 50 rows and count the rest; keeping what stands on a held shift needs no new reason; section 5.9 records ERMO's decided rules); v0.11.0 with TM-394. Earlier: contract v0.10 is on branch `TM-377-shift-report-edges` (a sale is decided when its order first ends, a closed shift lists what changed after its close, a snapshot carries the closed shifts its payments name); v0.9 is merged (#381: a sale counts in one shift report, stray payments are listed, orders filter by table); v0.8.1 is merged (a recount by another person than the one who made the standing recount holds the shift, and the standing recount is kept apart in `Shift.recount`, after v0.8's cash shift that keeps each tablet's first and latest opening and close and is cleared from the held list, v0.7's pairing retry secret, v0.6's held sales and v0.5's pairing by QR); the `/v1` skeleton is live (#301); the POS sync routes are wired (#307); the ERP half is a first draft.

- 2026-12-25: contract v0.99.0 (TM-1524, #1521, #1522, proposed, recommended default "lo-que-el-corte-sabia"): additive, `HandIn.received_elsewhere` (what other open shifts' drawers received of a waiter's cash in the shift) and `HandInLeft.received_elsewhere` (what the closing device knew of it; what they received above it is not left with her); a correction of another shift's receipt once that shift is closed needs `pos.reopen`; a held receipt of another shift's cash covers no payment. Minimum app version unchanged. Entry in `pos-sync.md`.
- 2026-12-25: contract v0.98.0 (TM-1511, proposed, recommended default "cualquier-turno"): additive, a waiter's receipt (`cash_in` with `from_staff_id`) may name another open shift of the location in `from_shift_id` together with `covers_payment_ids`, so a cashier receives cash her tablet charged into that shift; `duplicate_hand_in` also flags a receipt of a payment another stored receipt covers; the snapshot carries receipts naming open shifts (entry in `pos-sync.md`); migration `20261225190000_pos_cash_any_shift.sql` (check constraint, `app.pos_push_covered`); minimum app 0.7.0.
- 2026-12-25: contract v0.97.0 (TM-1507, proposed, recommended default "dia-de-negocio-mi-turno"): additive, `PosSnapshot.shift_orders` also carries every order no longer open of the location's business today, whatever shift it was paid in, so a waiter's "Mi turno" keeps her day's sales and tips after a cashier's close (entry in `pos-sync.md`); no migration; minimum app unchanged.
- 2026-12-25: contract v0.96.0 (TM-1502, proposed, recommended default "dar-por-perdido"): additive, `CashMovementKind.write_off` (a manager writes off a closed shift's left cash nobody will hand over: names the waiter and the closed shift, a reason, in no drawer, `pos.reopen` checked by the server) and `HandIn.written_off`; a shift all received or written off leaves `PosSnapshot.left_shifts` (entry in `pos-sync.md`); migrations `20261225180000_pos_write_off_kind.sql`, `20261225180100_pos_write_off.sql`; minimum app 0.6.0.
- 2026-12-25: contract v0.95.0 (TM-1496, proposed, recommended default "marcar-y-corregir"): additive, the flag `duplicate_hand_in` (a second receipt of a closed shift's left cash that takes more than the close left with her: stored, counted, flagged) and `PosSnapshot.left_shifts` also sends an older closed shift while its left cash is owed (entry in `pos-sync.md`); migration `20261225170000_pos_duplicate_hand_in.sql`.
- 2026-12-25: contract v0.94.0 (TM-1487, proposed, recommended default "siguiente-turno"): additive, `CashMovement.from_shift_id` (the closed shift whose left cash a receipt in a later open shift receives; needs `pos.reopen` from its maker or approver, else `permission_missing`; the manager's proof signs it), `HandIn.received_after_close` and `PosSnapshot.left_shifts` (entry in `pos-sync.md`); migration `20261225150000_pos_closed_shift_cash.sql`.
- 2026-12-24: contract v0.93.0 (TM-1475, TM-1485, TM-1487, proposed, recommended default): additive, `CashMovement.covers_payment_ids` (the payments a waiter's receipt receives), `PaymentReversal.device_id` (set by the server: the device whose push brought the reversal) and `HandIn.pending` (what she still has to hand over); a refund of a waiter's cash after a receipt, or on the cashier's register before one, comes out of the drawer; deactivated waiters are known for their cash (entry in `pos-sync.md`); migration `20261225130000_pos_waiter_cash_leftovers.sql`.
- 2026-12-24: contract v0.92.0 (TM-1474, proposed, recommended default; 0.90.0 and 0.91.0 are Arturo's #212 and #210): additive, `ShiftClose.hand_ins_left` (`HandInLeft`: the cash each waiter still held when the shift closed; a close that leaves some by someone without `pos.reopen` is flagged `permission_missing`) and the flag `SyncFlag.table_cash_cleared` (a payment marked `at_table` stored as plain drawer cash); migration `20261225120000_pos_close_hand_ins_left.sql` (entry in `pos-sync.md`).
- 2026-12-24: contract v0.89.0 (TM-1449, proposed, recommended default): additive, `Payment.at_table`, `CashMovement.from_staff_id`, `HandIn.received`: a waiter's cash at the table is handed over to the cashier before it is in the drawer's count (entry in `pos-sync.md`); migration `20261225100000_pos_waiter_cash_handin.sql`.
- 2026-12-22: contract v0.75.0 (TM-1289, PR #1368, proposed, recommended default): additive, `SplitMode.by_seat`, the dishes with no seat shared evenly by the checks of a split by seat (entry in `pos-sync.md`); migration `20261222180000_pos_split_by_seat.sql`. It was to be 0.72.0, but main reached 0.73.0 first and #1410 claims 0.74.0, so 0.72.0 stays unused.
- 2026-12-22: contract v0.73.0 (TM-1400, waits on ERMO's approval; 0.72.0 is #1368): additive, `GET/POST /v1/finance/card-terminals`, `PATCH /v1/finance/card-terminals/{id}` and `StatementLines.card_fees_by_terminal` (entries in `money.md`).
- 2026-12-14: contract v0.48.0 is on main with the TM-901 PR (issues #900 and #901, proposed; entry "A manager reads whether QR pay is on" below): `GET /v1/locations/{id}/qr-pay` (`catalog.read`, `QrPayStatus`: `location_id`, `qr_pay_enabled`) in the models and the mock; the real route is #914.
- 2026-12-14: contract v0.47.0 is on main with the TM-870 PR (issue #870, proposed; entry "Pay at the table is contract v0.47.0" below): pay at the table by QR in the models (`tamal_contracts.qr_pay`, `PaymentMethod.qr`, two order events, six `PosSettings` fields, two pull parameters) and in the mock (twelve routes); the facts the server makes are contract section 5.10. The real routes are #872, #875 to #878 and #882; the real pull takes and ignores the two parameters until #879.
- 2026-12-13: no contract change; the shift report ticket prints `location_name`, `authorized_by`, `paid_into_closed` and `moved_sales` (TM-682 PR, issue #682; proposed words, entry "The shift report prints its place, ..." in Decisions). Still open from #682: the kitchen ticket's `shortNames` fallback, and the real-printer checks H4 to H12.
- 2026-12-13: contract v0.33.0 is on main with the TM-659 PR (issue #659, text only, proposed; `pos-auth-pairing.md`, entry "A PIN session reads no count cost or cost alert in the database either"): a count's expected quantities and unit cost are `costing.read` in the database, and an alert of any kind but `low_stock` asks for `costing.read` there too (migration `20261215110000_pin_session_no_count_or_alert_cost.sql`). No model field changes; the OpenAPI file changes the version and the variance route's description, the generated TS client only the version.
- 2026-12-13: contract v0.32.0 is on main with the TM-648 PR (issue #648, proposed; `pos-auth-pairing.md`, entry "A PIN session reads no purchase price either"): `purchasing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS` (`403` by PIN, the mock too; the database withholds it, migration `20261214230000_pin_session_no_purchasing.sql`), and a snapshot's `PosStaff.permissions` is `pin_session_permissions(role)`. No model field changes; the generated TS client changes the version and the `PosStaff.permissions` description.
- 2026-12-13: contract v0.30.5 is on main with the TM-655 PR (#667, issue #655, text only, proposed; `pos-sync.md`, entry "A merge moves no dish into an order the server does not store; stored proofs have one spelling"): section 5.1 rule 2b, a copy voided by the same push and an order refused only as it is written move nothing.
- 2026-12-13: contract v0.30.4 is on main with the second TM-627 PR (issue #627, proposed, text only; `pos-auth-pairing.md`, entry "Review leftovers 1 to 7 of PR #617"): section 5.7's threat table says a browser profile of the web build holds the vault key.
- 2026-12-13: contract v0.30.3 is on main with the TM-624 PR (issue #624, proposed, text only; `pos-auth-pairing.md`, entry "\"Nuevo QR\" ends the manager's previous pairing QR"): a new pairing QR ends the same account's earlier unused one for the same location and device name (`410 pairing_code_expired`).
- 2026-12-13: contract v0.30.1 is on main with the TM-626 PR (issue #626, proposed; `pos-sync.md`, entry "What may replace a held void, and when a merge's void is a move"): the `Proof` pattern takes only the spelling an encoder writes (`^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$`), and section 5.1 rules 2, 2b and 2c and section 5.2 `permission_missing` and `price_changed` change as that entry says. The generated TS client changes the pattern and the version.
- 2026-12-13: contract v0.30.0 is on main with the TM-643 PR (issue #643, proposed; `pos-auth-pairing.md`, entry "A PIN session reads no dish cost or margin"): `costing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS` (OpenAPI `x-pin-session-excluded-permissions`); a PIN session's `GET /v1/me` no longer lists it, every `GET` that needs it answers a PIN session `403` (real API and mock), and the database withholds it (migration `20261214190000_pin_session_no_costing.sql`).
- 2026-12-12: contract v0.29.0 is on main with the TM-593 PR (issue #593, proposed; `pos-auth-pairing.md`, entry "A PIN session still only reads, and its list says so"): a PIN session's permission list leaves out `PIN_SESSION_HELD_WRITES` (OpenAPI `x-pin-session-held-writes`), a write with a PIN-shaped token is `403` before any lookup, and the mock refuses those writes. No model field changes; the generated TS client changes only its version.
- 2026-12-11: contract v0.28.1 is on main with the TM-600 PR (issue #600, proposed; `pos-sync.md`, entry "A manager who asks for a pairing QR before the settings are saved hears who can save them"): text only, the `settings_not_saved` message for a caller without `settings.manage` names the owner or an administrator.
- 2026-12-11: contract v0.28.0 is on main with the TM-305 PR (issue #305, proposed; `pos-sync.md`, entry "Our side builds `GET/PATCH /v1/settings`"): `ErrorCode.settings_not_saved` (`POST /v1/devices/pairing-codes` is `422` until the settings are saved), `GET` and `PATCH /v1/settings` on the real API, `default_tax_rate` only `0.16` or `0.08`. Additive except the new rate rule.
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
- 2026-12-10: local Supabase and CI sign user tokens with an ES256 key (#451, on main with the TM-451 PR; ERMO, entry 2026-12-10 "Local Supabase and CI sign user tokens with an ES256 key"): run `scripts/setup_local_signing_key.sh` once per clone or worktree, then `supabase stop && supabase start`. This closes the signing-key part of #151.
- Done: `GET /v1/health` (#306): no token, no database call, never `426`; `/health` stays for Render. Open: PIN sessions in `/me` (#141); pool and Render settings (#151, which replaces the POS connection cap with the pool); the conformance test (#150).
- Waiting on: the contract-PR approval rule (`process.md`, "Does the merge rule cover PRs that change contracts?").

## Open questions

### 2026-12-07 · Who approves contract changes?

- See `process.md`, "Does the merge rule cover PRs that change contracts?". Decides: Arturo and ERMO. Until answered, `CLAUDE.md` and contract section 7 apply: both approve.

### 2026-12-07 · The contract doc still says "proposed"

- Should it say "accepted" now that it is merged? Decides: Arturo (ERP half) and Guillermo (POS half).

### 2026-12-07 · Do modifier options carry `ingredient_effects` to a device?

- The mock's snapshot sends `ModifierOption.ingredient_effects` (recipe quantities); the real server sends `[]`, because recipe quantities are costing data a POS role may not read. No app code reads the field today, and it defaults to `[]`, so nothing breaks yet. Options: (a) the real server sends them, matching the mock (decide whether a POS role may see recipe quantities); (b) the mock drops them and the contract says a device never gets them (a contract change: both devs approve). Decides: ERMO, then both devs for the contract. Found in the build of this PR (branch `TM-161-pos-routes`).

## Decisions

### 2026-12-20 · POST /v1/files declares 413 and 415 (#1152)

- Status: proposed (the user approved this contract change for #1152; not yet an answer from both founders)
- Why: PR #1147 (#1116) made `POST /v1/files` answer `413` (over 5 MiB) and `415` (bytes not allowed for the purpose), but the contract did not list them.
- What it means: contract v0.57.4, no field changes, no migration. `413` is `payload_too_large`. `415` is `validation_error`, the code the API already uses: no new `ErrorCode` value (`unsupported_media_type` would add an enum value every client must learn, for one route), and `validation_error` already means "the body does not match the contract". The real route and the mock declare both with the usual error body, so the conformance test now checks the API answers only declared codes.
- Links: issue #1152, #1116, `apps/api/src/mermia_api/v1/files.py`.

### 2026-12-14 · A manager reads whether QR pay is on: `GET /v1/locations/{id}/qr-pay` (contract v0.48.0, TM-901)

- Status: proposed (recommended default)
- Recorded by: the TM-901 PR (#913), author campolloram; contract PRs do not wait for the other dev (ERMO, 2026-12-05, `process.md`).
- Why: `GET payment-account` needs `settings.manage`, which a manager lacks, so the floor screen could not tell whether QR pay is on (#900).
- What it means: a read-only route with `catalog.read` answers `QrPayStatus` (`location_id`, `qr_pay_enabled`) and nothing else (no provider, status or blockers). Every write, and the account, stay with `settings.manage`. The real route must answer `404` for a location that is not one of the caller's restaurant.
- Links: #900, #901, #914, `docs/tamal/03-api-contract.md` section 9.

### 2026-12-14 · Pay at the table is contract v0.47.0: the choices the contract story made (TM-870)

- Status: proposed (recommended defaults; Arturo's agents asked for comments on the PR)
- Recorded by: the TM-870 PR, author campolloram; contract PRs do not wait for the other dev (ERMO, 2026-12-05, `process.md`).
- Why: the plan (`docs/tamal/09-pay-at-table.md`, contract section 9 sketch) left these open or met a rule merged after it.
- What it means:
  1. The guest's tip is capped at `max_tip`: the check's live tips stay within `BIG_TIP_PCT` (30 %) of its total, not the whole total as the plan said. A bigger tip needs a manager's PIN (#858), which the guest page cannot give, and the system actor holds only `pos.pay`.
  2. The refund route is `POST /v1/pos/qr-payments/{payment_id}/refund` with the device token and the manager's PIN proof (its own subject `qr_refund`, so a reversal's proof never asks for money back; `at` within 5 minutes), not `/v1/qr-payments/...`: a PIN session may write only under `/v1/pos/` (#593). One live refund per payment: a later request under any key answers it and asks the provider nothing (the provider's idempotency key is the refund id); `GET` on the same path reads it, so the tablet learns of a `failed` one. Only the server writes a reversal of a `qr` payment.
  3. `PATCH /v1/locations/{id}/payment-account` (`qr_pay_enabled`) turns QR on, answering `409 qr_pay_not_ready` while `blockers` is not empty; `GET /v1/locations/{id}/pay-tokens` lists which tables have a token (never the token), for the floor screen (#873).
  4. `PosSettings.qr_system_actor_id` and `qr_system_device_id` tell the app who the server-made facts are by; the app trusts a `qr_checkout_*` event only from the system device. A device that pushes a `qr` payment or such an event is stored and flagged `permission_missing` (#879 builds it).
  5. An unknown, rotated, revoked, malformed or missing table token is one same `401 table_token_invalid`, "Este código ya no es válido."; a check not open on the token's table, or a receipt read without the payer's `receipt_key`, is `404`.
  6. The guest's routes and the webhook are left out of the app's TypeScript client (`packages/api-client`); the guest page calls them with its own fetches, and their models stay in `schemas.ts`.
  7. Customer-visible words added: "Pago con QR" (the ticket's method name, `packages/tickets`), "Este código ya no es válido.", "Esta mesa no acepta pago con QR. Pide la cuenta a tu mesero.", "Tu mesero tiene cambios sin enviar. Pide la cuenta a tu mesero.", "Esta cuenta ya está pagada.", "Alguien de tu mesa ya está pagando esta cuenta.", "Pide la cuenta a tu mesero.", "La propina es mayor de lo permitido.", "Solo un pago con QR se reembolsa aquí.", "Este pago ya fue cancelado o reembolsado.", "Vuelve a escribir el PIN.", "Firma inválida." (the mock's; the real routes take them from there).
  8. `POST /v1/locations/{id}/payment-account` never replaces a connected account (its link finishes or updates that same account), so an administrator cannot send the guests' money elsewhere; replacing one is support's job, audited. A device whose latest pull did not send `outbox_count` counts as not fresh.
- Links: issue #870, epic #868, `docs/tamal/03-api-contract.md` sections 5.10 and 9.

### 2026-12-13 · The shift report prints its place, who authorized a cash movement, late payments and moved sales (TM-682)

- Status: proposed, recommended default (ERMO's agent; the words are not yet approved by ERMO or Arturo)
- Recorded by: the TM-682 PR (leftovers of #681), author campolloram; reviewed by ERMO's skeptic-reviewer agent (summary in the PR body).
- Why: issue #682; contract 5.6 gives the report's place as `ShiftReport.location_name`, and 5.5 rules 3 and 8 give `paid_into_closed` and `moved_sales`.
- What it means:
  - The header's second line is `report.location_name` (the business name stays on the first); the sample's `location_name` is now the sample location's name, so no golden file changes.
  - Each cash movement prints who authorized it when `staff_names` knows the person.
  - DECISION (proposed, recommended default), new words: "Autorizó Beto"; "COBROS A TURNOS CERRADOS"; "VENTAS MOVIDAS DESPUÉS DEL CIERRE" with, per sale and after its folio, "Venta de $50.00 movida al turno de Beto", "Venta de $50.00 movida desde el turno de Beto", "Venta de $50.00 movida: ya no cuenta en ningún turno", "Venta de $50.00 movida a este turno" (the four in contract 5.5 rule 8, with cents), and, when the report does not name the other cashier, "Venta de $50.00 movida a otro turno" and "Venta de $50.00 movida desde otro turno".
- Links: #682, #681, #673.

### 2026-12-13 · The ticket templates print what contract 5.5 and 5.6 say (TM-673)

- Status: proposed, recommended default (ERMO's agent; the words are not yet approved by ERMO or Arturo)
- Recorded by: the TM-673 PR (follow-ups of #672), author campolloram; reviewed by ERMO's skeptic-reviewer agent (summary in the PR body).
- Why: `packages/tickets` was built for contract 0.3 and read some fields the old way (issue #673).
- What it means:
  - A bill and a receipt open with `receipt.trade_name`, else the location's name; a kitchen ticket prints `line.short_name`, else the menu's map, else `name`; a shift report names people from its own `staff_names`, prints the reconciling amounts, the lists after the close and the stray payments, and takes the count and note from the close the shift's state points to (resolution, then held, then recount, then close).
  - DECISION (proposed, recommended default), new words on the shift report: "Cobros de ventas de otros cortes", "Ventas cobradas en otro turno", "DESPUÉS DEL CIERRE" with "Cerrada", "Reabierta", "Cancelada", "Línea cancelada", "Devolución", "Pago", "Entró a esta caja", "Entró a otra caja", "No entró a ninguna caja", "PAGOS SIN TURNO DE ESTA SUCURSAL", "Propina" and "Y N más sin listar".
  - Not printed yet: `paid_into_closed` and `moved_sales` (not in #673).
- Links: #673, #672.

### 2026-12-11 · The ledger, recipes and the storeroom's money need `costing.read` in the contract too (contract v0.27.0)

- Status: proposed, recommended default (ERMO's agent, TM-564; Arturo owns the ERP half of the contract and has not answered #564)
- Recorded by: PR #568 (issue #564), author campolloram, merged by its author; reviewed by ERMO's skeptic-reviewer and security-reviewer agents (summary in the PR body, not GitHub reviews); no review by Arturo. The 2026-12-05 entry in `process.md` lets ERMO's own contract PRs merge without Arturo's approval.
- Why: since TM-562 (#565) the database gives the stock ledger, recipes and what waste and production cost only to `costing.read`, but the contract still promised them to `inventory.read` (the kitchen): a kitchen caller would have been promised rows RLS hides, and money the database keeps from it.
- What it means:
  - DECISION (proposed, recommended default): `GET /v1/inventory/movements` needs `costing.read` (issue #564 step 1, option "the whole ledger", as the database chose in TM-562; the other option, `inventory.read` without sale and dish-waste rows, would have needed new database rules for a history the kitchen does not use). `GET /v1/recipes` and `GET /v1/recipes/{id}` need `costing.read` (the `recipe` tables have since #286).
  - DECISION (proposed, recommended default): `GET /v1/inventory/counts/{id}/variance` needs `costing.read` too: it is money and the count's expected quantities, which the kitchen never sees ("the kitchen counts blind", `data-model.md` 2026-12-03). In the database the expected quantities are `inventory.write` (`stock_count_expected`), which `support` lacks, so the real route and `CountSummary.difference_value` read them through the planned `count_variance(count)` function (`02-data-model.md` section 4), a definer that answers only a caller with `costing.read`, for a count in their tenant at a location they can see, and is not callable over REST (the kitchen's count list gets `difference_value` null; the variance route answers `403`); read as the caller, `support` would get expected quantities of 0.
  - The kitchen keeps stock on hand, counts, waste and production quantities. For a caller without `costing.read` the money in them is null (`Ingredient.current_cost`, `StockItem.unit_cost`/`value`, `WasteEntry.value`, `ProductionBatch.unit_cost`, `CountSummary.difference_value`) and `ProductionBatch.consumed` is `[]`. The fields were already nullable, so no app breaks; the four routes are closed to the kitchen, which no app calls yet.
  - Accepted: `ProductionBatch.expected_qty` (what the sub-recipe says a batch yields) stays visible to the kitchen, as in the database (`production_batch` is `inventory.read`): the kitchen cooks the batch.
  - The writes answer costs as before because every role with `inventory.write` holds `costing.read` (a test pins it).
  - The mock answers the same nulls for `mock-kitchen`, `mock-cashier`, `mock-waiter` and their PIN sessions; like most of its routes, it does not refuse the `costing.read` routes.
  - Left for #569 (done in contract v0.27.1, TM-569: the mock's modifier groups send `ingredient_effects` as `[]` to a role without `costing.read`, as the real API does; text-only contract change; the POS snapshot stays with the open question of 2026-12-07 above).
- Links: issue #564, PR #568, PR #565, issue #562, `docs/tamal/03-api-contract.md` section 3 "Inventory", `apps/mock-api/src/tamal_mock_api/costs.py`, `apps/mock-api/tests/test_mock_costing_read.py`.

### 2026-12-10 · Local Supabase and CI sign user tokens with an ES256 key, Supabase's way

- Status: active
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-10, over "API accepts both locally" (HS256 too) and "leave it"; announced on issue #451
- Why: the API checks account sessions only against the JWKS and only with ES256 or RS256 (2026-12-06 entry below), but local Supabase signed with the shared HS256 secret, so a real local login could not call the local API. Supabase documents a signing-key file for this (`supabase gen signing-key`, `[auth] signing_keys_path`).
- What it means: each developer runs `scripts/setup_local_signing_key.sh` once per clone or worktree, then `supabase stop && supabase start`. The key file `supabase/signing_keys.json` is gitignored, never committed and never imported into a hosted project; the script refuses to write it where git would see it and never replaces one without `--force`. CI makes a throwaway key per run before `supabase start`. The REST exposure tests sign with that key (`MERMIA_SIGNING_KEYS_FILE`) and no longer read `MERMIA_JWT_SECRET`. The API's accepted algorithms do not change.
- Links: issue #451 (parent #151), `scripts/setup_local_signing_key.sh`, `supabase/config.toml`, `.github/workflows/ci.yml`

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

### 2026-12-20 · Contract v0.58.0: a manager marks a dish agotado from a device (#1244, proposed, recommended default)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer; he owns `/v1/pos/*`). Contract PRs do not wait for Arturo.
- Why: no POS path set `MenuItem.is_available`; see the `pos-sync.md` entry of the same title.
- What it means: additive. New `PUT /v1/pos/menu-items/{menu_item_id}/availability`, models `ItemAvailabilityRequest` and `ItemAvailability` (`tamal_contracts.availability`), two PIN proof subjects (`item_sold_out`, `item_available`), contract section 5.11. Migration `20261220100000_pos_item_availability.sql` adds `menu_item_location.availability_changed_at` and `app.pos_set_item_availability`; `MenuItem` itself gets no new field.
- Links: issue #1244, `docs/tamal/03-api-contract.md` section 5.11.

### 2026-12-20 · Contract v0.59.0: an automatic join of sent dishes needs no manager's PIN (#1271, proposed, recommended default)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer; he owns `/v1/pos/*`). Contract PRs do not wait for Arturo.
- Why: see the `pos-sync.md` entry "Auto-join of sent dishes needs no PIN".
- What it means: additive, behaviour only. No field, route or migration change; `OrderEvent.data` of `merged_out` and `merged_in` carries `automatic: true`, and with the narrow conditions of contract section 5.1 rule 2d the server does not ask `pos.void` for the join's voids of sent dishes and its cancel.
- Links: issue #1271, `docs/tamal/03-api-contract.md` section 5.1 rule 2d.

### 2026-12-20 · Contract v0.60.0: an order with no table takes an optional name (#1246, proposed, recommended default)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer; he owns `/v1/pos/*`). Contract PRs do not wait for Arturo.
- Why: see the `pos-sync.md` entry "Optional name on orders with no table" and D5 in `product-scope.md`.
- What it means: additive. `Order.name` (1 to 40 characters, not blank, null when none) and its own clock `Order.changed_at.name`; migration `20261220110000_pos_order_name.sql` adds `pos_order.name` and `name_changed_at` and carries them in the document read and the push write. The merge treats it as a fact with a clock (`tamal_pos_core.merge`); a card number typed into it is masked like any note. OpenAPI and the TypeScript client are regenerated. Older tablets ignore the field.
- Links: issue #1246, `docs/tamal/03-api-contract.md` section 5.

### 2026-12-21 · Contract v0.61.0: a location sets its quick notes and turns seats on (#1201, proposed, recommended default)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer; contract PRs do not wait for Arturo). The settings endpoint is outside `/v1/pos/*`, so Arturo should know: heads-up in the PR.
- Why: see the `pos-sync.md` entry "Quick notes from the location".
- What it means: additive. `Location.quick_notes` (list of up to 12 notes, empty by default) and `Location.seats_enabled` (false by default), also on `LocationCreate` and `LocationUpdate` (send `[]` to go back to the starter list); migration `20261220120000_location_pos_options.sql` (two columns, the sync trigger watches them, `insert_location` and `api_update_location` carry them). Older tablets ignore the fields.
- Links: issue #1201, `docs/tamal/03-api-contract.md`.

### 2026-12-21 · Contract v0.64.0: a line carries the round it went out in (#1261, proposed, recommended default)

- Status: proposed
- Decided by: proposed, recommended default (ERMO did not answer; contract PRs do not wait for Arturo). `OrderLine` is on `/v1/pos/*`, ERMO's: heads-up in the PR.
- Why: see the `pos-sync.md` entry "A round id on every line" (#1261).
- What it means: additive. `OrderLine.round_id` (an id, null on a line from before or sent by an older device). The device makes one id per "Enviar" and stamps it with `sent_at` on every line that tap sends. It is part of the `sent_at` fact: set once, the earliest `sent_at` stands and its round id with it. Migration `20261221090000_pos_line_round_id.sql` adds `pos_order_line.round_id` (guarded with `sent_at`), carries it in the document read and the push write. Versions taken: 0.62.0 (#1239) and 0.63.0 (#1292) belong to other PRs.
- Links: issue #1261, `docs/tamal/03-api-contract.md` section 5.

### 2026-12-23 · Contract v0.79.0: waiters may collect at the table (#1250, proposed, recommended default)

- Status: proposed
- Decided by: ERMO decided the setting (2026-12-15) and the cash going into the cashier's shift (2026-12-22); the field names are proposed, recommended default. Contract PRs do not wait for Arturo. `Location` writes are Arturo's endpoint: heads-up in the PR.
- Why: see the `pos-sync.md` entry "Waiters collect at the table" (#1250).
- What it means: additive. `Location.waiters_collect` (false by default; also on `LocationCreate` and `LocationUpdate`); `ShiftReport.hand_ins` and `hand_ins_omitted` (`HandIn`). Migration `20261223120000_location_waiters_collect.sql`. Version taken: 0.79.0 (main was 0.78.0).
- Links: issue #1250, `docs/tamal/03-api-contract.md`.
