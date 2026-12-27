# tamal-mock-api

Every endpoint of the Tamal contract, answered with the demo restaurant ("Taquería El Güero",
one location, an ordinary Tuesday). Build the app against this until the real API exists.

```bash
TAMAL_ENV=development uv run uvicorn tamal_mock_api.app:app --port 8600 --reload
open http://127.0.0.1:8600/docs
```

It refuses to start unless `TAMAL_ENV=development`: its device tokens, pairing codes and
signing secret are fixed and public, so it must never be deployed.

Started like that, the demo's orders are recent (#1137): the open table (Mesa 4) was opened 25
minutes ago and everything else keeps its distance from it. `TAMAL_MOCK_DEMO_CLOCK=fixed` keeps the
demo's own fixed day (the browser suite and the unit tests do).

What it does:

- **Answers from the demo restaurant** (`mermia_fixtures.demo`, built from the fixture in
  `mermia_fixtures.tamal`; `supabase db reset` seeds the same restaurant, TM-124). Every example
  is built from the contract models, so an example that breaks the contract fails at import. Order amounts come from the money rules.
- **Pick a role with the token.** `Authorization: Bearer mock-waiter` (or `mock-owner`,
  `mock-manager`, `mock-cashier`, `mock-kitchen`) changes what `GET /v1/me` returns;
  `mock-manager-unlinked` is a manager whose account has no PIN linked yet (`staff_id` null).
  No token means owner. No permission is actually checked.
- **Pairs devices for real** (contract section 5.8). A QR from `POST
  /v1/devices/pairing-codes` (a `tamal_pair_` token in `qr_text`, named for one device) lives 5
  minutes and pairs one device; the lookup shows what it is for; the same device may ask
  again with the same `retry_secret` (another secret is `409 pairing_code_used`); a wrong, an
  expired and a used code each have their error, and a device id paired to another location,
  or still paired here, gets `409 device_id_taken`; 5 unknown codes in 10 minutes answer `429` with
  `Retry-After`. `DELETE /v1/devices/{id}` un-pairs: that device's token then answers `401
  device_revoked`. Four tokens always answer the same (the QR text is
  `https://tamal.app/p#` + the token):
  - `tamal_pair_demo-always-pairs__________________________` pairs any device, one still
    paired included;
  - `tamal_pair_demo-always-expired________________________` is expired;
  - `tamal_pair_demo-always-used___________________________` was used;
  - `tamal_pair_demo-always-taken__________________________` answers `device_id_taken`.

  A paired device's token is `mock-device.<device id>`.
- **Checks who did what, for a device it paired** (section 5.7). The snapshot's PIN verifiers
  are made with the key that device got when it was paired. A push from it is checked: work
  with no PIN session behind it, or an authorization with no proof, is stored and flagged
  `identity_unverified`. `POST /v1/pos/sessions` trades a PIN session for a token
  (`mock-staff.<session id>`, 10 minutes) that `GET /v1/me` answers for. **A call to
  `/v1/pos/*` with no token is the demo device**: its verifier key is public
  (`devices.DEMO_VERIFIER_KEY`) and it is taken at its word, so an app with no pairing yet
  still works.
- **A push is as strict as the contract says**: over 1 MiB answers `413`; an
  `Idempotency-Key` replays the first answer for the same documents and answers `409` for
  others; an app below `min_app_version` (header `X-Tamal-App-Version`) gets `426` from the
  snapshot and the pull, never from the push.
- **Remembers what POS devices push.** `POST /v1/pos/sync/push` stores orders, shifts and cash
  movements in memory; the pull and the snapshot return them. A push is merged with the real
  rules (`packages/pos-core`, section 5 of the contract), so two devices on one order get the
  same conflicts and flags as in production. It knows the demo's menu and staff, so an
  unknown item or a void without permission is flagged; it does not check the business date.
  Restart to reset.
