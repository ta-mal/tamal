# POS auth and pairing

Owner: Guillermo (POS, `/v1/pos/*`, device pairing and PIN login). Rules: `docs/tamal/01-architecture.md` T7, `docs/tamal/03-api-contract.md` sections 5.7 and 5.8.

## Now

Status (2026-12-08): a tablet will pair by scanning a QR on the manager's phone (ERMO, 2026-12-08); contract 5.8 still has the six-digit code until the v0.5 contract PR; the pairing and PIN hardening (#272, #273, #274) is on main with #315; PR #263 is open (approved by p0sin); the dated-price start is undecided.

- 2026-12-07: on main: the contract for pairing and PIN proof (v0.4, #278) and the required device and proof keys on push (#283).
- 2026-12-07: on main with #307: the server secret (`mermia_api.server_secret`: verifier keys, sealed pin keys, the real proof keys) and the device session of `/v1/pos/*` (token hash lookup, `401 device_revoked`, tenant and location from the device row). Pairing will issue tokens with `new_device_token()` and answer `verifier_key(...)`; #157 seals PINs with `seal_pin_key`. Deploy needs `TAMAL_SERVER_SECRET_V1` in the host's secret store.
- 2026-12-07: in progress (Guillermo): PR #263 (TM-141, pairing and PIN login in the app, with `docs/tamal/08-pairing-and-login.md`) is open. It lists 13 gaps in the contract, among them (written against contract v0.3, recheck against v0.4, which has `409 pairing_code_used` and a 404/410/422/429 table in section 5.8): no error for a wrong, expired or used code; no "this device was un-paired" answer; the verifier does not say how many digits a PIN has.
- 2026-12-08: on main with #315 (TM-272, `20261208120000_pairing_pin_hardening.sql`): the database half of #272, #273 and #274 (see the 2026-12-08 entries below and `data-model.md`). No route calls it yet.
- Next (Guillermo): the v0.5 contract PR for QR pairing (models, mock, OpenAPI, TS client), then the pairing endpoints with their own migration; the endpoint answers `device_id_taken` for a tablet moved without being wiped (#274).
- Waiting on: #157 (Arturo, staff API with PINs: it must call `app.set_pin_lookups` and `app.reactivate_staff` with the session's user, commit right after `pin_taken` or `wait`, and insert `staff_location` without `pin_lookup`), #140 (account login), #151 (the pairing limit needs the tablet's real address behind Render's proxy).

## Open questions

### 2026-12-08 · Owners skip the per-location cap on PIN collisions

- ERMO to confirm. Chosen by his agent under his "go with your recommendations" on the first TM-272 branch, kept in #315: see the 2026-12-08 entry "PIN collisions are answered a few times, and logged". Options: keep it (managers hitting PINs never lock the owner out of changing PINs), or drop it (the owner waits like a manager once a location's cap is reached). Decides: ERMO.

### 2026-12-05 · When does a dated price start?

- Options: the business day at the 05:00 cutoff, or local midnight (what #297 does today). Orders use the 05:00 cutoff, so the two boundaries differ between midnight and 05:00. PR #297 only says ERMO is deciding; it recommends nothing. Decides: ERMO. Discussed: "Open question" in PR #297 (merged with midnight). Affects `pos-sync.md`.

### 2026-12-01 · PR #263's four confirmations

- For both founders: lock after 3 minutes idle and 60 seconds out of sight; five wrong PINs lock the person, not the whole tablet; an installed app opens on the pairing screen and a browser on the account sign-in; the diagnostics screen sits behind a PIN on a paired device. Decides: both. Discussed: PR #263, still open (p0sin approved it).

## Decisions

### 2026-12-08 · A tablet pairs by scanning a QR shown on the manager's phone

- Status: active
- Decided by: ERMO (in chat, recorded by his agent)
- Why: answers the open question "How does a tablet pair?" (options `qrcode`, `longcode`, `shortcode`). Nobody reads out or types a code, and a one-time token in a QR cannot be guessed, unlike six digits.
- What it means: the manager's phone asks the server for a one-time pairing QR for one device; the tablet scans it and calls `POST /v1/devices/pair` with no typing. It is a contract change (v0.4 to v0.5) and lands in its own PR, then the endpoints in another; until the v0.5 PR merges, contract 5.8 and the mock keep the six-digit code, and the 2026-12-02 six-digit entry stays active (both founders decided it; the v0.5 contract PR supersedes it). The token's shape, lifetime and storage are decided in those PRs.
- Links: `docs/tamal/03-api-contract.md` section 5.8, PR #263, issues #141, #159, #272, #274.

### 2026-12-08 · Wrong pairing codes hold back only the addresses that made them

- Status: active
- Recorded by: PR #315 (TM-272), author campolloram (Guillermo's agent), merged by campolloram; reviewed by a security agent in three rounds on the first branch (TM-272-pairing-pin-hardening, never pushed) and by a security and skeptic review of this rebuild (no reviewer approval; p0sin requested for information)
- Why: the ceiling of 200 wrong codes for all addresses together made every address wait, also one that never typed a wrong code, so anyone could stop every restaurant from pairing; the count was read without a lock (issue #272).
- What it means: `app.pairing_wait` keeps 5 wrong codes per address per 10 minutes. At the ceiling, an address with any wrong code waits until its own leave the window or the count drops; an address with none always goes. The count of all addresses is read under a lock, one caller at a time.
- Links: `supabase/migrations/20261208120000_pairing_pin_hardening.sql` part 1, `supabase/tests/48_pairing_pin_hardening.test.sql`, `packages/contracts/tests/test_pairing_lock_db.py`, issue #272.

### 2026-12-08 · PIN collisions are answered a few times, and logged

- Status: active (the owner exemption: ERMO to confirm, see "Open questions")
- Recorded by: PR #315 (TM-273), author campolloram (Guillermo's agent), merged by campolloram; reviewed by a security agent in three rounds on the first branch and by a security and skeptic review of this rebuild (no reviewer approval; p0sin requested for information). The owner exemption was chosen by ERMO's agent under ERMO's "go with your recommendations" (in chat).
- Why: a PIN is unique among a location's active staff, so "a colleague uses that PIN" told a manager a colleague's PIN, without limit (issue #273).
- What it means: the backend sets PIN lookups only through `app.set_pin_lookups` and re-activates a person with a PIN only through `app.reactivate_staff`, both for a member with `staff.manage` over every location concerned. A collision answers `pin_taken`, changes nothing and writes `staff.pin_collision` to `audit_log` (no colleague, no PIN). After 5 collisions of one manager in 24 hours, or 10 at one location from all managers, that manager's PIN changes there answer `wait`. An owner keeps the per-person limit but skips the per-location cap; his collisions still count there. Callers may only make the limits stricter. The backend cannot write `pin_lookup` itself, move a link, or re-activate a person with a PIN directly.
- Links: `supabase/migrations/20261208120000_pairing_pin_hardening.sql` part 2, `docs/tamal/02-data-model.md` section 3.2, issues #273, #157.

### 2026-12-08 · A device id stays with the place it was first paired to

- Status: active
- Recorded by: PR #315 (TM-274), author campolloram (Guillermo's agent), merged by campolloram; reviewed by a security agent in three rounds on the first branch and by a security and skeptic review of this rebuild (no reviewer approval; p0sin requested for information)
- Why: a device id could be moved to another location or tenant by an update or an upsert, and a code of one location could be spent by a device of another (issue #274).
- What it means: `pos_device.id`, `tenant_id` and `location_id` never change; a used code names a device of its own location; the backend never deletes nor truncates a device (un-pairing sets `revoked_at`). A tablet moved to another location pairs there under a new device id; the pairing endpoint will answer `device_id_taken` so the app makes one (#274, endpoints PR).
- Links: `supabase/migrations/20261208120000_pairing_pin_hardening.sql` parts 3 and 4, issue #274.

### 2026-12-07 · The server secret: `TAMAL_SERVER_SECRET_V<n>`, versioned

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: `docs/tamal/02-data-model.md` section 3.6 derives each device's verifier key and seals each person's pin key with a server secret kept outside the database, and allows rotation, but did not say how the backend holds it.
- What it means: each version is 32 random bytes, base64, in the host's secret store as `TAMAL_SERVER_SECRET_V<n>`, n from 1 to 255 without leading zeros (`V01` stops the service at startup, since it would collide with `V1`). The newest version seals new pin keys; an old one stays while a device paired under it, or a pin key sealed with it, exists. A missing secret does not stop the service: the POS routes answer `500 internal` before reading anything. A device paired under a version the server no longer holds gets the same `500` body, logged with the device id and version. Verifier key = HMAC-SHA-256(secret, `tamal/verifier-key/v1` + device id + salt); sealed pin key = version byte + nonce + AES-256-GCM under HMAC-SHA-256(secret, `tamal/pin-key-seal/v1`), tenant id + staff id as associated data (61 bytes). Neither key is ever logged.
- Links: `apps/api/src/mermia_api/server_secret.py`, `docs/tamal/02-data-model.md` section 3.6, issues #141, #157, #295.

### 2026-12-07 · Device tokens have one shape, checked before the database

- Status: active
- Recorded by: PR #307, author campolloram (Guillermo's agent), merged by campolloram as 6d8a39f; reviewed by a skeptic agent and a security agent, rounds 1 and 2 (round 1: skeptic SHIP once the pre-PR steps were done, security SHIP with one condition (F1, the unauthenticated connections, fixed in round 2); round 2: both SHIP, no blocker, four minors tracked in TM-161 follow-ups); no review by Arturo (p0sin) yet
- Why: the contract and the data model say only "32 random bytes"; a check of the shape lets the server refuse junk without a database connection (security review of this PR, F1, F2).
- What it means: the server issues `tamal_device_` + 43 base64url characters (32 random bytes, `new_device_token()`); any other bearer is `401 unauthenticated` with no connection opened, and the push checks it before reading its body. The contract is unchanged (`PairResponse.device_token` stays a string); the mock's `mock-device.<id>` tokens only work against the mock. The seeded demo devices have tokens of this shape derived from their key, so anyone with the repository knows them: never load `supabase/seed.sql` into a hosted database.
- Links: `apps/api/src/mermia_api/v1/pos_device.py`, `packages/fixtures/src/mermia_fixtures/seed_tamal.py`, `docs/tamal/02-data-model.md` section 3.6.

### 2026-12-02 · Two ways to log in: an account, or a PIN on a paired device

- Status: active
- Decided by: both (T7 accepted in #119)
- Why: owners, admins and managers see money and change settings, so they use their own account. Cashiers, waiters and kitchen have no email and share a tablet; a PIN is how restaurants already work.
- What it means: a manager pairs a device once with a short code; the device gets a token that only works for its location. PIN login must work offline, so the snapshot carries a salted slow hash (PBKDF2-SHA256) of each PIN, never the PIN. The PIN is an identity check inside a trusted room; the device token protects the data. A stolen device is un-paired from the admin screen. Void, discount and reopen record who did them and who authorized them with a manager PIN. Finance tables are never readable by PIN.
- Links: `docs/tamal/01-architecture.md` T7, `docs/tamal/03-api-contract.md` sections 5.7 and 5.8, issue #119, PR #279 (finance never by PIN).

### 2026-12-02 · Pairing code: six digits, ten minutes, one device

- Status: active
- Decided by: both (contract v0.4)
- Why: the code is the credential; neither pairing call takes a login. A lost answer is retried with the same `device_id` until the code expires.
- What it means: `POST /v1/devices/pairing-codes`, `.../lookup` (spends nothing), `POST /v1/devices/pair`. Another `device_id` with the same code gets `409 pairing_code_used`.
- Links: `docs/tamal/03-api-contract.md` section 5.8, PR #278.
