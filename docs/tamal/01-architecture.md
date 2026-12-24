# 01 - Tamal architecture decisions

Date: 2026-11-30. Both devs accepted every decision below on 2026-12-02 (#119, "Approve the
architecture decisions"). T3 is accepted on one condition: the mid-range Android tablet check
(H2) must pass; if it fails, T3 is reopened.
`docs/kickoff/09-architecture.md` still describes the database conventions; where the two
disagree about the product, this file wins.

| # | Decision | Status |
|---|---|---|
| T1 | Keep this repo and its history; rename it to `tamal` | accepted |
| T2 | One app with role-based modules, not a POS app and an ERP app | accepted |
| T3 | Client: one React + TypeScript codebase, wrapped with Capacitor (phones, tablets) and Tauri (desktop) | accepted if the Android tablet check (H2) passes; reopened if it fails |
| T4 | Backend: keep FastAPI + Supabase Postgres with row-level security | accepted |
| T5 | The contract is code: Pydantic models, exported as OpenAPI, served by a mock | accepted |
| T6 | The POS is offline-first and syncs whole documents that merge by id | accepted |
| T7 | Two ways to log in: an account, or a PIN on a paired device | accepted |
| T8 | Money is integer centavos, prices include IVA, one totals engine | accepted |
| T9 | Live orders have their own tables; closed sales feed the existing fact tables. Stock is a ledger | accepted |
| T10 | AI helps capture and explains; it never produces a number | accepted |

## T1. Keep this repo and its history; rename it to `tamal`

The question was: new repo, or rename this one and delete the files?

**Neither delete nor start over.** The existing schema was designed for "our own POS writes
to the same tables" (ticket-level sales, ids a device can generate, multi-location from day
one). The costing engine, the CFDI parser and the row-level security tests are exactly what
the ERP needs, and they are tested. Deleting them means writing them again.

- Rename the repo to `tamal`. GitHub redirects the old URLs; issues and pull requests stay.
- Park what the new product does not use (the WhatsApp agent, the eval harness).
- When the final name and domain are chosen, create a real GitHub **organization** and
  transfer the repo. Today it lives under a personal-type account, so neither dev's own
  login can rename it, change settings or delete issues.
- The repo is public. Decide on purpose whether it stays that way.

Cost of this choice: old issues and pull requests remain in the history (closed and labelled
`legacy-mermia`), and issue numbers continue from 118 instead of starting at 1.

## T2. One app with role-based modules

One codebase, one login, one release. What you see depends on your permissions: a waiter sees
the POS; an owner sees the POS, the ERP and the admin screens.

Why not two apps:

- Two apps means two logins, two design systems, two sync layers and eight store listings
  for two developers.
- The interesting features cross the line: waste is recorded from the POS, a cash-out is an
  expense, the owner opens a ticket from a profit report.
- An owner on a phone wants both.

How the POS stays fast: modules are loaded lazily, and a paired POS device starts straight in
the POS module ("POS mode", T7). If the POS ever needs to ship separately, the modules are
already separate.

Name and identifiers: the product ships as **Tamal** on the domain `tamal.app`. The store
bundle id, the same on iOS and Android, is **`app.tamal`**. It cannot change once the app is in
the stores.

## T3. Client stack (decided by a spike)

Requirement: installable on iOS, Android, macOS and Windows, usable in a browser, and "if the
main device fails, any phone continues and syncs later".