- **Serves example held sales and the Tamal start date** (section 5.9). `GET /v1/sales/review`
  lists five example rows of the demo location (a sale held for 1 centavo paid over its total,
  a paid order the demo manager merged away, its emptied twin to acknowledge, a sale held
  because no PIN proved who changed it, payments that do not add up) and a held cash shift;
  clearing or acknowledging one with the `change_seq` it shows removes it until a restart, any
  other `change_seq` answers `409 version_conflict`. The start date begins unset (`not_set`,
  with the warning); `PUT /v1/sales/cutovers/{location_id}` refuses a date on or before
  `sr_sales_until` and a move that hands a held example's day back to Soft Restaurant. These
  routes do check the role, as the real API ships it (`ownerdate`, ERMO's decision of
  2026-12-08, #346): `mock-support` reads
  but gets `403 role_not_allowed` on a write, a PIN session gets `403 forbidden`, and a role
  without `reports.read` gets `403 forbidden`. `mock-manager` may not set the date
  (`403 role_not_allowed`) and gets `403 cannot_clear_own_hold` on the order she merged and on
  the one no PIN proved; `mock-manager-unlinked` gets it on every hold. Clearing the held
  shift with the float and count it lists as standing needs no `reason` (v0.12, #368).
- **Hides the storeroom's money from a role without `costing.read`** (v0.27, #564). As
  `mock-kitchen`, `mock-cashier` or `mock-waiter` (or their PIN session), ingredients, stock,
  waste, production and the count list answer every cost as null and a production batch's
  `consumed` as `[]`; the quantities stay. Like most of its routes, it does not refuse a call
  without the permission, so the `costing.read` routes (the ledger, recipes, a count's
  variance) answer anyone; read `x-permission` for who may call them. A user token it did
  not issue (not `mock-<role>`, not a PIN session's) is the owner, and sees the costs.
- **Remembers a changed menu item, location and settings.** `PATCH /v1/menu/items/{id}` (a new
  price, `is_available` false), `PATCH /v1/locations/{id}` (the receipt header, the day
  cutoff) and `PATCH /v1/settings` are kept, and every POS device gets them in its next pull:
  change a price in `/docs` and watch it arrive on a tablet.
- **Remembers the people Personal adds** (#1764, "personal-al-momento"). A person made with
  `POST /v1/staff` is kept with their PIN, and so is a later edit, a new PIN
  (`PUT /v1/staff/{id}/pin`) or `DELETE` (dado de baja). Each change reaches every tablet with
  its next pull (`staff`: a member with a verifier made for that tablet, anyone else as a
  deleted id), the snapshot lists them, and a person given up gets no PIN-session token and
  their old token answers `401` at once. The demo's four are fixed: a change to one of them is
  echoed, never kept. People live in the caller's `X-Mock-Scope` (a browser test's own; no
  header is the shared team), and so do the tablets that see them. #1768: the team of the
  scope also decides who may mark a dish agotado and who may authorize a QR refund, "Ventas de
  hoy" names everyone ever added, and the mock keeps at most 1,000 scopes (a new one drops the
  scope that added a person least recently; the shared team with no header is never dropped).
- **Keeps one sequence of changes.** A cursor is a place in it. A pull answers what changed
  after the cursor, oldest first, in pages of `limit`, and the cursor of the last thing it
  sent; a push answers no cursor. A cursor from before a restart of the mock answers
  `reset_required`, and the device takes a snapshot again.
- **Works a shift report out** from the documents it holds (`GET /v1/shifts/{id}`) with the
  real server's sum (`tamal_pos_core.shift_report`: since v0.9 a sale counts in the shift of
  its closing payment, contract section 5.5; since v0.10 decided when the order first ends,
  with what changed after a shift's close in `after_close`; since v0.12 each list of the
  report holds at most 50 rows and counts the rest in `*_omitted`, and since v0.26
  `GET /v1/shifts/{id}/stray-payments` pages every stray payment with
  `tamal_pos_core.strays.stray_payments_page`; since v0.17 a closed shift
  lists in `moved_sales` the sales that moved after its count, by when the mock first stored
  each payment, order event, shift and close, on its own clock), and puts what an open shift is
  made of in the snapshot, with the closed shifts its orders' payments name
  (`payment_shifts`, v0.10), so a device that starts in the middle of a shift expects the same
  cash and lists no false stray.
- **Forgets everything else.** A create echoes what it would have saved; any other update
  returns the demo row with your change applied.

Demo PINs (mock only): Marisol 1111 (manager), Beto 2222 (cashier), Ana 3333 (waiter),
Chuy 4444 (kitchen). The snapshot carries their verifiers (`tamal_contracts.pin`), so offline
PIN login can be developed against it.

The awkward cases are in the data on purpose: a line voided after the kitchen made it, a
$1,000.00 order split in three (333.34 + 333.33 + 333.33) and paid with cash, card and
transfer plus tips, a cash-out typed with an extra zero and its correction, an ingredient with
negative stock, a count that is 2 kg short, a CFDI purchase with a line nobody recognizes, and
two dishes with no recipe.

This app is also where the OpenAPI file comes from:
`uv run python -m tamal_mock_api.export_openapi`.
