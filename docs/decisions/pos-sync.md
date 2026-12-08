# POS sync

Owner: Guillermo (POS and `/v1/pos/*`). The rules are in `docs/tamal/03-api-contract.md` section 5 and the code in `packages/pos-core`.

## Now

Status (2026-12-08): `GET /v1/pos/snapshot`, `GET /v1/pos/sync/pull` and `POST /v1/pos/sync/push` are wired on the real API (#307); a push has a time cap and runs one at a time per tablet (#329); closed orders reach the sales facts, with gaps, a reconcile, a re-project, holds a manager clears and a cut-over date per location (TM-291); no route clears a hold or sets the date yet (#312), and who may do either is open (below); `ingredient_effects`, the reset-clock and the late-fact questions are open.

- 2026-12-07: on main: the merge engine (`tamal_pos_core`, in #278); snapshot and pull data layer (#284, 2026-12-04); pulls that catch dated price changes and archived modifier groups (#297, 2026-12-05); push apply data layer (#290, 2026-12-05); deadlock retry on `apply_pending_change` (#298, 2026-12-04).
- 2026-12-07: on main with #307 (TM-161, TM-162): the three routes behind the device token, with whole documents; 401, 404, 409, 413, 426 and 503 mapped as contract 03 section 2 says; the server secret and the real `ProofKeySource` (#141's half of #295); a cap on POS database connections; names over 120 characters refused at write.
- 2026-12-07: on main with #308 (TM-161 follow-ups): a database that cannot be reached answers `503` + `Retry-After` only when the failure is transient (refused, timeout, too many connections, shutting down); a login or configuration failure answers the contract's `500` and logs at ERROR; `1.4` and `1.4.0` compare equal as app versions.
- 2026-12-07: on main with the push resilience PR (branch `TM-294-push-resilience`, #309, #294, #327; no migration): crash recovery, a connection dropped while it opens and a full Supavisor pooler are transient (`503`), and the connect log line names the cause without host or user; a push holds its location at most 8 s (`transaction_timeout`, `503` past it, nothing written); a tablet runs one push at a time, a second one answers `503` at once. See the two 2026-12-07 entries "A push holds its location at most 8 s" and "More connect failures are transient" below, and "A tablet runs one push at a time" in `pos-auth-pairing.md`.
- 2026-12-07: TM-291 (#162 step 5, branch `TM-291-closed-orders-to-sales`): every order a push writes also writes its sales facts (`sale_ticket`, `sale_line`, `payment`) on the order's business date, in a savepoint of their own; a re-push writes nothing and no fact takes a sync number. Entry "Closed orders become sales facts on their own business date" below.
- 2026-12-07: TM-291 round 2 (same branch, after the skeptic and security reviews): facts that are refused, held or not whole leave the order a durable gap (`public.pos_sales_gap`); `mermia_api.pos.sales_reproject` lists the gaps and missing or stale tickets (`gaps`) and rebuilds the facts of an order, a location-day or a range (`reproject`), by hand until the hourly job runs it (#313); only business dates from the location's first pairing minus 1 day to its today plus 1 day are projected. Entries "No POS sale is lost to the sales facts" and "POS sales facts only inside the location's window" below. How flagged changes count, and SR next to POS on one day, were open then; ERMO answered both on 2026-12-07 (next bullet).
- 2026-12-07: TM-291 round 3 (same branch), ERMO's decisions of 2026-12-07: a flagged change holds the sales facts at the order's last clean version until an owner, admin or manager clears it (`mermia_api.pos.sales_approvals.clear_hold`); POS facts count only from each location's cut-over date (`data-model.md`, "SR and POS meet at a cut-over date per location"); unsaved settings keep IVA 16 %. Entries "Flagged changes hold the sales facts at their last clean version" and "Unsaved POS settings keep IVA 16 %" below. No back-office route calls the approvals yet (#312, which blocks the pilot).
- 2026-12-07: TM-291 round 4 (same branch, after the second skeptic and security reviews): a merged-away order that still has live lines or payments is held (round 5 corrected this: it keeps its last clean facts, with a double count while held; see the entry); a clearance names the `change_seq` the person reviewed (`changed` otherwise); a date move that would hand a held order's day back to SR is refused; an SR apply takes the location's sync lock. Who may clear and who may set the date is open (below).
- 2026-12-08: TM-291 lands (the TM-291 PR, migration renamed to `20261208200000_pos_sales_facts.sql`) with today's approval rule: an owner, admin or manager of the location may clear holds and set the cut-over date. No route calls `app.pos_sales_clear_hold` or `app.pos_sales_set_cutover` yet. ERMO's two open questions ("Who may clear a held sale, and who may set or move a location's Tamal start date?" below, and `data-model.md` "What does a location with no Tamal start date count?") stay open and are applied in #312 before any route exposes them. A location's window now starts at its first device's `created_at`, so a re-pair no longer moves it.
- Next: `POST /v1/pos/sessions` and `GET /v1/pos/shifts/{id}/report`; per-device rate limits at the route (#330); the back office for held sales and the start date (#312), after ERMO's two answers; the hourly re-project (#313); onboarding saves the POS settings (#305).
- Open: sealing PINs through the staff API (#157 Arturo), pairing on real devices (client half of #141), the service's connection pool (#151 Arturo), inventory events of pushed lines (#182 Arturo; the hook is a `# TODO: #182` in `push_apply.py`), the conformance test (#150 Arturo). Client side: outbox (PR #264) and local database (PR #256), open.
- Real devices still cannot sync: no PIN is sealed until #157 and no device is paired until #141. Until then only the seeded demo devices and test rows reach the routes.
- 2026-12-08: two corrections to the entry "A push holds its location at most 8 s" (entries are append-only, so they live here): "local and cloud are" Postgres 17 is unverified for cloud (local and CI run 17; checking it is a deploy item in `go-live.md`); its two "Not done" items (proof keys derived before the lock, per-device rate limits at the route) are #330, not #148 (the closed API-skeleton issue).

## Open questions

### 2026-12-04 · A device with a reset clock can override real facts

- The earliest-fact rule lets a tablet whose clock reset (for example to 1970) replace real voids, reversals and shift closes. Options: (a) reject facts dated before the device was paired; (b) let the later fact win when `clock_skew` is set on the push. Decides: ERMO and Arturo. Found in the review of #290. Discussed: issue #296 (open).

### 2026-12-05 · When a dated price starts

- Midnight or the 05:00 business day: see `pos-auth-pairing.md`, "When does a dated price start?". It changes the pull logic of #297.

### 2026-12-07 · Does the real server send `ingredient_effects`?

- See `contracts-api.md`, "Do modifier options carry `ingredient_effects` to a device?". Decides: ERMO, then both devs if the contract changes.

### 2026-12-07 · A late void or reversal changes a past day's sales

- The facts follow the order, and an order's business date never changes, so a void, a reversal or a reopening that arrives days later changes the sales of the day the order was opened (reports for that day change after the fact). Options: (a) keep it: the facts always match the order list; (b) post a correction on the day the late fact arrived, which needs a correction row the MermIA readers do not know yet. Recommendation: (a) until a pilot shows that owners close days in Tamal. Since 2026-12-07 a late void of a paid line, or a late reversal, alone leaves the order `sync_conflict` and is held (entry "Flagged changes hold the sales facts at their last clean version"); the past day changes only once the order is whole again (the money settled) or a manager clears the hold. Still open; today's behaviour stays. Decides: ERMO. Discussed: TM-291 (#291), entry "Closed orders become sales facts on their own business date".

### 2026-12-07 · Who may clear a held sale, and who may set or move a location's Tamal start date?

- Today any owner, admin or manager of the location may do both (`app.pos_sales_approver`: role and location only; no `can_approve` entry, and self-approval is allowed). So a manager can void a paid line after the close (they hold `pos.void`; the order is still `sync_conflict`) and then clear their own hold, and the sale leaves the reports; and a location's manager can move the date later or remove it, which removes every POS fact of those days. Both write audit rows, but nothing shows them to the owner (security review of TM-291, round 2, N2).
- Options: (a) a manager clears other people's holds but not one they caused (the app user linked to the staff member behind the flagged change goes to the owner instead); only an owner or admin sets or moves the cut-over date; (b) gate both with `can_approve` entries (`pos_sales.clear_hold`, `pos_sales.cutover`) like every other approval, the owner choosing who holds them; (c) keep today's rule and send the owner each clearance and date change.
- Recommendation: (a); it can take (b)'s `can_approve` entries later. Decides: ERMO, before the pilot. The back-office route is #312.
- 2026-12-08: TM-291 lands with today's rule (owner, admin or manager do both), because no route calls `app.pos_sales_clear_hold` or `app.pos_sales_set_cutover` yet. ERMO's answer is applied in #312, before any route exposes either function.

## Decisions

### 2026-12-07 · Flagged changes hold the sales facts at their last clean version

- Status: active
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-07: "Flagged changes: hold clean", option (a) of the open question "How do flagged changes count in sales?" (removed with this entry). The `merged_into` hold, the `change_seq` a clearance names and who may clear are his agent's reading, not quoted from him (who may clear is the open question above).
- Why: the projection read no flags, so a waiter without `pos.reopen` or `pos.void` could reopen or cancel a paid order, a tablet without PIN proofs could push sales that counted as verified, and setting `merged_into_order_id` (no permission, no event, no flag) on a closed paid order erased its ticket (security review of TM-291, F1 and F2).
- What it means: while an order carries `permission_missing`, `sync_conflict` or `identity_unverified`, no change touches its sales facts: a reopen, a cancel after payment, a void or reversal that leaves it owing or overpaid, removed or shrunk facts and new paid facts alike. The facts keep the order's last clean version, or none for a new order, and the reconcile lists it as `held: <flag>` (the first of those flags in the contract's order), with its live payments and total in the detail. **An order merged into another while it still has a live line or payment** (also flagged `held: merged_into`) is held like every other flagged change: it keeps its last clean facts (none if it never had any), so a tablet with a valid PIN cannot take a paid sale out of the reports by setting `merged_into_order_id`, even to an order that does not exist (round 3 R3-1). **Accepted trade-off (round 5, replacing round 4's "no facts at all"):** while the hold stands, an order that was already paid before the merge counts its lines in itself and in the order it went into, a double count in the day's sales; the reconcile lists it as `held: merged_into` with the target order, its live payments and total in the detail, and the figures are right again once a manager clears it. An over-count is the safe direction; the alternative (hide the sale while held) lets a tablet lower reported sales unseen. When the close arrives after the merge, the order never had facts, so only the target counts. Clearing a merge whose lines were not voided counts them twice (#318); a cleared order is held again on its next change (#317). An owner, admin or manager of the order's location clears it with `app.pos_sales_clear_hold` (through `mermia_api.pos.sales_approvals.clear_hold`; the backend passes the person it authenticated, as for pending changes), naming the `change_seq` the reconcile showed them: if the order moved since, it answers `changed` and writes nothing, so a change pushed between the list and the click is never approved unseen (security round 2 N1). A clearance writes an audit row (refusals too) with what the order counted for before and what it is now, approves the order at that `change_seq` and re-projects it with `sales_reproject`; a cleared merged-away order is projected by its status, its payments included. The order's next change, if still flagged, is held again; `identity_unverified` never goes away, so every later change of such an order needs a clearance. Approval path chosen: a definer function, not `pending_change` (a person's own decision on the spot, not an agent's proposal, and pending kinds are the C5 contract's) and not a flag-review route (none exists on main yet: `GET /v1/orders?flagged=true` is only in the mock; the back-office route is #312). After a clearance, a paid order whose payments do not add up keeps the gap `payments_differ` (money entry "A payment reversed after the close keeps the sale and asks for a look").
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` (`app.pos_sales_hold`, `app.pos_sales_clear_hold`, `public.pos_sales_hold_clear`), `apps/api/src/mermia_api/pos/sales_approvals.py`, `apps/api/tests/pos/test_sales_facts_holds_db.py`, `apps/api/tests/pos/test_sales_facts_merge_db.py`, `handoffs/issue291-security.md` F1 and F2, `handoffs/issue291-skeptic-r2.md` N1, `handoffs/issue291-security-r2.md` N1, issues #291, #312.

### 2026-12-07 · Unsaved POS settings keep IVA 16 %

- Status: active
- Decided by: ERMO (in chat, recorded by his agent), 2026-12-07: "Settings default: keep default", option (a) of the open question "What a device gets when its tenant never saved POS settings" (removed with this entry)
- Why: onboarding will save a tenant's full POS settings (#305), so the fallback only covers a tenant that pairs before that step exists.
- What it means: a tenant with no saved settings keeps getting IVA 16 % and empty pick lists, with the server's warning, as in the entry "Unsaved POS settings fall back to IVA 16 %, provisionally" below, now no longer provisional. No code change. Onboarding saves the full settings (#305).
- Links: `apps/api/src/mermia_api/pos/documents.py` (`_SETTINGS_DEFAULTS`), issue #305, PR #307.

### 2026-12-07 · No POS sale is lost to the sales facts: gaps, a reconcile and a re-project

- Status: active
- Recorded by: branch `TM-291-closed-orders-to-sales` (PR to come), author campolloram (Guillermo's agent); skeptic review FIX FIRST (must-fix 1) and security review FIX FIRST (F6), fixed in round 2 on the same branch
- Why: the push projects only the orders it changed, a device drops an order once the push answers `applied`, and the same order again is `unchanged`. So facts the database refused, or a line left out for an unknown item, stayed missing for good, with one ERROR log line as the only trace.
- What it means: an order whose facts are refused (`refused`), held (`out_of_window`, `out_of_bounds`) or written but not whole (`unknown_item`, `payments_differ`) gets a row in `public.pos_sales_gap`, which a whole projection deletes. `sales_reproject.gaps` (SQL `app.pos_sales_gaps`) lists those rows and every closed or cancelled order whose ticket is missing (stored before the projection existed) or stale. `sales_reproject.reproject` rebuilds the facts of one order, a location-day or a range from the stored orders, under each location's sync lock, writing only what differs. The hourly job (`mermia_api.costing.nightly.run_job`) should run it over the gaps, skipping `before cut-over` and held rows: #313 (`# TODO: #313` in `sales_reproject.py`); until then it is run by hand.
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql`, `apps/api/src/mermia_api/pos/sales_reproject.py`, `apps/api/tests/pos/test_sales_facts_gaps_db.py`, `handoffs/issue291-skeptic.md`, issue #291.

### 2026-12-07 · POS sales facts only inside the location's window

- Status: active
- Recorded by: branch `TM-291-closed-orders-to-sales` (PR to come), author campolloram (Guillermo's agent); security review FIX FIRST (F3 first half, F5), fixed in round 2 on the same branch
- Why: a paired tablet could push a closed order on any business date from 1970 to 2199. One POS ticket on a past day switches that location-day to ticket grain and hides its SR aggregates; a future date plants sales on days not yet traded; and each date makes its own applied batch.
- What it means: an order's facts are projected only when its business date is from the day the location's first device was created (`min(pos_device.created_at)`, any device, un-paired ones too, in the location's time zone; a re-pair sets `paired_at` to now but never moves `created_at`, so it never shrinks the window, as `20261208160000_device_admin.sql`'s `TODO: #291` asked) minus 1 day to the location's business today (`app.business_today`) plus 1 day. Outside it the order is stored, no facts are written (any it had stay), and it gets the gap `out_of_window`; a re-project writes it once the window holds it. Which source wins on a day with both SR data and POS tickets is settled by the location's cut-over date (`data-model.md`, entry "SR and POS meet at a cut-over date per location").
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql` (`app.pos_sales_window`), `apps/api/tests/pos/test_sales_facts_gaps_db.py`, `handoffs/issue291-security.md`, issue #291.

### 2026-12-07 · Closed orders become sales facts on their own business date

- Status: active
- Recorded by: branch `TM-291-closed-orders-to-sales` (PR to come), author campolloram (Guillermo's agent); no review yet
- Why: T9 and `02-data-model.md` section 3.3 (both founders) say closed sales feed `sale_ticket`, `sale_line` and `payment` under the tenant's `mermia_pos` source, one live batch per location and business date, so the costing engine and the MermIA reports work unchanged. A closed order never reached them (#291, found in the review of #290).
- What it means: after a push writes an order, `app.pos_project_order` writes its facts in a savepoint of their own. A closed order is a paid ticket, a cancelled one a cancelled ticket; an open (or reopened) order, or one merged into another, has none and loses any it had (since round 4, a merged-away order that still has live lines or payments is held instead: entry "Flagged changes hold the sales facts at their last clean version"). The ticket's business date is the order's (decided once, from its opening and the 05:00 cutoff), so a late fact changes it on that day (open question "A late void or reversal changes a past day's sales"). Fact ids are derived from tenant and POS id and only what differs is written: a re-push, or the same documents in any order, give the same rows; nothing takes a sync number. A fact the database refuses is logged at ERROR and never refuses the sale; a line of an unknown menu item is left out. Neither heals by itself (a re-push of the same order is `unchanged` and projects nothing): both leave a gap that `sales_reproject.reproject` heals (entry "No POS sale is lost to the sales facts" above). Inventory events stay #182's (Arturo): a `# TODO: #182` marks the spot.
- Links: `supabase/migrations/20261208200000_pos_sales_facts.sql`, `apps/api/src/mermia_api/pos/sales_facts.py`, `apps/api/src/mermia_api/pos/push_apply.py`, `apps/api/tests/pos/test_sales_facts_db.py`, issues #291, #162, #182.

### 2026-12-07 · A push holds its location at most 8 s

- Status: active
- Recorded by: the push resilience PR (branch `TM-294-push-resilience`), author campolloram (Guillermo's agent); the value chosen by ERMO's agent, for the skeptic review that runs before the PR opens
- Why: `statement_timeout` (15 s) limits one statement, and a push runs hundreds of them with merging in Python between them, all while it holds the location's sync lock. A hostile paired tablet could hold it for tens of seconds, and the location's other tablets time out on the 10 s lock limit (issue #294).
- What it means: once `app.pos_push_begin` holds the locks, the push arms Postgres 17's `transaction_timeout` at 8 s (`push_apply.PUSH_TIMEOUT`); the wait for the lock does not count. Past it the server ends the transaction and the connection: nothing is written, the lock is free at once (even while Python is still busy), and the route answers `503` + `Retry-After` (`TransactionTimeout`, 25P04). 8 s sits below the push's 10 s lock limit, so one push alone never makes the next push of its location time out, and about 9 times the biggest push measured locally (200 orders, 1.4 MB, 0.9 s): a push the cap stops is sent again whole, so a cap a real push cannot meet would stop that tablet's sync. Needs Postgres 17 (local and cloud are). The connection a cap ends is closed, so the coming pool (#151) must drop it, not reuse it. Not done: deriving the proof keys before the lock, and per-device rate limits at the route (#148).
- Links: `apps/api/src/mermia_api/pos/push_apply.py` (`PUSH_TIMEOUT`), `apps/api/src/mermia_api/v1/pos_push.py`, `apps/api/tests/pos/test_push_time_cap_db.py`, issue #294.

### 2026-12-07 · More connect failures are transient; the log names the cause

- Status: active
- Recorded by: the push resilience PR (branch `TM-294-push-resilience`), author campolloram (Guillermo's agent), for the skeptic review that runs before the PR opens
- Why: after a Postgres crash restart, a connection the server or a proxy dropped while it opened, or a full Supavisor pooler, every POS request answered `500` with no `Retry-After`, so devices stopped retrying; and every libpq connect failure logged the same ERROR line ("OperationalError, sqlstate None"), so on-call could not tell a bad password from a full pooler (issue #309).
- What it means: these libpq messages are transient (`503` + `Retry-After: 2`, one WARNING): "is in recovery mode", "not yet accepting connections", "is not accepting connections", "server closed the connection unexpectedly", and Supavisor's "max clients reached" / "max client connections reached" (wording from Supavisor's source; `# TODO: #309` to confirm it on staging). An unknown message stays a `500`. Each connect failure logs one line, without a traceback, with libpq's message after every quoted name (host, user, database) and the host's address are replaced by `?`; libpq never puts the password in it. A URL that does not parse and a missing setting still log their class only. This amends the follow-up of "The POS routes hold a capped number of database connections" (class and SQLSTATE only).
- Links: `apps/api/src/mermia_api/v1/pos_device.py` (`_TRANSIENT_WORDS`, `_cause`), `apps/api/tests/v1/test_pos_guards.py`, issue #309.

### 2026-12-07 · The push keeps its own Idempotency-Key, with the mock's bounds

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: the contract's push key stands for the documents without `sent_at`, while the skeleton's `idempotent()` (#301) fingerprints the whole body; it is kept per device, while the skeleton's is per account from claims a device does not have; it must be checked after the location lock inside the push's own transaction, so two retries in flight run one after the other; and a push answers 200, not 201. The skeleton's header type allows 1 to 255 characters; the mock (`tamal_mock_api.kit.PushKey`) and contract section 2 set no bounds, so the real server answered 422 where the mock took the push.
- What it means: `POST /v1/pos/sync/push` uses `app.pos_push_key_*` (#290), not `idempotent()`. Its `Idempotency-Key` takes any string, empty or long, as the mock does; an empty key is a key like any other (the same empty key with other documents answers 409). The key is stored only as its SHA-256.
- Links: `apps/api/src/mermia_api/v1/pos_push.py`, `docs/tamal/03-api-contract.md` section 2 ("Retries"), PR #290, PR #301, issue #162.

### 2026-12-07 · Unsaved POS settings fall back to IVA 16 %, provisionally

- Status: superseded by [2026-12-07 · Unsaved POS settings keep IVA 16 %](#2026-12-07--unsaved-pos-settings-keep-iva-16-)
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: no settings API or onboarding step saves `tenant.settings` yet, and `PosSettings` needs a tax rate. 16 % matches the costing SQL's fallback (`20261108090000_read_rpcs_cost.sql`).
- What it means: a tenant without saved settings gets IVA 16 % and empty pick lists, and the server logs `pos: tenant <id> has no saved POS settings` (tenant id and missing keys only). The demo seed saves the demo settings whole, so seeded devices can void and discount. Onboarding must save them before a device pairs (#305).
- Links: `apps/api/src/mermia_api/pos/documents.py` (`_SETTINGS_DEFAULTS`), `packages/fixtures/src/mermia_fixtures/seed_tamal.py`, issue #305, contract 03 section 5.1 (a line's `tax_rate` is set once).

### 2026-12-07 · The POS routes hold a capped number of database connections

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: a device token is checked against the database, so without a cap anyone sending bearer tokens in parallel could open connections until the database refused every service (security review of this PR, F1).
- What it means: a token not of the issued shape is refused before any connection (`pos-auth-pairing.md`, "Device tokens have one shape"). The POS routes hold at most `TAMAL_POS_DB_CONNECTIONS` connections per process (default 10, 1 to 500); past it they answer `503` with `Retry-After: 2` at once and open nothing. The connection is `service_role` from the moment it opens. When the service gets its pool (#151), the pool's max size replaces the cap (`# TODO: #151` in `pos_device.py`).
- Follow-up (TM-161 follow-ups, same day): only a transient connect failure answers `503` + `Retry-After: 2` (connection refused, timeout, too many connections, server shutting down or starting up). Anything else at connect (wrong password or role `28P01`/`28000`, unknown database `3D000`, `pg_hba` rejection, a bad or missing `MERMIA_DB_URL`) answers the contract's `500` and logs at ERROR with the error class and SQLSTATE only, never the message, URL or password. Why: psycopg raises a plain `OperationalError` for every connect failure, so the first version answered a rotated password with a quiet `503` that devices retried every 2 s forever and no error alert saw. psycopg sets no SQLSTATE on these, so libpq's message words decide, and an unknown message counts as not transient. Limit: libpq's own messages follow the server's locale; a localized refusal would show as a `500`, which is the loud side. Not covered: a database that drops mid-request (#151).
- Links: `apps/api/src/mermia_api/v1/pos_device.py`, `apps/api/src/mermia_api/v1/pos_config.py`, issue #151.

### 2026-12-05 · Pulls record the day on the first pull of the day

- Status: active
- Recorded by: PR #297, author campolloram, merged by campolloram; no review (the open boundary question is separate)
- Why: a price that starts on a date changes a menu item without writing any row, so a device pulling from an old cursor never heard about it. A nightly job would be new infrastructure, and would leave devices on the old price from midnight until it runs.
- What it means: `app.record_sync_day` records items whose price or recipe dates fall between `sync_counter.dated_through` and the location's business today. It runs on the first pull or snapshot of the day, in its own transaction with `lock_timeout` 5 s and `statement_timeout` 60 s; on failure the route answers 503 with `Retry-After` (`SyncDayBusy`). Archiving or restoring a modifier group or a station records the menu items that hang on it.
- Links: PR #297 (migration `20261204200000_pos_sync_converge.sql`), issues #287 and #289. The contract text change in section 5.5 was flagged "needs p0sin's approval"; no review is recorded on the PR.

### 2026-12-05 · The push is one transaction per push, per-document savepoints

- Status: active
- Recorded by: PR #290, author campolloram, merged by campolloram; no review
- Why: pushing the same batch twice must be harmless, and the server never refuses a sale that already happened.
- What it means: tenant and location come from the paired device, never the body. One bad document answers `rejected` alone and the rest apply. Lock or statement time limits and lost connections fail the whole push and write nothing, so the tablet retries. The same batch twice answers `unchanged` with no new sync number. Totals that disagree are stored with the server's centavos and flagged `totals_mismatch`. Pushes at one location run one after the other. The key fingerprint is the sha256 of the request without `sent_at`, per device, reusable after 72 hours. `permission_missing` also covers `pos.pay`, `pos.shift` and `pos.cash_movement`.
- Links: PR #290, issue #162, `docs/tamal/03-api-contract.md` section 5.2.

### 2026-12-04 · The database records catalog changes, not the API

- Status: active
- Recorded by: PR #284, author campolloram, merged by campolloram; reviewed by p0sin (changes requested, then approved 2026-12-04, including the contract text change)
- Why: the import, approved price changes and the API cannot forget to record a change if triggers do it.
- What it means: each device's pull gets each change once, oldest first, in pages. Archived, deleted or moved-away rows arrive as deleted ids. Old change rows are pruned. Lock order is documented; the backend retries on deadlock (`40P01`), see PR #298.
- Links: PR #284 (migration `20261203150000_pos_sync_read.sql`), PR #298, issue #161.

### 2026-12-02 · An order merges fact by fact; the earliest fact wins for set-once facts

- Status: active
- Decided by: both (contract v0.4 accepted in #278)
- Why: any number of devices working offline, pushing in any order and any number of times, must end with the same order. Every fact has a rule that does not look at who arrived first.
- What it means: lines, payments and events are only added by id. Set-once facts (a line's `sent_at` and `void`, a payment's `reversal`, `closed_at`, a shift's `close`) keep the earliest. A fact that can change has its own clock in `changed_at`; the later clock wins. Status only moves forward. Amounts are computed by the server. The server never refuses a sale that already happened: it stores it and flags it. Known weakness: a reset device clock (open question "A device with a reset clock can override real facts").
- Links: `docs/tamal/01-architecture.md` T6, `docs/tamal/03-api-contract.md` section 5.1, PR #278 (commit 96feda3), `CLAUDE.md` ("Tamal sync rules").
