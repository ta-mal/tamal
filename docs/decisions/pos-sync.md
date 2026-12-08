# POS sync

Owner: Guillermo (POS and `/v1/pos/*`). The rules are in `docs/tamal/03-api-contract.md` section 5 and the code in `packages/pos-core`.

## Now

Status (2026-12-07): `GET /v1/pos/snapshot`, `GET /v1/pos/sync/pull` and `POST /v1/pos/sync/push` are wired on the real API (#307); a push has a time cap and runs one at a time per tablet (TM-294/TM-327 PR); the settings default, `ingredient_effects` and the reset-clock question are open.

- 2026-12-07: on main: the merge engine (`tamal_pos_core`, in #278); snapshot and pull data layer (#284, 2026-12-04); pulls that catch dated price changes and archived modifier groups (#297, 2026-12-05); push apply data layer (#290, 2026-12-05); deadlock retry on `apply_pending_change` (#298, 2026-12-04).
- 2026-12-07: on main with #307 (TM-161, TM-162): the three routes behind the device token, with whole documents; 401, 404, 409, 413, 426 and 503 mapped as contract 03 section 2 says; the server secret and the real `ProofKeySource` (#141's half of #295); a cap on POS database connections; names over 120 characters refused at write.
- 2026-12-07: on main with #308 (TM-161 follow-ups): a database that cannot be reached answers `503` + `Retry-After` only when the failure is transient (refused, timeout, too many connections, shutting down); a login or configuration failure answers the contract's `500` and logs at ERROR; `1.4` and `1.4.0` compare equal as app versions.
- 2026-12-07: on main with the push resilience PR (branch `TM-294-push-resilience`, #309, #294, #327; no migration): crash recovery, a connection dropped while it opens and a full Supavisor pooler are transient (`503`), and the connect log line names the cause without host or user; a push holds its location at most 8 s (`transaction_timeout`, `503` past it, nothing written); a tablet runs one push at a time, a second one answers `503` at once. See the two 2026-12-07 entries "A push holds its location at most 8 s" and "More connect failures are transient" below, and "A tablet runs one push at a time" in `pos-auth-pairing.md`.
- Next: `POST /v1/pos/sessions` and `GET /v1/pos/shifts/{id}/report`; per-device rate limits at the route (#330); onboarding saves the POS settings (#305).
- Open: sealing PINs through the staff API (#157 Arturo), pairing (#141, waits on "How does a tablet pair?" in `pos-auth-pairing.md`), the service's connection pool (#151 Arturo), inventory events and closed orders into the sales tables (#162 step 5 Guillermo, #182 Arturo), the conformance test (#150 Arturo). Client side: outbox (PR #264) and local database (PR #256), open.
- Real devices still cannot sync: no PIN is sealed until #157 and no device is paired until #141. Until then only the seeded demo devices and test rows reach the routes.
- 2026-12-08: two corrections to the entry "A push holds its location at most 8 s" (entries are append-only, so they live here): "local and cloud are" Postgres 17 is unverified for cloud (local and CI run 17; checking it is a deploy item in `go-live.md`); its two "Not done" items (proof keys derived before the lock, per-device rate limits at the route) are #330, not #148 (the closed API-skeleton issue).

## Open questions

### 2026-12-04 · A device with a reset clock can override real facts

- The earliest-fact rule lets a tablet whose clock reset (for example to 1970) replace real voids, reversals and shift closes. Options: (a) reject facts dated before the device was paired; (b) let the later fact win when `clock_skew` is set on the push. Decides: ERMO and Arturo. Found in the review of #290. Discussed: issue #296 (open).

### 2026-12-05 · When a dated price starts

- Midnight or the 05:00 business day: see `pos-auth-pairing.md`, "When does a dated price start?". It changes the pull logic of #297.

### 2026-12-07 · What a device gets when its tenant never saved POS settings

- Today the snapshot and the pull send IVA 16 % and empty void, discount, cash and waste reason lists, and the server logs a warning. A sold line's `tax_rate` never changes afterwards, so a border-zone (8 %) tenant that sells before saving keeps 16 % on those lines; with empty lists a cashier cannot void or discount. Options: (a) keep 16 % as a fallback; (b) no default: pairing refuses until the settings are saved; (c) onboarding asks IVA 16 % or 8 % and saves the rest from a template. Decides: ERMO. Discussed: issue #305, entry "Unsaved POS settings fall back to IVA 16 %" below.

### 2026-12-07 · Does the real server send `ingredient_effects`?

- See `contracts-api.md`, "Do modifier options carry `ingredient_effects` to a device?". Decides: ERMO, then both devs if the contract changes.

## Decisions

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

- Status: proposed (ERMO is deciding; open question "What a device gets when its tenant never saved POS settings")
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
