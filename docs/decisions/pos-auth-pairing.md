# POS auth and pairing

Owner: Guillermo (POS, `/v1/pos/*`, device pairing and PIN login). Rules: `docs/tamal/01-architecture.md` T7, `docs/tamal/03-api-contract.md` sections 5.7 and 5.8.

## Now

Status (2026-12-07): six-digit code pairing is in contract 5.8; PR #263 is open (approved by p0sin); the pairing method and the dated-price start are undecided.

- 2026-12-07: on main: the contract for pairing and PIN proof (v0.4, #278) and the required device and proof keys on push (#283).
- 2026-12-07: in progress (Guillermo): PR #263 (TM-141, pairing and PIN login in the app, with `docs/tamal/08-pairing-and-login.md`) is open. It lists 13 gaps in the contract, among them (written against contract v0.3, recheck against v0.4, which has `409 pairing_code_used` and a 404/410/422/429 table in section 5.8): no error for a wrong, expired or used code; no "this device was un-paired" answer; the verifier does not say how many digits a PIN has.
- Waiting on: issue #274 (pairing must refuse a device id already paired elsewhere), #272 (global cap lets anyone block pairing), #157 (staff API with PINs), #140 (account login).

## Open questions

### 2026-12-07 · How does a tablet pair?

- Options: `qrcode`, `longcode`, `shortcode`. They come from ERMO in chat; no issue or doc lists them yet (to do: file an issue and link it here). No recommendation is recorded. Today the contract has a six-digit code good for 10 minutes and one device. Decides: ERMO. Related: PR #263, contract section 5.8.

### 2026-12-05 · When does a dated price start?

- Options: the business day at the 05:00 cutoff, or local midnight (what #297 does today). Orders use the 05:00 cutoff, so the two boundaries differ between midnight and 05:00. PR #297 only says ERMO is deciding; it recommends nothing. Decides: ERMO. Discussed: "Open question" in PR #297 (merged with midnight). Affects `pos-sync.md`.

### 2026-12-01 · PR #263's four confirmations

- For both founders: lock after 3 minutes idle and 60 seconds out of sight; five wrong PINs lock the person, not the whole tablet; an installed app opens on the pairing screen and a browser on the account sign-in; the diagnostics screen sits behind a PIN on a paired device. Decides: both. Discussed: PR #263, still open (p0sin approved it).

## Decisions

### 2026-12-02 · Two ways to log in: an account, or a PIN on a paired device

- Status: active
- Decided by: both (T7 accepted in #119)
- Why: owners, admins and managers see money and change settings, so they use their own account. Cashiers, waiters and kitchen have no email and share a tablet; a PIN is how restaurants already work.
- What it means: a manager pairs a device once with a short code; the device gets a token that only works for its location. PIN login must work offline, so the snapshot carries a salted slow hash (PBKDF2-SHA256) of each PIN, never the PIN. The PIN is an identity check inside a trusted room; the device token protects the data. A stolen device is un-paired from the admin screen. Void, discount and reopen record who did them and who authorized them with a manager PIN. Finance tables are never readable by PIN.
- Links: `docs/tamal/01-architecture.md` T7, `docs/tamal/03-api-contract.md` sections 5.7 and 5.8, issue #119, PR #279 (finance never by PIN).

### 2026-12-02 · Pairing code: six digits, ten minutes, one device

- Status: active (the open question "How does a tablet pair?" may replace it)
- Decided by: both (contract v0.4)
- Why: the code is the credential; neither pairing call takes a login. A lost answer is retried with the same `device_id` until the code expires.
- What it means: `POST /v1/devices/pairing-codes`, `.../lookup` (spends nothing), `POST /v1/devices/pair`. Another `device_id` with the same code gets `409 pairing_code_used`.
- Links: `docs/tamal/03-api-contract.md` section 5.8, PR #278.