**Decision:** one React + TypeScript web app (Vite), packaged with **Capacitor** for iOS and
Android and with **Tauri** for macOS and Windows, and also deployed as a web app. The spike
(#138) kept the proposal. The full reasoning, the evidence, the install plan and the JS
conventions are in the client-stack doc (`04-client-stack.md`, proposed). The proof code is not
on `main`; that doc says where it is.

| Option | For | Against |
|---|---|---|
| React web app + Capacitor + Tauri (chosen) | One UI codebase for five targets, including the browser the meeting asked for. Data-heavy ERP screens (tables, charts) are easiest in web tech. Types generated from the contract. Printing and offline SQLite proven on every target with little native code. | Two thin native shells from two mid-sized projects. The UI runs in a webview: how it feels on a cheap Android tablet is not measured yet. |
| Flutter (runner-up) | One framework from Google for every target, its own renderer, sockets built in. Strong for a touch POS. | A new language for the team; the browser is its weakest target, which hurts the ERP. |
| React Native with Expo | Native feel on phones. | No supported macOS or Windows target in the current Expo SDK; the browser needs a second renderer. |
| Capacitor + Electron | Electron is better backed than Tauri and needs no Rust. | The Capacitor Electron platform is abandoned; Electron as a plain desktop shell is the fallback if Tauri disappoints. |

What the spike proved (2026-12-01): the proof app (in PR #245, not on `main`) fetches the snapshot, stores
it in SQLite, shows it again with the API off and sends ESC/POS bytes to TCP port 9100. This
ran end to end on Windows and macOS (hosted CI runners) and in the iOS simulator; the web
build was checked in a browser (it cannot print, by design of the web); Android builds and its
socket code is unit-tested, but the app was not run on Android.

What it changed inside the proposal:

- Printing is our own native code (a Capacitor printer plugin and a Tauri native module, both in the proof), not a
  community plugin.
- The local database is one interface (`LocalDb`) with a driver per shell: native SQLite on
  phones and desktop, SQLite WebAssembly in the browser.
- The MVP prints on **network** printers only. USB and Bluetooth are per-platform work, later.

**Still open: real hardware.** No physical tablet or printer was used. The original bar of this
decision (an iPad, an Android tablet and a Windows laptop printing on a real printer, and a
menu that feels instant) is the checklist in section 9 of the client-stack doc. If the mid-range
Android tablet check (H2) fails, this decision is reopened before the app shell grows.

**Minimum webview (proposed, 2026-12-20, #1155).** The POS screens use the CSS `:has()` selector
(pay sheet, order screens, menu editor), which needs Android System WebView / Chrome 105 or newer
(Safari 15.4 on Apple devices). Until now this file named no minimum. The proposed floor for the
H2 check and for the start-up webview check of the client-stack doc is **Chrome 105**. **That
check is not built yet** (#1207): until it is, a tablet with an older webview (for example one
without Google Play) loses the `:has()` rules, which are layout rules in `orderTablet.css` and
`pay.css`, and screens can look wrong.

Nothing in the contract depends on this choice.

## T4. Backend: FastAPI + Supabase Postgres

Keep what exists: one always-on FastAPI service, Supabase for Postgres, Auth and Storage,
row-level security on every table, pgTAP tests. The API is new: REST under `/v1`, described by
the contract (T5). Heavy computation (costing, income statement, variance) stays in SQL
functions, in centavos; Python orchestrates.

The app never talks to the database directly. Everything goes through the API, so there is one
place for permissions, auditing and the money rules.

## T5. The contract is code

`packages/api-contracts` (`tamal_contracts`) holds the request and response models.
`apps/mock-api` declares every endpoint and answers with the demo restaurant. The OpenAPI file
it exports (`packages/api-contracts/openapi/tamal.v1.json`) is the contract of record: a test
fails when it is stale, and TypeScript types are generated from it.

- The frontend builds against the mock from day one.
- The backend implements the same routes; a conformance test compares the real API with the file.
- A change to the contract needs both devs' approval (CODEOWNERS).

Details: `03-api-contract.md`.

## T6. Offline-first POS

A POS that stops when the wifi does is not a POS. The device reads and writes a local database
and syncs in the background.

- **Ids come from the device** (UUIDv7), so nothing waits for the server.
- **The device pushes whole documents** (an order with its lines, checks, payments and trail),
  not a log of operations.
- **The server merges by id**: lines, payments and events are only ever added; a void or a
  reversal is a new fact on the old one; status only moves forward. Pushing twice is harmless.
- **The server never refuses a sale that already happened.** If something looks wrong (totals
  that disagree, an unknown item, a missing permission) it stores the document and flags it
  for a manager.
- **Fallback device:** any phone paired to the location takes a snapshot and continues. Open
  orders that had synced are there; orders that were only on the dead device arrive when it
  comes back.

The ERP is online-only in the MVP, except the inventory count screen, which must survive bad
wifi in a walk-in fridge.

What this does not give you: two devices that are both offline do not see each other's orders
until one of them reaches the server. A local-network relay is a later decision.

## T7. Two ways to log in

| Who | How | Why |
|---|---|---|
| Owner, admin, manager | Their own account (Supabase Auth) | They see money and change settings. |
| Cashier, waiter, kitchen | A 4 to 6 digit PIN on a device a manager paired | They have no email and share a tablet. It is how restaurants already work. |

A manager pairs a device once: it scans a QR on the manager's phone and gets a token that only
works for its location. PIN login must work offline, so the snapshot carries a salted, slow hash of each
PIN (PBKDF2-SHA256), never the PIN.

Known weakness: a 4-digit PIN can be brute-forced by someone who extracts the snapshot from a
device. The PIN is an identity check inside a trusted room, not a secret that protects the
data: the device token is. A stolen device is un-paired from the admin screen. Sensitive
actions (void, discount, reopen) are recorded with who did them and who authorized them, which
is the real control.

## T8. Money

- Integer centavos everywhere. No floats, anywhere, ever.
- Menu prices include IVA.
- One written algorithm for totals (`tamal_contracts.money`), implemented on the server and in
  the client, with shared test cases (`packages/api-contracts/vectors/totals.json`).
- A split check always adds up to the order: leftover centavos go to the first checks.

Owners told us their current POS does not close to the centavo with tips and split checks.
This is where Tamal must be boringly exact. Rules: `03-api-contract.md` section 4.

## T9. Data: live orders, facts and the ledger

- **Live orders** are mutable, merge-friendly documents in new `pos_*` tables.
- **Closed sales** are projected into the existing fact tables (`sale_ticket`, `sale_line`,
  `payment`) through the source kind that already exists for our own POS, so the costing
  engine and the metrics already written keep working unchanged.
- **Stock is an append-only ledger** (`stock_movement`). Stock on hand is its sum. A sale, a
  purchase, production, waste and a count each add rows; a mistake is fixed with another row.
  Only what a row was worth can be corrected in place, when its price is taken back (TM-1470).
  The ledger can always explain itself, which is what makes "theoretical versus real" credible.
- Multi-location from the start: every operational row carries `location_id`.

Tables: `02-data-model.md`.

## T10. AI helps; it never produces a number

- In the MVP the model does one job: read a photo of a supplier note into a **draft** purchase
  that a person confirms. Capped per plan and metered, because it is the only variable cost.
- Alerts are rules in code. The daily summary is assembled from the database.
- When recommendations arrive (v1.1), every figure still comes from the database, and every
  change goes through the existing propose-and-approve flow.
