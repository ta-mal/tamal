# POS auth and pairing

Owner: Guillermo (POS, `/v1/pos/*`, device pairing and PIN login). Rules: `docs/tamal/01-architecture.md` T7, `docs/tamal/03-api-contract.md` sections 5.7 and 5.8.

## Now

- 2026-12-14: on main with the TM-140 PR (#140, no contract change, no migration, proposed): the manager's own account stays signed in across restarts (refresh token only, 12 hours idle), and an account with several locations picks the one it works on (see the entry "Owner and manager login" at the end). Remains of #140: the native shells' Keychain/Keystore store (#137).
- 2026-12-14: on main with the TM-319 PR (#319, contract v0.44.0, no migration, proposed): a register with no camera pairs with a typed code the manager's phone shows (see the entry "A register with no camera pairs with a typed code from the manager's phone").
- 2026-12-15: on main with the TM-843 PR (#843, no contract change, no migration, proposed): wrong pairing codes count per IPv6 /48 (entry "Wrong pairing codes count per IPv6 /48"); which device paired with a code: #947.
- 2026-12-15: on main with the TM-949 PR (#949, no contract change, migration `20261219100000_pairing_budget_per_caller.sql`, proposed): wrong pairing codes have a budget per caller (5) and a ceiling per IPv6 /48 (50), and a pairing no longer clears the /48's count (entry "Wrong pairing codes: a budget per /64 and a ceiling per /48").
- 2026-12-15: on main with the TM-958 PR (#958, no contract change, no migration, proposed): pairing requests have a budget per caller (20 a minute per IPv4 address or IPv6 /64) and a ceiling per IPv6 /48 (40 a minute); one at a time per /48 is unchanged (entry "Pairing requests: a budget per /64 and a ceiling per /48").
- 2026-12-15: on main with the TM-947 PR (#947, no contract change, no migration, proposed): the manager's list of tablets shows the hour each device paired and the kind and app version it says it is, so a device that won a guess of a typed code can be told by the hour (entry "The manager's list says what kind of device paired, and when").
- 2026-12-17: on main with the TM-583 PR (#583, no contract change, no migration, proposed): unknown device tokens (and unknown PIN session tokens) have a total of 40 lookups a minute per IPv6 /48 on top of 20 per /64 (entry "Unknown tokens: a total per IPv6 /48").

Status (2026-12-13): the tablet's web app pairs with the manager's QR and opens with a staff PIN against the real API (PR #617, `apps/app`, replaces PR #263); the manager lists the paired tablets and un-pairs one (#159's device screens, see "The manager's list of tablets and un-pairing"); renaming a device is a nice-to-have contract change (#325); the dated-price start is undecided.

- 2026-12-12: on main with PR #617 (TM-141, no contract change, no migration): `apps/app`, a web build (Vite + React). The tablet scans the QR or opens its `/p#<code>` link, pairs (retry secret, a new id on `409 device_id_taken`, waits as `Retry-After` says), keeps its token sealed in IndexedDB, checks PINs offline (contract 5.7), asks `POST /v1/pos/sessions` for the back-office token, and shows "Un gerente desvinculó esta tablet" on `401 device_revoked`. The manager's `/gerente` makes the QR; the sign-in is a stand-in until #140. Tested against the mock in CI (Chromium and Firefox) and by hand against the real API on a local stack. Follow-ups: #618 (hosting: same origin or CORS), #621 (a way to the settings from the pairing screen; built in the TM-621 PR, see "The way to the restaurant settings"), #624 (a new QR cancels the old one). See "The tablet's first web client" below.

- 2026-12-07: on main: the contract for pairing and PIN proof (v0.4, #278) and the required device and proof keys on push (#283).
- 2026-12-07: on main with #307: the server secret (`mermia_api.server_secret`: verifier keys, sealed pin keys, the real proof keys) and the device session of `/v1/pos/*` (token hash lookup, `401 device_revoked`, tenant and location from the device row). Pairing will issue tokens with `new_device_token()` and answer `verifier_key(...)`; #157 seals PINs with `seal_pin_key`. Deploy needs `TAMAL_SERVER_SECRET_V1` in the host's secret store.
- 2026-12-07: in progress (Guillermo): PR #263 (TM-141, pairing and PIN login in the app, with `docs/tamal/08-pairing-and-login.md`) is open. It lists 13 gaps in the contract, among them (written against contract v0.3, recheck against v0.4, which has `409 pairing_code_used` and a 404/410/422/429 table in section 5.8): no error for a wrong, expired or used code; no "this device was un-paired" answer; the verifier does not say how many digits a PIN has.
- 2026-12-08: on main with #315 (TM-272, `20261208120000_pairing_pin_hardening.sql`): the database half of #272, #273 and #274 (see the 2026-12-08 entries below and `data-model.md`). No route calls it yet.
- 2026-12-08: on main with the TM-141 contract PR (branch `TM-141-qr-pairing-contract`): contract v0.5, pairing by QR (models, mock, OpenAPI, TS client, contract 5.8, data-model text). The code is a `tamal_pair_` token, the QR text is `https://tamal.app/p#<code>`, the device is named on the phone, `409 device_id_taken` is new, a QR lives 5 minutes. The mock's fixed demo tokens are in `apps/mock-api/README.md`. A contract change, merged under ERMO's proposed rule (`process.md`); Arturo (p0sin) requested as reviewer.
- 2026-12-08: on main with the TM-141 endpoints PR (branch `TM-141-qr-pairing-endpoints`, migration `20261208140000_qr_pairing.sql`, pgTAP `49_qr_pairing.test.sql`): `POST /v1/devices/pairing-codes` (account session, `devices.manage`, a location in scope), `POST /v1/devices/pairing-codes/lookup` and `POST /v1/devices/pair` (no login) in `apps/api/src/mermia_api/v1/devices.py`. The code is stored as its SHA-256 with `device_name`; tenant and location come from the code's row; `pairing_wait` (#272) counts only unknown codes, logged as `pairing.code_unknown` with the keyed address and never the token; a moved tablet, or a fresh QR naming a device still paired, gets `409 device_id_taken` (#274); old codes are kept a day, so an old QR is `410`/`409` and never counted; no server secret, no pairing (part of #295). A test compares the real answers with the mock's. See the 2026-12-08 entries below.
- 2026-12-08: on main with the TM-159 device admin PR (branch `TM-159-device-admin`, migration `20261208160000_device_admin.sql`, pgTAP `51_device_admin.test.sql`): `GET /v1/devices` and `DELETE /v1/devices/{id}` in `apps/api/src/mermia_api/v1/device_admin.py`, the API half of #159 (the manager's phone screens are parked with the client work). A lost or stolen tablet is now un-paired from the API: its token answers `401 device_revoked` on every `/v1/pos` route from the next request. See the 2026-12-08 entry "Un-pairing a device: who, what it ends, and a push in flight" below.
- 2026-12-07: on main with the push resilience PR (branch `TM-294-push-resilience`, #327): a tablet runs one push at a time, so an un-pairing waits for one push at most. See "A tablet runs one push at a time" below.
- 2026-12-10: on main with the TM-513 PR (issue #513, migration `20261211230000_rename_device.sql`, pgTAP `60_rename_device.test.sql`): the real `PATCH /v1/devices/{id}` (see the entry "The real rename route" below).
- 2026-12-13: on main with the TM-635 PR (issue #635, no migration, no contract change): a device's token on `/v1/pos/*` sets `pos_device.last_seen_at` at most once a minute, so `GET /v1/devices` and the manager's "Se conectó hace …" line work against the real API. See "A tablet's last connection is recorded once a minute" below.
- 2026-12-13: on main with the TM-653 PR (issue #653, contract v0.31.0, migration `20261214220000_device_pairing_code_id.sql`, pgTAP `99_device_pairing_code_id.test.sql`): the manager's QR closes only for the tablet paired with that QR's own id, and the tablet list asks for active tablets only.
- 2026-12-13: on main with the TM-678 PR (issue #678, contract v0.32.1 text only, migration `20261215100000_pair_device_current_code.sql`): the QR closes when its tablet is anywhere in the list; an older code no longer swaps the token of a tablet paired again with another; the rename's QR id read names the caller's tenant. See "Pairing QR leftovers of #677" below.
- 2026-12-14: on main with the TM-727 reopen PR (part of #727, no contract change, no migration): a closed check of the last 12 hours is found on the floor and reopened with a manager's PIN and a reason; "Cerrar de nuevo" closes it again; the kitchen-failed alert no longer waits for the receipt. Still open on #727: `print_failed` events, reprint a closed check's receipt from the floor. See "Reopening a closed check" below.
- Before go-live (Guillermo): the web build hosted where it reaches the API (#618); the review leftovers of #627 are done (items 8 to 11 in PR #661, items 1 to 7 in the second TM-627 PR; contract v0.30.4 text only).
- Deploy blocked on #151: the pairing endpoints must not be deployed until uvicorn runs with proxy headers and `--forwarded-allow-ips` limited to Render's proxy (never `*`). Until then every tablet shares the proxy's address, so five wrong codes from anyone hold back every restaurant's pairing for up to 10 minutes.
- 2026-12-08: on main with the TM-321 contract PR (branch `TM-321-pairing-contract-cleanup`, migration `20261208233000_pairing_retry_proof.sql`): contract v0.7. #321 (`PairRequest.retry_secret`; a repeat with another secret is `409 pairing_code_used`; `device_id_taken` wording), #322 (section 8 says pairing is built, only `POST /v1/pos/sessions` is not), #323 (`app_version` not blank and at most 64, `device_name` not blank, in the models). See "A repeated pairing proves it is the first device: contract v0.7" below. Arturo (p0sin) requested as reviewer.
- 2026-12-11: on main with the TM-335 PR (issue #335, no migration): tokens the server does not know are limited by the caller's address on `/v1/pos/*` (20 a minute, then `429` + `Retry-After` before a connection); a paired tablet is not held back. Spread attacks and the Cloudflare address check: #583. See "Unknown device tokens are limited by address; paired tablets are not held back" below.
- 2026-12-11: on main with the TM-590 PR (issue #590, contract v0.28.2 text only, migration `20261212235500_pin_session_reads_settings.sql`): the real `POST /v1/pos/sessions` gives a PIN session a token of 10 minutes for the back office, and the `userAuth` routes take it (`GET /v1/me` answers `session: "pin"`); a PIN session token reads only. Open: #593 (which writes, the permission list, old token rows). See "A PIN session gets a back-office token that reads" below.
- 2026-12-11: on main with the TM-583 PR (issue #583, no migration, no contract change): the address limits (pairing and unknown tokens) count a caller under the address Render's and Cloudflare's hops report, so a Cloudflare Worker cannot choose it; unknown tokens share 3 of the 10 POS connections whatever their address; pairing counts IPv6 per /64. Still open on #583: a staging check that Render passes `CF-Connecting-IP` on and that its ingress takes nothing from Cloudflare addresses outside Cloudflare's proxy (ERMO). Next: #594 (a pairing flood from many addresses). See "The counted address is the hops' word; unknown tokens share a few connections" below.
- 2026-12-11: on main with the TM-594 PR (issue #594, no migration, no contract change, no `render.yaml` change): the two pairing routes without login (lookup, pair) share 2 of the 10 POS connections whatever the address; past that, `503` with `Retry-After` before a connection opens. With the unknown tokens' 3, known tablets keep at least 5. See "Pairing shares a few connections too" below.
- 2026-12-11: on main with the TM-598 PR (issues #598 and #599, no migration, no contract change, no `render.yaml` change): one pairing request at a time per address (`429` + `Retry-After` before the share), repeats of one pairing keep only the device's newest token as known, and the re-count after a first pairing takes a connection of the pairing share. Next: #603 (two addresses still hold the share). See "One pairing request at a time per address; repeats keep one token" below.
- 2026-12-12: on main with the TM-593 PR (issue #593, contract v0.29.0, migration `20261214130000_pin_change_ends_tokens.sql`): a PIN session still only reads and its permission list leaves out the back-office writes; the mock refuses those writes; a PIN set again or cleared ends that person's tokens; the hourly job deletes old token rows; a POS connection dropped mid-request is `503`. See "A PIN session still only reads, and its list says so" below.
- 2026-12-13: on main with the TM-643 PR (issue #643, contract v0.30.0, migration `20261214190000_pin_session_no_costing.sql`): a PIN session reads no dish cost, margin, recipe, price or stock ledger; the manager's own account still does. See "A PIN session reads no dish cost or margin" below.
- 2026-12-13: on main with the TM-648 PR (issue #648, contract v0.32.0, migration `20261214230000_pin_session_no_purchasing.sql`): a PIN session reads no purchase or purchase price either, a tablet's snapshot lists each person with what a PIN session holds, and a refused read RPC names the PIN session instead of the role. Next: #659 (a count's expected cost, food cost in metrics and alerts, before their real routes). See "A PIN session reads no purchase price either" below.
- 2026-12-13: on main with the TM-659 PR (issue #659, contract v0.33.0, text only, migration `20261215110000_pin_session_no_count_or_alert_cost.sql`): the database keeps a count's expected cost and every alert with money (all but `low_stock`) from a PIN session; pending changes and the audit log were already out of its reach (class F). #659 stays open, with the reason in a comment there, for the food cost in `daily_location_metrics`, which nothing writes or reads yet. See "A PIN session reads no count cost or cost alert in the database either" below.
- 2026-12-12: on main with the TM-603 PR (issue #603, no migration, no contract change, no `render.yaml` change): the pairing routes count a caller per network (an IPv4 address, an IPv6 /48) for one request at a time, and give each network 20 pairing requests a minute (`429` + `Retry-After` past it, before the share), so two addresses no longer hold the pairing share. See "Pairing counts per network, with a budget a minute" below.
- Waiting on: #140 (account login), #151 (above), and the rest of #295. #157 (staff API with PINs) is done in PR #557: it calls `app.set_pin_lookups` and `app.reactivate_staff` with the session's user, commits right after `pin_taken` or `wait`, and inserts `staff_location` without `pin_lookup`.

## Open questions

### 2026-12-08 · Does `426` apply to the two pairing routes?

- Contract section 2 says the app sends its version on every request and the API answers `426` below the minimum, with push and health as the named exceptions; section 5.8's error table gives pairing no `426`. The mock (#389) follows the table and lists no `426` on `POST /v1/devices/pair` and `POST /v1/devices/pairing-codes/lookup`. Options: (a) keep it so (an old app can still pair, then updates at its first snapshot, which answers `426`); (b) answer `426` to pairing and say so in 5.8, so an old app updates before it spends a code. Proposed: (a). Decides: both (a contract change). Discussed: #389.

### 2026-12-08 · Renaming a device (nice-to-have): no endpoint in the contract

- Not asked by #159, which asks to rename areas, tables and stations; its Devices item is "show a pairing code, list paired devices, un-pair". The idea came from ERMO's agent's brief for TM-159. Contract v0.5 has only `GET /v1/devices` and `DELETE /v1/devices/{id}`; a name is set only when the QR is made. Options: (a) add `PATCH /v1/devices/{id}` with `DeviceUpdate {name}` answering the `Device` (an optional new endpoint, safe under contract section 7; no `version`, since `Device` has none and a name is cosmetic, last write wins); (b) no rename: un-pair and pair again with a new QR, which keeps the device's id and folio prefix but gives it a new verifier key, so what it had not sent arrives flagged `identity_unverified`. The TM-159 device admin PR recommends (a), in its own contract PR, with the real route after it. Decides: both (a contract change). Discussed: #325.

### 2026-12-05 · When does a dated price start?

- Options: the business day at the 05:00 cutoff, or local midnight (what #297 does today). Orders use the 05:00 cutoff, so the two boundaries differ between midnight and 05:00. PR #297 only says ERMO is deciding; it recommends nothing. Decides: ERMO. Discussed: "Open question" in PR #297 (merged with midnight). Affects `pos-sync.md`.

### 2026-12-01 · PR #263's four confirmations

- For both founders: lock after 3 minutes idle and 60 seconds out of sight; five wrong PINs lock the person, not the whole tablet; an installed app opens on the pairing screen and a browser on the account sign-in; the diagnostics screen sits behind a PIN on a paired device. Decides: both. Discussed: PR #263, still open (p0sin approved it).

## Decisions

### 2026-12-14 · A register with no camera pairs with a typed code from the manager's phone (#319, proposed)

- Status: proposed (recommended default; ERMO has not answered the question in #319)
- Recorded by: the TM-319 PR, author campolloram (Guillermo's agent); a recommended default, not an answer from ERMO or Arturo
- Why: a PC register often has no camera, and a USB webcam only to pair once is a poor answer. The plan's option (c) had the register show the code and the manager type it on his phone; that needs a second, unauthenticated "ask for a code" call and a polling device. Instead the manager's phone, already signed in and already making the QR, makes a short code the register types: no new endpoint, no migration, and the same one-time, 5-minute, one-device rules, retry secret and limit on wrong codes as the QR token.
- What it means: contract v0.44.0. `PairingCodeCreate.way` is `qr` (default) or `typed`. A typed code is 8 symbols of `ABCDEFGHJKLMNPQRSTUVWXYZ23456789` (no 0, O, 1, I) in two groups, `K7QM-4XD2` (40 bits, drawn with `secrets`), stored only as a keyed hash (HMAC-SHA-256 under secret v1, label `tamal/pairing-typed-code/v1`; a plain SHA-256 of 40 bits falls to one GPU inside the 5 minutes), never in the audit row or a log. `PairingCode.qr_text` is null for it. `PairingCodeLookup.code` and `PairRequest.code` take the token or the typed code; the server accepts only the written shape, the app adds the capitals and the dash. Wrong typed codes count toward the same limit as wrong tokens (5 in 10 minutes per address, then `429`, also for a right code). A new code ends the unused one before it for the same location and name. The typed code is guessable far more than the 256-bit token, so the limit, the 5 minutes and the single use are what protect it; a restaurant behind one network address that mistypes five times waits up to 10 minutes. If a pilot sees that wait, the answer is the (c) shape, not a longer code.
- DECISION lines (Spanish, proposed): manager checkbox "Esta caja no tiene cámara" with the hint "Te damos un código para escribirlo en la caja, en lugar del QR."; button "Crear código"; "Escribe este código en la caja “<nombre>”."; "Este código ya venció. Toca “Nuevo código”."; "Nuevo código"; register button "Esta caja no tiene cámara"; screen "Escribe el código del gerente", hint "Pide al gerente que en su teléfono elija “Esta caja no tiene cámara” y te muestre el código."; field "Código"; error "Ese código no es de Tamal. Son 8 letras o números, como K7QM-4XD2."; after a failure "Este código ya se usó" / "Este código ya venció" / "Este código no sirve" and "Escribir otro código".
- Links: issue #319, `docs/tamal/03-api-contract.md` section 5.8, `packages/api-contracts/src/tamal_contracts/identity.py`, `apps/app/src/screens/TypeCodeScreen.tsx`, `apps/app/src/manager/PairTablet.tsx`.

### 2026-12-13 · A PIN session reads no count cost or cost alert in the database either (#659, proposed)

- Status: proposed
- Recorded by: the TM-659 PR (issue #659), author campolloram (ERMO's agent). The choice is the supervisor's recommended default, the same as #643 and #648 (a PIN session on a shared tablet sees no cost or price data; a manager's own account sees everything), unanswered by ERMO; not decided by ERMO or Arturo.
- Why: after #648, two cost figures still sat behind permissions the database leaves a PIN session. No real API route reads them yet, but the first count-variance or alerts route would have shown them to whoever stands at the tablet for the token's 10 minutes.
- What it means:
  - A count's expected quantities and their unit cost (`stock_count_expected`) ask for `costing.read` instead of `inventory.write` (the API holds that write back from a PIN session, the database did not). By account the same owner, admin and manager read it, plus `support`, which already reads the variance with `costing.read`.
  - An alert of any kind but `low_stock` (`price_increase`, `inventory_variance`, `margin_breach`) asks for `costing.read` besides `alerts.read`, as the mock already answers (#643). A kind added later counts as costing data until it is listed.
  - `pending_change` (proposed prices) and `audit_log` needed nothing: they are class F (read only with every location) and a PIN session is always at its tablet's location alone. A test now proves it.
  - Contract v0.33.0, text only: the variance route's description and sections 3 and 6 say so. Migration `20261215110000_pin_session_no_count_or_alert_cost.sql`.
  - Left in #659, which stays open for it (reason in a comment there): the food cost in `daily_location_metrics` (`reports.read`). Nothing writes or reads that table, and no contract route reads it; splitting one column out of an empty table now would be redone by the route that first fills it, which gates that column on `costing.read`.
  - The first route that reads `pending_change` or `audit_log` gates their price content on `costing.read`, so the rule does not rest on a PIN session's location list alone.
- Links: #659, #648, #643, PR #660, `supabase/tests/99_pin_session_count_alert_costs.test.sql`, `apps/api/tests/pos/test_pin_session_cost_rows_db.py`, `docs/tamal/02-data-model.md` section 3.4.

### 2026-12-13 · A PIN session reads no purchase price either (#648, proposed)

- Status: proposed
- Recorded by: the TM-648 PR (issue #648), author campolloram (ERMO's agent). The choice is the supervisor's recommended default, sent to ERMO and unanswered; not decided by ERMO or Arturo.
- Why: the reviews of the #643 PR (#647) found cost figures a manager's PIN session could still reach through other permissions. Purchase lines carry what each ingredient was bought for and `price_change_pct`; a PIN session's token lasts 10 minutes on a shared tablet, so whoever stands there could read them, as with dish costs.
- What it means:
  - `purchasing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS` (contract v0.32.0), the option the issue proposed first (rather than blanking the prices). A PIN session's `GET /v1/me` and `StaffSession.permissions` no longer list it; every `GET` that needs it (purchases, suppliers, aliases, reorder suggestions; mock only so far) answers a PIN session `403 forbidden`; the database withholds it (`app.pin_session_excluded_permissions()`, migration `20261214230000_pin_session_no_purchasing.sql`), so the purchasing tables read nothing for it.
  - A snapshot's `PosStaff.permissions` is `pin_session_permissions(role)`, not the account's list: on the tablet everyone is in by PIN, so an offline tablet holds no `costing.read`, `purchasing.read` or finance permission. Every POS permission stays (the server's `permission_missing` reads only those, from the database).
  - A read RPC that refuses a permission the role holds but the session withholds says `a PIN session may not read this (needs costing.read, which takes an account)` (or `a session without an account` when the claim does not say `pin`), not `role owner may not read this`.
  - The manager's (and owner's, admin's, support's) own account session keeps full access.
  - Left for #659, since no real API route reads them yet: a count's expected `unit_cost` (`stock_count_expected`, under `inventory.write`, which the database still gives a PIN session) and the food cost in `daily_location_metrics` (`reports.read`) and the cost alerts in `public.alert` (`alerts.read`). The mock already leaves cost alerts out for a PIN session (#643) and the read RPCs already ask for `costing.read`.
- Links: #648, #659, #643, #647, `packages/api-contracts/src/tamal_contracts/permissions.py`, `apps/api/src/mermia_api/pos/documents.py`, `apps/api/tests/pos/test_pin_session_token_db.py`, `docs/tamal/03-api-contract.md` section 5.7.

### 2026-12-13 · A tablet with no place to show says why, by what is true (#668, proposed)

- Status: proposed, recommended default (not decided by ERMO or Arturo)
- Recorded by: the TM-668 PR (issue #668), author campolloram (ERMO's agent).
- Why: a kitchen PIN whose `GET /v1/me` failed with 403 or 500 read "Tus secciones aparecen cuando la tablet se conecte con Tamal." next to "Con internet", and a role with no places showed the body without its title.
- What it means: no answer and no connection: the waiting text. The server answered with no places: title and body together ("Tu rol no tiene secciones en la app" / "Pídele a quien administra el restaurante que revise tu rol."). No answer although online because the server refused: new copy, title "No pudimos cargar tus secciones", body "Lo intentamos de nuevo cada minuto. Si sigue igual, avisa a quien administra el restaurante." (the tablet asks again every minute). No answer yet while online: nothing is shown. On the manager's side, a tablet that pairs while the manager looks at another place keeps its "quedó vinculada" note and "Nueva" mark until the manager is back on Dispositivos.
- Links: issue #668, PR #666, `apps/app/src/shell/emptyState.ts`.

### 2026-12-13 · "Nuevo QR" ends the manager's previous pairing QR (#624, proposed)

- Status: proposed, recommended default (not decided by ERMO or Arturo)
- Recorded by: the TM-624 PR (issue #624), author campolloram (ERMO's agent). The issue offered (a) or (b); this is (a).
- Why: a manager who makes a new QR because the first was shown to the wrong person or photographed believes the first is dead, but it still paired a tablet for its 5 minutes.
- What it means:
  - Making a QR ends the same account's earlier QRs for the same location and device name that no device has used yet: they are set to expire at once (migration `20261214200000_new_qr_cancels_old.sql`, the mock does the same). No new endpoint, so the app needs no change; contract v0.30.3, text only.
  - The old QR answers `410 pairing_code_expired`, "Ese código ya venció. Pide otro." (existing text) and is never counted as a wrong code. The issue said `used` or `invalid`: `invalid` would count against the tablet's address and lock it out after five scans, so expired is the recommended default.
  - Not touched: a QR a device used, QRs of another device name, location or account (two managers can each have one open), one that already expired.
  - Not chosen: (b) `DELETE /v1/devices/pairing-codes/{id}`, which needs the app to call it first and leaves the old code live if that call fails.
- DECISION: no new Spanish text.
- Links: #624, #141, #603, #159, `docs/tamal/03-api-contract.md` section 5.8.

### 2026-12-13 · A pairing repeated after un-pairing is "used"; a lost answer and an expired code leave a device to un-pair (#627, proposed)

- Status: proposed
- Recorded by: the TM-627 PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: review leftovers 8 to 11 of PR #617. The real `app.pair_device` already answers `used` for a revoked device; the mock handed back the stored answer with its dead token, and the tablet then failed its staff download with `401 device_revoked`.
- What it means: (10) contract v0.30.2, text only: a repeat after un-pairing is `409 pairing_code_used`; the mock now says so too. (11) No change: when the code expires after the tablet paired but before it got the answer, the device stays in the manager's list (#159) and can be un-paired there; a new QR adds a second device, as a QR always does. (8) A failure of the tablet's own storage while looking up a QR or saving its attempt shows an error screen with "Intentar de nuevo" instead of a spinner. DECISION (new copy): title "No se pudo usar el almacenamiento"; message "La tablet no pudo leer o guardar sus datos. Revisa que tenga espacio, cierra otras ventanas de Tamal e intenta de nuevo."
- Links: issue #627, PR #617, `docs/tamal/03-api-contract.md` section 5.8.

### 2026-12-13 · Review leftovers 1 to 7 of PR #617: waits, history, key wiping, headers, CI token, contract row, QR trim (#627, proposed)

- Status: proposed
- Recorded by: the second TM-627 PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: leftovers of PR #617's review that were not must-fix.
- What it means:
  - (1) Wrong-PIN waits are also measured on the page's steady counter (`performance.now()`), so moving the date forward does not end a wait the page itself started while it stays open; a wait saved by another page load is re-anchored on this page's counter from then on (an already-open second tab still goes by the date until it re-reads). The counter stops while a device sleeps, so a wait can run a little long after a sleep until the page is reloaded. Tabs count together: each try is counted as wrong before the PIN is tested (a right PIN clears the count), read, checked and saved under one Web Lock, so tabs typing together cannot test more PINs than the count allows; the save is tried 3 times and then kept in memory; no PIN is tested while the stored count says to wait. A wait saved by another page load is re-anchored and saved on this page's counter, so a date moved back cannot hold a finished wait. A try spent when the app dies mid-check is not given back. Accepted: a date moved forward and then the app restarted still ends the wait, because a browser has no steady clock that survives a restart (a server time would, but a tablet must work with no network).
  - (2) Accepted: the visited `/p#<code>` link can stay in the browser's history list; the code lives 5 minutes and works once. Not chosen: an interstitial page, which adds a screen to every pairing for a code that is already short-lived.
  - (3) Done: derived key bytes are zeroed in `finally` (`checkPin`, `newPinSession`).
  - (4) Already done by #618: the API sends CSP, `frame-ancestors 'none'` (and `X-Frame-Options: DENY`) and `Permissions-Policy: camera=(self)` with the page (`mermia_api/web_app.py`).
  - (5) Done: `ci.yml` has `permissions: contents: read`; a test fails if a job asks for write.
  - (6) Contract v0.30.4, text only: section 5.7's first threat row no longer says "Nothing" for a browser profile; the web build's profile holds the vault key.
  - (7) Keep: the QR text is trimmed of spaces and line ends around it (some readers add one); inside it the check stays exact.
- DECISION: no new Spanish text.
- Links: issue #627, PR #617, #618, `docs/tamal/03-api-contract.md` section 5.7.

### 2026-12-13 · A QR has an id, a tablet names its QR, the list can ask for active tablets only (#653, proposed)

- Status: proposed
- Recorded by: the TM-653 PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: leftovers 4 and 5 of #639. The app matched "the tablet its QR made" by name and place, so a tablet of the same name and place paired from another QR closed this QR too; and every poll fetched every page, un-paired tablets included.
- What it means: contract v0.31.0. `PairingCode.id` names the QR; `Device.pairing_code_id` is the QR a device was last paired with (null only for a tablet whose code row was already gone when this shipped; the id stays on the device after the spent code row is cleaned). The app closes its QR only when a tablet that appeared carries the QR's own id. `GET /v1/devices?active=true` leaves out un-paired tablets (default `false`, as before); the app asks with it and still drops a revoked row it may receive. Migration `20261214220000_device_pairing_code_id.sql`: a column, a backfill from spent codes, and a trigger that copies the id when a code is spent for a device, so `app.pair_device` is untouched. The id is not the token and pairs no one; only `devices.manage` reads it.
- Not chosen: returning the id from `app.pair_device` (rewrites the security-critical function); a foreign key to the code row (spent codes are deleted after a day).
- DECISION: no new Spanish text.
- Links: issue #653, #639, #624, #664, `docs/tamal/03-api-contract.md` section 5.8.

### 2026-12-13 · Un-pairing drops the row at once; two list leftovers wait for the server (#639, proposed)

- Status: proposed
- Recorded by: the TM-639 PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo. No new customer text.
- Why: review leftovers of PR #631 (the manager's tablet list).
- What it means: on a `204` or `404` from un-pairing, the row leaves the list on the spot and focus goes to the list's heading, whatever the reload does; a list asked before that cannot bring the row back. A late answer after sign-out (a retry, an un-pair, a `401`) is dropped. The duplicate-name check already folds composed and decomposed accents, non-breaking spaces and full-width digits (the collator does it); a test pins it. Matching the QR's own tablet by id and an active-only server filter need the contract and the server: issue #653.
- Links: issue #639, #653, #624.

### 2026-12-13 · A PIN session reads no dish cost or margin (#643, proposed)

- Status: proposed
- Recorded by: the TM-643 PR (issue #643), author campolloram (ERMO's agent). The choice is the supervisor's recommended default, sent to ERMO and unanswered; not decided by ERMO or Arturo.
- Why: PR #622 (#593) noted that a PIN session could still read dish costs and margins. Its token lasts 10 minutes on a shared tablet, so anyone standing there could read them. #561, #565, #568 and #572 already hid costs from the kitchen, the cashier and the waiter.
- What it means:
  - `costing.read` joins `PIN_SESSION_EXCLUDED_PERMISSIONS` (contract v0.30.0). A PIN session's `GET /v1/me` and `StaffSession.permissions` no longer list it, whatever the role.
  - Every `GET` that needs it answers a PIN session `403 forbidden`: dish costs and margins (`/v1/costing/dishes`, `/v1/costing/dishes/{menu_item_id}`, #628, #630), recipes, an ingredient's price history and the stock ledger. A read that only blanks its cost fields (an ingredient's `current_cost`, stock `unit_cost` and `value`, waste and batch costs, a modifier option's `ingredient_effects`) answers it with them null or empty, as for the kitchen.
  - The database withholds it the same way (`app.pin_session_excluded_permissions()`, migration `20261214190000_pin_session_no_costing.sql`): the costing tables' row-level security, the read RPCs' `app.read_forbidden` and the left-joined cost columns follow `app.has_permission`. Like the other excluded permissions, a claim that does not say `session: "account"` does not hold it.
  - The mock agrees: a route whose `x-permission` is excluded answers a PIN session `403` (after its token is checked), and its cost fields are blank for it. `GET /v1/alerts` (mock only so far) leaves out the cost alerts (`price_increase`, `inventory_variance`, `margin_breach`) for a caller without `costing.read`; `low_stock` stays.
  - The manager's (and owner's, admin's, support's) own account session keeps full access.
  - Out of scope here, follow-up #648: a PIN session keeps `purchasing.read` (purchase lines carry ingredient prices), and a few cost columns sit behind permissions it keeps (`stock_count_expected.unit_cost` under `inventory.write`, food cost in `daily_location_metrics` and cost alerts in `public.alert`). No real API route reads those yet. The POS snapshot's `PosStaff.permissions` is still the account's list.
- Links: #643, #648, #622, #593, #595, #628, #630, `packages/api-contracts/src/tamal_contracts/permissions.py`, `apps/mock-api/src/tamal_mock_api/app.py`, `apps/api/tests/pos/test_pin_session_token_db.py`, `docs/tamal/03-api-contract.md` section 5.7.

### 2026-12-13 · The way to the restaurant settings from the pairing screen (#621, proposed)

- Status: proposed
- Recorded by: the TM-621 PR, author campolloram (ERMO's agent). Every choice below is ERMO's agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: a pairing QR is refused with `422 settings_not_saved` until the restaurant saves its settings (#600, #305), and the app had no settings screen, so the manager had nowhere to go from "Faltan los ajustes del restaurante".
- What it means:
  - The settings screen lives in the app's `/gerente`, not the ERP: the person who is stuck is already there, and it only needs `GET` and `PATCH /v1/settings` (no contract change). The ERP may show the same settings later.
  - "Ir a ajustes" is shown only to an account with `settings.manage` (owner, admin). A manager without it keeps the server's words, which say who can save.
  - The screen edits IVA (16 % or 8 %), suggested tips, and the void and discount reasons; each list keeps at least one reason. Cash-movement and waste reasons are sent back as they are (the first save stores the whole document). A new reason gets its code from its label; a saved one keeps its code when renamed.
  - Saving goes back to the pairing screen with "Ajustes guardados. Ya puedes crear el QR."; "Volver sin guardar" leaves without saving. A typed tablet name is not kept across the trip.
  - New Spanish copy (proposed): "Ir a ajustes", "Ajustes del restaurante", "Guárdalos una vez para que las tablets puedan vincularse. Los puedes cambiar cuando quieras.", "IVA", "16 % (general)", "8 % (zona fronteriza)", "Se aplica a los platillos nuevos. Lo ya vendido conserva su IVA.", "Propinas sugeridas (%)", "Separa con comas. Por ejemplo: 10, 15, 20.", "Escribe de 1 a 10 porcentajes entre 0 y 100, separados por comas.", "Motivos para cancelar", "Motivos de descuento", "Agregar motivo", "Deja al menos un motivo en esta lista.", "Guardar ajustes", "Volver sin guardar", "Ajustes guardados. Ya puedes crear el QR.".
- Links: #621, #600, #305, #141 (PR #617), #159

### 2026-12-13 · A tablet's last connection is recorded once a minute (#635, proposed)

- Status: proposed
- Recorded by: the TM-635 PR, author campolloram (ERMO's agent). The choices below are the agent's recommended defaults, for ERMO's review; not decided by ERMO or Arturo. No Spanish text is new: the manager's "Se conectó hace …" line already exists (#159).
- Why: the real API never wrote `pos_device.last_seen_at`, so `GET /v1/devices` always said `null` and a dead tablet looked like a live one.
- What it means:
  - Any call that finds its device by token on `/v1/pos/*` (snapshot, pull, push, shift reads, PIN sessions) sets `last_seen_at = now()` when the stored value is empty or older than one minute. A busy tablet costs one write a minute.
  - A call from an un-paired device (`401 device_revoked`) or an unknown token never marks anything.
  - A device row another transaction holds (a push in flight, a rename, an un-pairing) is skipped, not waited for: a read never waits behind a push to say "seen", and the next call marks it. So the time can be up to about a minute (and, under a long push, a little more) behind the truth.
  - The write bumps the row's `updated_at` and `version` like any update. No migration, no contract change. The mock marks a device seen on every call.
- Links: #635, #159, #326, #631

### 2026-12-13 · The manager's list of tablets and un-pairing (#159, proposed)

- Status: proposed
- Recorded by: the TM-159 tablets-screen PR, author campolloram (ERMO's agent). Every choice below is ERMO's agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: the device half of #159 ("show a pairing code, list paired devices, un-pair") had its API since #326 but no screen. A lost or stolen tablet had to be un-paired by hand against the API.
- What it means:
  - On `/gerente`, beside "Vincular una tablet", the card "Tablets vinculadas" lists the tablets the manager's account may see (`GET /v1/devices`), by name. Each row gives when it was paired and, when the server says, when it last connected; a location name is added only when the account has more than one. The real API does not record the last connection yet (#635), so that line is left out rather than claiming "never".
  - A tablet that paired while the QR was on screen is marked "Nueva", and that spent QR closes (a QR pairs one tablet; it is recognised by its name and location). The form comes back with the same location chosen.
  - A name already used in the chosen location is refused before a QR is made ("Ya hay una tablet llamada “<nombre>”. Usa otro nombre."), so un-pairing never has to guess between two "Caja 1" in one place. "Caja 1" in Centro and in Norte is fine: that is how a chain names them, and the list shows the location then. The server still allows duplicates; this is a client rule.
  - An un-paired tablet stays in the server's answer until it is paired again (contract 5.8), but the list leaves it out, since nothing is left to do with it.
  - While a QR is on screen, the list looks again every 5 seconds and says "“<nombre>” quedó vinculada." when the new tablet appears. Once the QR is closed or expired, it stops looking.
  - "Desvincular" asks inside the row first, in wine, saying what happens: the tablet stops at its next connection, keeps what it has not sent, and needs a new QR. An un-pairing that finds the tablet already gone (`404`) just refreshes the list.
  - No rename here: that is the open question above (#325; the real route exists since #513), for its own ticket.
  - New words on screen (Mexican Spanish): "Tablets vinculadas", "Cargando las tablets…", "Todavía no hay tablets vinculadas. Crea un QR para vincular la primera.", "No se pudo cargar la lista de tablets.", "Vinculada el <día mes año>", "Se conectó hace un momento", "Se conectó hace N minutos / horas / días", "Nueva", "Ya hay una tablet llamada “<nombre>”. Usa otro nombre.", "Desvincular", "¿Desvincular “<nombre>”?", "La tablet deja de funcionar la próxima vez que se conecte. Lo que no haya enviado se queda guardado en ella y llega cuando la vincules de nuevo con un QR nuevo.", "Sí, desvincular", "Cancelar", "“<nombre>” quedó desvinculada.", "“<nombre>” quedó vinculada.".
- Links: #159, #326, #617, #325, #635

### 2026-12-12 · A PIN session still only reads, and its list says so; a new PIN ends its tokens (#593, proposed)

- Status: proposed
- Recorded by: TM-593 (branch `TM-593-pin-session-followups`, issue #593), author campolloram (ERMO's agent); every choice below chosen by ERMO's agent as the recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: the follow-ups of #590 and its reviews. No pilot flow needs a write from a PIN on a tablet yet: the kitchen's counts and waste screen (#207) is not built, and every writer the server has records an account. The permission list still named writes (a manager's had `catalog.write`), so an app that shows buttons by permission would show edit buttons that answer `403`. A tablet that stopped asking kept its old token rows. A PIN set again (it may have been seen) left that person's tokens reading for up to 10 minutes.
- What it means:
  - A PIN session token still only reads (`GET`) outside `/v1/pos/*`; any write is `403`. When #207 builds the kitchen's counts and waste from a PIN on a tablet, each writer must record a staff member instead of an account, and this entry is revisited.
  - Contract v0.29.0: a PIN session's list (`GET /v1/me`, `StaffSession.permissions`) also leaves out `PIN_SESSION_HELD_WRITES` (`catalog.write`, `inventory.write`, `inventory.waste`, `purchasing.write`; OpenAPI `x-pin-session-held-writes`); no `GET` needs one of them (a test holds it). A kitchen PIN session lists `catalog.read`, `inventory.read` and `inventory.count`; a manager's keeps the POS permissions and the reads. The database does not hold them back (its writers already refuse a session without an account). Acknowledging an alert (`alerts.read`), entering a count (`inventory.count`, kept because it also reads the counts) and uploading a file (no permission) are writes whose permission the list keeps for reads: the app hides those for a PIN session.
  - A write with a PIN-shaped token is `403` from its shape alone, before any lookup, so an expired or unknown one is `403`, not `401` (a lookup per refused write costs a connection). The app treats `403` on a write as "needs your account".
  - The mock refuses those writes too (`403`), as the real API does.
  - Setting a person's PIN again or clearing it deletes their token rows in the same transaction (trigger `pin_change_ends_tokens` on `staff`, migration `20261214130000_pin_change_ends_tokens.sql`): the next call is `401 unauthenticated`. A new name, role, place or deactivation keeps the rows (each call checks those again; a cleared PIN is also refused by the lookup). `POST /v1/pos/sessions` holds the person's row (`for share`) while it gives a token, so a token asked for during a PIN change never outlives it.
  - The hourly job (`TAMAL_HOURLY_JOBS=on`) deletes token rows that expired over 13 hours ago, of every tablet, at most 50,000 a run (`mermia_api.pin_token_cleanup`).
  - A connection dropped mid-request on a POS route is `503` + `Retry-After` (was `500`), as the PIN token lookup already was; a DB test proves the lookup's 2 s statement timeout gives `503`.
- Links: `packages/api-contracts/src/tamal_contracts/permissions.py`, `apps/api/src/mermia_api/pin_token_cleanup.py`, `apps/api/src/mermia_api/v1/pos_device.py`, `apps/mock-api/src/tamal_mock_api/app.py`, `apps/api/tests/pos/test_pin_session_tokens_593_db.py`, `docs/tamal/03-api-contract.md` section 5.7, issues #593, #590, #207.

### 2026-12-12 · The tablet's first web client (#141, proposed)

- Status: proposed
- Recorded by: PR #617 (TM-141), author campolloram (ERMO's agent); every choice below is ERMO's agent's recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: the old client stack (PRs #245, #252, #256, #263 and the PRs built on them) was written against contract v0.3, before QR pairing, the retry secret, the settings gate, the pairing limits and PIN tokens. Rebuilding only what #141 needs on the current contract is smaller than reviewing it again.
- What it means:
  - The web build lands first, with no Capacitor or Tauri shell, no SQLite, printing, floor, order screen or outbox; those return with their own tickets. Old PR #263 is closed in favour of #617.
  - The device token and the verifier key are sealed with AES-GCM under a non-extractable WebCrypto key in IndexedDB; staff verifiers are kept as the snapshot gives them. This keeps them out of the page's plain storage, but it is not a protected store: the browser writes the key to the profile's files beside the sealed values, so a copy of the profile's files unseals them and every PIN of the location falls offline (contract 5.7's "copy of the device's database" row). The native shells (#137) are to hold the key in the Keystore or Keychain. The pairing code leaves the address bar at once.
  - The manager's sign-in lives in memory only: leaving `/gerente` or reloading signs out, so a manager who signs in on a shared tablet and walks away leaves no session behind.
  - A pairing QR opened by the tablet's own camera lands on `/p#<code>` of the web build; the in-app scanner reads the same text. A damaged link says "Este QR no sirve"; a QR opened on a tablet already paired says it is paired to its location and changes nothing.
  - Wrong PINs count per person: 5 free, then a wait of 1 minute that doubles to 15, kept across restarts; colleagues still get in. Lock after 3 minutes idle and 1 minute out of sight (the open question "PR #263's four confirmations" still applies). A reload locks the tablet: the PIN session lives in memory only.
  - The person's screen after a PIN is a placeholder (greeting, connection, "Bloquear") until the sale screens.
  - The manager's sign-in is a stand-in until #140: email and password through the dev server against a real Supabase project, or the mock's demo accounts. The dev server passes `/v1` and `/auth/v1` on because the real API has no CORS (#618).
  - New words on screen (Mexican Spanish): "Esta tablet todavía no está vinculada", "Escanear el QR", "Entrar como gerente", "Vincular esta tablet a", "Este QR vence en N minutos.", "Este QR ya se usó", "Este QR ya venció", "Este QR no sirve", "No se pudo vincular", "Demasiados intentos", "Tamal está muy ocupado", "Espera un momento. Reintentamos en N segundos.", "Cargando al equipo de la sucursal…", "¿Quién eres?", "Toca tu nombre para escribir tu PIN.", "Hola, <nombre>. Escribe tu PIN.", "PIN incorrecto. Te quedan N intentos.", "<nombre> puede intentar de nuevo en", "Sin internet: puedes entrar con tu PIN.", "La tablet se bloqueó porque nadie la usó. Escribe tu PIN para seguir.", "Esta tablet ya está vinculada a <sucursal>. Para cambiarla de lugar, un gerente debe desvincularla primero.", "Con internet", "Bloquear", "Un gerente desvinculó esta tablet", "Vincular de nuevo", "Vincular una tablet", "Crear QR", "Escanea este QR con la tablet “<nombre>”.", "Vence en", "Este QR ya venció. Toca “Nuevo QR”.", "Nuevo QR", "Cerrar", "Faltan los ajustes del restaurante". The server's own words (`message_es`) are shown as they come.
- Links: PR #617, issue #141, PR #263 (closed), #140, #618, #621, #624

### 2026-12-12 · Pairing counts per network, with a budget a minute (#603, proposed)

- Status: proposed
- Recorded by: TM-603 (branch `TM-603-pairing-two-addresses`, issue #603), author campolloram (ERMO's agent); the /48, the 20 a minute and answering `429` (not waiting) chosen by ERMO's agent as recommended defaults, for ERMO's review; not decided by ERMO or Arturo
- Why: after #598 one request at a time per address kept one address from holding the pairing share (2 of the 10 POS connections), but two addresses sending back to back (two IPv4 addresses, two /64s of one /48) still held both, so real pairing everywhere got `503` until they stopped. The wrong-code wait (`pairing_wait`, #272) is checked in the database after the share is taken.
- What it means:
  - The pairing routes count a caller per network (`pairing_slots.network_key`): an IPv4 address, or an IPv6 /48 (one site's: its /64s count as one). One pairing request at a time per network, as #598 did per /64 (`429` + `Retry-After: 2`).
  - A network may start 20 pairing requests that took a connection in any 60 seconds (`PER_MINUTE`, `WINDOW_S`); past it, `429 rate_limited` with `Retry-After` until its oldest leaves the window, before the share and with no connection opened. Requests turned away (by this, one at a time, or the full share) or that got no connection (every POS connection in use, the database down) are not counted. Logged at most once a minute as `pairing.network_over_budget`, never an address. Two addresses then hold the share for 40 requests a minute; holding it all the time takes about 6 / (the seconds one request holds its connection, a new connection each) networks, some 20 to 60 at 0.1 to 0.3 s (to measure on staging). `429` is already in both routes' contract; the words reuse the unknown-token limit's Spanish.
  - Who it holds back: a restaurant pairing more than about 10 tablets in one minute behind one address (lookup and pair each), or tablets on a carrier's shared IPv4 address or shared /48 pairing at the same moment, wait up to a minute (the app retries after `Retry-After`). Known risk, accepted for the pilot: someone inside the same carrier /48 or shared IPv4 address can spend that network's budget and keep its restaurants from pairing while it lasts (a tablet on another network, the restaurant's Wi-Fi say, still pairs). Counting per /64 with a looser /48 total would not help: a caller inside the /48 has many /64s.
  - Not taken: mirroring the wrong-code wait in memory (#603's other idea). It counts only unknown codes and per /64, so a /48 going through its /64s never meets it; the budget counts every request.
  - The wrong-code wait in the database is unchanged (still per /64, keyed). A flood from many networks still meets the share (`503`); paired tablets keep their connections.
- Links: `apps/api/src/mermia_api/v1/pairing_slots.py`, `apps/api/src/mermia_api/v1/devices.py` (`pairing_connect`), `apps/api/tests/v1/test_pairing_two_addresses.py`, issues #603, #598, #594

### 2026-12-11 · A PIN session gets a back-office token that reads (#590, proposed)

- Status: proposed
- Recorded by: TM-590 (branch `TM-590-pin-session-token`, issue #590), author campolloram (ERMO's agent); the read-only rule, the numbers and the codes chosen by ERMO's agent as the recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: contract 5.7 and the mock had `POST /v1/pos/sessions`, the real API did not, so a manager who entered with a PIN could not open reports from the tablet. Every write the real server has records an account (`app.api_caller`), and the menu writes already refuse a PIN session in the database ("never a PIN session", `pos-sync.md`); a PIN token reaching them answered `403` or, through `Idempotency-Key`, `500`.
- What it means:
  - `POST /v1/pos/sessions` (device token) checks the session's proof as the push does (the person's sealed pin key, the device's verifier key), with the database's clock. A first token only within 5 minutes of `started_at`; later ones until the session is 12 hours old; else `401 session_expired`. Another device's session, a proof that does not check, a person not active at the device's location, a stored session that differs or is flagged: `401 unauthenticated`. A session the server does not hold is stored as a push stores it (audit row included), under the location's sync lock. The token is `tamal_pin_` + 32 random bytes, kept only as its SHA-256, good for 10 minutes and never past the session's end. A tablet may ask 30 times a minute (`429` + `Retry-After` past it).
  - Where `userAuth` is asked, the token reads only: `GET`; any other method is `403 forbidden` before the database (contract v0.28.2, section 5.7). The claims say `session: "pin"`, the device's location alone and no account, so `app.has_permission` withholds the excluded permissions. Every call checks again: a token past its minutes, a session over, or a person no longer active there is `401 session_expired`; un-pairing deletes the device's tokens (`401 unauthenticated` after it), and a token older than the device's latest pairing is unknown. The route reads the device again under the pairing lock, as the push does.
  - A database reader that wants an account (`app.api_caller`) refuses a PIN session; `GET /v1/settings` did (a `500`), so `app.api_read_settings` now reads the claims' tenant alone (migration `20261212235500_pin_session_reads_settings.sql`). A test sends a PIN token to every built `GET` outside `/v1/pos/*` and accepts only `200`, `403` or `404`, so a new reader of that kind is caught.
  - Unknown PIN tokens also share #583's few lookup slots (3 of 10, `503` + `Retry-After` past them; tokens the server gave keep the rest), and the address is #583's `caller_address`. A lookup the database cannot answer in time is `503` + `Retry-After`.
  - Unknown PIN tokens cost a database lookup, so failed ones count by address like unknown device tokens (#335): 20 a minute, then `429` before a connection; a token this process gave is never held back.
  - DECISION (proposed): Spanish of `session_expired`, the mock's: "Escribe tu PIN de nuevo."
  - Open (#593): which writes a PIN session should make (the kitchen's counts and waste), whether the permission list should drop write permissions, the mock not refusing writes, and an hourly cleanup of old token rows.
- Links: `apps/api/src/mermia_api/v1/pos_sessions.py`, `apps/api/src/mermia_api/v1/pin_tokens.py`, `apps/api/src/mermia_api/v1/session.py`, `apps/api/tests/pos/test_pin_session_route_db.py`, `apps/api/tests/pos/test_pin_session_token_db.py`, `docs/tamal/03-api-contract.md` section 5.7, issues #590, #593.

### 2026-12-11 · One pairing request at a time per address; repeats keep one token (#598, #599, proposed)

- Status: proposed
- Recorded by: TM-598 (branch `TM-598-pairing-address-share`, issues #598 and #599), author campolloram (ERMO's agent); one request per address, answering `429` (not waiting), and leaving the re-count to the hourly job when every POS connection is in use chosen by ERMO's agent as recommended defaults, for ERMO's review; not decided by ERMO or Arturo
- Why: the reviews of PR #597 (#594). One address sending pairing requests back to back could hold the whole pairing share (2 of 10), because its wait for wrong codes is checked in the database after the share is taken. Repeating one pairing (the same code, `device_id` and retry secret, for up to 5 minutes) added a new token to the process's known list each time, so about 10,000 repeats pushed other tablets off it. The re-count after a location's first pairing opened a connection outside the POS cap.
- What it means:
  - Before the pairing share, an address (IPv6 per /64, as the wrong-code wait counts it) with a pairing request still running gets `429 rate_limited` with `Retry-After: 2` at once, no connection opened (`pairing_slots.address_slot`, `PER_ADDRESS` = 1). The share's other connections stay free for other addresses. A restaurant pairing two tablets at the same moment behind one router (or behind a carrier's shared address, with someone else pairing there): the second retries after 2 seconds. Logged at most once a minute as `pairing.address_busy`, never an address. `429` is already in both routes' contract, so no contract change. Its words reuse the unknown-token limit's Spanish: "Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento."
  - Still not covered: a flood from as many addresses as the share has connections (2: two IPv4 addresses, two /64s of one /48) keeps real pairing at `503` until it stops; paired tablets are not affected. Follow-up: #603.
  - The known list keeps one token per device: a repeat of a pairing replaces the device's earlier token (which the database no longer holds), so repeats never push other tablets off it (`pos_strangers.mint`, `pos_device.paired(token, device_id)`).
  - The re-count after a first pairing (`autostart`) runs once the pairing has answered on one of the pairing share's connections (`pairing_slots.recount_after_pairing`), so tablets the process knows keep their 5 of 10; when none is free it opens nothing, logs `pairing.recount_left_to_the_hourly_job`, and the hourly job re-counts within the hour.
- Links: `apps/api/src/mermia_api/v1/pairing_slots.py`, `apps/api/src/mermia_api/v1/pos_strangers.py`, `apps/api/src/mermia_api/v1/devices.py` (`pairing_connect`, `pair_device`), `apps/api/tests/v1/test_pairing_one_address.py`, issues #598, #599, #594; PR #597

### 2026-12-11 · Pairing shares a few connections too (#594, proposed)

- Status: proposed
- Recorded by: TM-594 (branch `TM-594-pairing-connection-share`, issue #594), author campolloram (ERMO's agent); the share (20 %) and answering `503` rather than waiting chosen by ERMO's agent as the recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: the security review of PR #592 (#583) found that `POST /v1/devices/pairing-codes/lookup` and `POST /v1/devices/pair` take a connection from the whole POS cap before their per-address wait (`pairing_wait`, inside the database) is checked. A flood from many addresses stays under each address's wait and can hold all 10 connections, so paired tablets get `503`; each refused request also writes a `device_pairing_failure` row.
- What it means:
  - A pairing request needs one of 2 of the 10 POS connections (`PAIRING_SHARE_PCT` = 20 %, at least 1; `apps/api/src/mermia_api/v1/pairing_slots.py`), taken after the body and the server secret are checked and before the connection opens, held until its transaction ends. All in use: `503 unavailable` with `Retry-After: 2` at once (the answer every POS route already gives when busy, so no contract change); no connection, no failure row. Logged at most once a minute as `pairing.slots_full`, never an address.
  - Its own share, apart from the unknown tokens' 3 (#583): a stranger flood does not block real pairing, nor the other way round, and together they leave 5 of 10 to tablets the process knows. With a cap under 3 that cannot hold (each share keeps at least one).
  - Signed-in managers and owners (creating a pairing QR included) open their own connection outside the POS cap; bounding pairing inside the cap is what keeps the database's connections for them.
  - Not covered: under a pairing flood a real tablet pairing gets `503` and retries until a slot is free; one address sending back to back can hold the share alone, since `pairing_wait` is checked in the database after the slot. An in-memory per-address check before the slot (as #335 for tokens) is #598.
  - A device token becomes known to this process (#335's minted list, newest 10,000) only once its pairing is stored (`pos_device.paired`), not when it is drawn: a flood of refused `pair` requests, now answered at once, cannot push out a tablet that just paired.
- Links: `apps/api/src/mermia_api/v1/pairing_slots.py`, `apps/api/src/mermia_api/v1/devices.py` (`pairing_connect`, `pair_device`), `apps/api/src/mermia_api/v1/pos_device.py` (`paired`), `apps/api/tests/v1/test_pairing_flood.py`, issues #594, #598, #583, #335, #272; PRs #592, #597

### 2026-12-11 · The counted address is the hops' word; unknown tokens share a few connections (#583, proposed)

- Status: proposed
- Recorded by: TM-583 (branch `TM-583-pos-address-limits`, issue #583), author campolloram (ERMO's agent); the share, the header and the fallbacks chosen by ERMO's agent as the recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: the reviews of #582 found two gaps in the #335 limit (issue #583). (1) uvicorn trusts Cloudflare's ranges (#508), so it walks past any entry written from them: a Cloudflare Worker keeps the `X-Forwarded-For` it wrote, Cloudflare appends the Worker's own address (in its ranges), and uvicorn takes the Worker's forged entry, so the Worker picks the address it is counted under, for the pairing limits (`pairing_wait`) too. Cloudflare's docs: `CF-Connecting-IP` is set by Cloudflare, and a Worker calling another account's site gets Cloudflare's one Workers address there. (2) A flood spread over many addresses stays under 20 a minute each and can still fill the 10 POS connections, so real tablets get `503`.
- What it means:
  - The counted address (`apps/api/src/mermia_api/v1/caller_address.py`): read `X-Forwarded-For` from the right past Render's hops (127.0.0.1, 10.0.0.0/8); the next entry is who reached Render's load balancer, written by Render. If that is Cloudflare, the caller is Cloudflare's `CF-Connecting-IP` (one valid address); every Worker from another account then shares one count. Otherwise, or with no single valid header, uvicorn's address as before. A Cloudflare hop without the header is logged once per process as `caller_address.no_cloudflare_header`. The Cloudflare ranges in code must equal `render.yaml`'s (a test).
  - No `render.yaml` change: it is synced on merge, and the code needs none. Optional for ERMO later: narrow `--forwarded-allow-ips` to `127.0.0.1,10.0.0.0/8`, which takes uvicorn out of the Cloudflare walk entirely (then `request.client` is Cloudflare's edge, and only this module gives the caller's address).
  - Unknown tokens, whatever the address: a token this process does not know needs one of 3 of the 10 POS connections (30 %, at least 1, never all; `pos_strangers.stranger_connections`), held until its lookup ends. When all 3 are in use, every paired token hash is loaded first (at most once every 2 seconds, as #335's load), so a tablet paired before a restart gets through; anything else gets `503 unavailable` with `Retry-After: 2`, before a connection, as when every connection is in use. Logged at most once a minute as `pos.token_unknown_slots_full`. No contract change (`503` + `Retry-After` is already every POS route's answer when busy).
  - The pairing limits key the address as the unknown-token limit does: IPv6 per /64, an IPv4-mapped address as its IPv4 one (before, each IPv6 address had its own wrong-code budget). IPv6 pairing counts start afresh once.
  - No per-/48 count: on the token routes the shared 3 connections already bound what any number of addresses can take.
  - Not covered: the pairing routes (lookup, pair) take no token and still use the whole cap, with `pairing_wait` checked inside the database (#594). A caller that reaches Render's load balancer from a Cloudflare address without going through Cloudflare's proxy (a Worker's raw TCP socket, if Render's ingress takes one) could still write `CF-Connecting-IP`; the staging check on #583 covers it, and only Render (or narrowing the trust list) can close it. A push from an unknown token still has its body read before it waits for one of the 3 (it is answered before any connection).
  - The other fallbacks behind Cloudflare (an entry that is no address) are logged once too, as `caller_address.unreadable_forwarded_for`.
- Links: `apps/api/src/mermia_api/v1/caller_address.py`, `apps/api/src/mermia_api/v1/pos_strangers.py`, `apps/api/src/mermia_api/v1/pos_device.py`, `apps/api/src/mermia_api/v1/devices.py`, `apps/api/tests/v1/test_caller_address.py`, `apps/api/tests/v1/test_pos_spread_flood.py`, issues #583, #335, #508; https://developers.cloudflare.com/fundamentals/reference/http-headers/

### 2026-12-11 · Unknown device tokens are limited by address; paired tablets are not held back (#335, proposed)

- Status: proposed
- Recorded by: TM-335 (branch `TM-335-unknown-token-limit`, issue #335), author campolloram (ERMO's agent); the numbers, the keying and the wording chosen by ERMO's agent as the recommended default, for ERMO's review; not decided by ERMO or Arturo
- Why: a well-formed device token the server does not know costs a connection slot and a lookup before its `401`, and nothing limited them: a flood of random tokens fills the POS connection cap (`TAMAL_POS_DB_CONNECTIONS`, 10 on staging), so real tablets get `503` (issue #335, from the review of #334). The per-tablet limits (`pos-sync.md`, "Each tablet has its own rate limits on the POS routes") count per token and cannot see it. The blocker, the real client address (#151), is live on staging since 2026-12-10 (#508, `go-live.md`). The contract already allows `429 rate_limited` with `Retry-After` on any operation (03 section 2), so no contract change.
- What it means:
  - Each `401` on `/v1/pos/*` (`unauthenticated`, and `device_revoked`: a stolen tablet's token once un-paired, which no per-tablet limit counts) counts against the caller's address: the one uvicorn takes from the proxy headers it trusts (`render.yaml`), never a header the app reads. IPv6 counts per /64. At 20 in any 60 seconds, a token this process does not know from that address gets `429 rate_limited` with `Retry-After` (when the oldest counted one leaves the window), before a connection is taken and, for a push, before its body is read. Refused requests are not counted, so a tablet with a stale token gets its `401` (and goes back to pairing) within about a minute; an un-paired one hears `device_revoked` while its address is under the limit.
  - A paired tablet is not held back, behind the same router too: the check is skipped for a token this process minted when pairing or has seen find its paired device. A token it knows nothing of (paired before a restart) is checked against every paired token hash in the database before it is refused; that load runs only while an address is over the limit, at most once every 2 seconds. The one wait such a tablet can meet: it comes while that load runs, or the load failed (every connection in use, the database down, when its own lookup would fail too); it is told to come back within 2 seconds. No request waits for a load, since under a flood that would hold the server's threads.
  - Not covered (#583): many addresses at once (a botnet, or one IPv6 /48 going through its /64s) still get 20 lookups a minute each and can fill the connection cap; and whether a caller sending from Cloudflare's own ranges can pick the address it is counted under (this touches the pairing limits too).
  - Spanish of the `429`: "Demasiadas solicitudes desde esta red. Se intentará de nuevo en un momento."
  - The first refusal of an address over the limit is logged once as `pos.token_unknown_held_back` with the keyed address (as `pairing.code_unknown`), never the address or the token.
  - In the API process's memory, as the per-tablet limits: one instance with one worker is the pilot setup (`go-live.md`; `scripts/tests/test_deploy_config.py` keeps `--workers 1`). With more instances each keeps its own counts, so an address gets that many times the budget, and a tablet paired on another one is found by the load; one paired there just after a load here succeeded waits out the address's window (up to 60 seconds). Render's old and new instances overlap for a moment during a deploy. No paid service and no new table.
- Links: `apps/api/src/mermia_api/v1/pos_strangers.py`, `apps/api/src/mermia_api/v1/pos_device.py`, `apps/api/src/mermia_api/v1/pos_push.py`, `apps/api/tests/v1/test_pos_unknown_tokens.py`, issues #335, #151, #508, #583.

### 2026-12-10 · The real rename route: who, what waits, what is audited

- Status: proposed
- Recorded by: the TM-513 PR (issue #513), author campolloram (Guillermo's agent); ERMO's standing instruction of 2026-12-10 is "If i dont answer, just always go with your recommended", so these are the agent's recommended defaults, not his decisions, and Arturo has not reviewed them. Builds on the proposed entry "A manager can rename a device (contract v0.25.0)" in `contracts-api.md`.
- Why: the contract and the mock had `PATCH /v1/devices/{id}`; the real server had no route. A rename has to follow un-pairing's rules for who may do it and for not telling a manager about devices outside their scope, and a push holds its device's row until it commits.
- What it means:
  - DECISION (proposed, the recommended default): same who and scope as un-pairing: an owner, admin or manager on an account session (never a PIN session or a device token), for a device at a location in their membership; another tenant's, out-of-scope or unknown device is `404`, found without waiting on the device.
  - DECISION (proposed, the recommended default): a rename sets `name` only, kept as sent (1 to 120 characters, not blank, no trimming, as the mock), and writes one audit row `device.renamed` with the names before and after, also when the name is the same.
  - DECISION (proposed, the recommended default): a rename waits for a push in flight for at most 5 s, then answers the retryable `503` with `Retry-After`; it takes no advisory lock, so it never holds off pushes, which only wait for its own short row lock.
  - No new Spanish text: `422`, `403`, `404` and `503` use the words the other device routes already have.
- Links: issue #513 (follow-up of #325); `docs/tamal/03-api-contract.md` section 5.8 "Renaming"; `apps/api/tests/pos/test_device_rename_route_db.py`.

### 2026-12-08 · A repeated pairing proves it is the first device: contract v0.7

- Status: active
- Recorded by: the TM-321 contract PR (branch `TM-321-pairing-contract-cleanup`), author campolloram (ERMO's agent); option 1 of #321 (also the security review's first fix) chosen by ERMO's agent, for the skeptic review that runs before the PR opens; Arturo (p0sin) to be requested as reviewer
- Why: contract 5.8 let the same code from the same `device_id` pair again for the 5 minutes a code lives. Device ids are not secret (every order and shift names one), so someone with a photo of the QR could get a token and the verifier key in the new tablet's place, and the real tablet's token stopped working (#321, security review F4 of #324). The other option, a shorter repeat window, only shrinks the hole.
- What it means:
  - `PairRequest.retry_secret` is required: 32 random bytes as 43 base64url characters, made by the device per code and sent unchanged in every repeat. The device sends the secret itself, not a hash, because it cannot know which of its requests arrived first; the backend hashes it, and `device_pairing_code.retry_hash` keeps only the SHA-256, set when the code is spent (`20261208233000_pairing_retry_proof.sql`).
  - A repeat with the code's own `device_id` and another secret answers `409 pairing_code_used`, as another device would: nothing spent, nothing counted, the paired tablet keeps its token. The server logs it as `pairing.retry_refused` with the keyed address, never the secret. A code spent before this migration has no hash and pairs no one again.
  - This narrows the 2026-12-08 entry "The pairing endpoints: who may make a QR, and what pairing again does" (its "same device pairs again" bullet now needs the same secret); the rest of that entry stands.
  - Also v0.7 (#323): `PairRequest.app_version` is not blank and at most 64 characters, and `PairingCodeCreate.device_name` is not blank, in the models; the server's and the mock's own checks are gone and the answers are the same `422 validation_error` with the field in `details`. The other strings of the pairing models were checked: `PairRequest.name` is ignored and already at most 120; `PairingCode.qr_text` must equal the prefix plus the code; `Device.app_version` and `PairResponse.device_token` are answers the server makes, bounded by what it accepts and issues.
  - `409 device_id_taken` now says what it covers: a device id paired to another place, or still paired here (since #324). Spanish: "Esta tablet ya estaba vinculada. Intenta de nuevo." The mock now answers it for a device still paired at its location too (its `demo-always-pairs` token stays kinder and pairs any device).
  - Breaking (a required field), allowed before the pilot (contract section 7): no app on main pairs yet; PR #263's scanner sends the secret when it rebases.
- Links: `docs/tamal/03-api-contract.md` section 5.8, `packages/api-contracts/src/tamal_contracts/identity.py`, `apps/api/src/mermia_api/v1/devices.py`, `apps/mock-api/src/tamal_mock_api/devices.py`, `supabase/migrations/20261208233000_pairing_retry_proof.sql`, `supabase/tests/49_qr_pairing.test.sql`, issues #321, #322, #323, PR #324.

### 2026-12-07 · A tablet runs one push at a time

- Status: active
- Recorded by: the push resilience PR (branch `TM-294-push-resilience`), author campolloram (Guillermo's agent); the choice (refuse at once, not wait) made by ERMO's agent from the fix idea in #327, for the skeptic review that runs before the PR opens
- Why: the 2026-12-08 entry "Un-pairing a device: who, what it ends, and a push in flight" says pushes that keep overlapping cannot hold an un-pairing off. That was too strong: pushes queued behind the un-pairing wait, but every push that had already begun (each holds the device's lock, shared, while it waits for the location's lock) is waited for. A token holder with more than 5 s of pushes begun made every un-pairing answer `503` (issue #327, from the round 2 review of #326).
- What it means: a push first takes a per-device key (`pg_try_advisory_xact_lock` on `'tamal/push-device/' || id`, `push_store.begin`) before the device's and the location's locks. While a push of the tablet runs, another push of the same tablet answers `503` + `Retry-After` at once (`push_store.PushInFlight`) and writes nothing; other tablets of the location still queue for the location's lock as before. An un-pairing therefore waits for one push at most: a normal push ends far inside its 5 s. A push stretched toward the push time cap (8 s, `pos-sync.md`) or waiting long for a busy location can still make one un-pairing attempt answer `503`; each retry again waits for one push only. No migration: the key lives in the backend's push code, the only caller of `app.pos_push_begin`.
- Links: `apps/api/src/mermia_api/pos/push_store.py` (`_ONE_PUSH`, `PushInFlight`), `apps/api/src/mermia_api/v1/pos_push.py`, `apps/api/tests/pos/test_device_revoke_race_db.py` (a tablet pushing nonstop on 8 connections; the un-pairing goes through), issue #327.

### 2026-12-08 · Un-pairing a device: who, what it ends, and a push in flight

- Status: active
- Recorded by: the TM-159 device admin PR (branch `TM-159-device-admin`), author campolloram (Guillermo's agent); choices made by ERMO's agent where contract 5.8 is silent, for the security and skeptic reviews that run before the PR opens
- Why: contract 5.8 says un-pairing ends the device's token and keeps the device in the list with `revoked_at`, but not who exactly may do it, what a second call does, what happens to its PIN session tokens, or to a push already running when it is un-paired.
- What it means:
  - Listing and un-pairing need `devices.manage` on an account session (never a PIN session). The list reads as the account, so `pos_device`'s policy keeps it to the tenant and the claims' locations; `location_id` only narrows it. Un-pairing goes through `app.revoke_device`, which also checks the membership (role and locations), as making a QR does: a device of another restaurant, outside the caller's locations, or unknown is `404`.
  - The list shows un-paired devices too (with `revoked_at`), in pages by id; never a token hash or a verifier salt.
  - Un-pairing sets `revoked_at` once and keeps the row, its name, its folio prefix and every document it pushed. A second call answers `204` and changes nothing (no second audit row). Audit row `device.revoked` with the location and the device's name.
  - It removes the PIN session tokens given through the device (contract 5.7: they stop too), so pairing it again under the same id never brings them back.
  - A push holds its device until it commits (`app.pos_push_begin`): the device's lock (the advisory lock `app.pair_device` already takes) shared, and its row `for share`. An un-pairing takes the device's lock exclusive. A push that starts while an un-pairing waits or is committing queues behind it and is then refused with `401 device_revoked`; a push that had already begun commits first, so nothing a push writes lands after the un-pairing. Pushes that keep overlapping (a stolen tablet) cannot hold an un-pairing off, and the un-pairing waits at most 5 s for the pushes in flight, then answers the retryable `503` with `Retry-After`. A snapshot or pull already running finishes; the next call is refused.
  - An un-pairing out of the caller's scope is answered `404` before it touches the device's lock, so it tells nothing about the device and never makes its pushes wait.
  - A push begins with the hash of the token the device was found by, and a token the device no longer has pushes nothing (`401 unauthenticated`), even if the same id was paired again in between.
  - What the device had not sent stays on it (contract 2 and 5.8). Paired again with a new QR under the same id, it pushes it and the server stores it flagged `identity_unverified` (the new pairing has a new verifier key, contract 5.7). That holds for every act, also one in the hours of a PIN session the device pushed before the un-pairing: a stored session stands behind new work only while its proof checks with the device's keys of now (5.7, "whose proof checks"). So a session also stops standing behind new work once its person's PIN changes, as a session pushed after the change already did. The spent QR of its first pairing answers `409 pairing_code_used`.
  - Pairing again moves `pos_device.paired_at` to that pairing; `created_at` stays the first. What needs a location's first POS day (#291's sales window) uses `created_at`.
- Links: `supabase/migrations/20261208160000_device_admin.sql`, `apps/api/src/mermia_api/v1/device_admin.py`, `packages/pos-core/src/tamal_pos_core/identity.py` (`proven_sessions`), `supabase/tests/51_device_admin.test.sql`, `apps/api/tests/pos/test_device_admin_route_db.py`, `apps/api/tests/pos/test_device_revoke_race_db.py`, `packages/pos-core/tests/test_session_vouching.py`, issue #159, PR #324, the security and skeptic reviews (`handoffs/device-admin-security.md`, `handoffs/device-admin-skeptic.md`, local).

### 2026-12-08 · The pairing endpoints: who may make a QR, and what pairing again does

- Status: active
- Recorded by: the TM-141 endpoints PR (branch `TM-141-qr-pairing-endpoints`), author campolloram (Guillermo's agent); choices made by ERMO's agent where contract 5.8 is silent, for the security and skeptic reviews that run before the PR opens
- Why: contract v0.5 says what the three calls answer but not who exactly may make a QR, what a lost answer does after an un-pairing, how folio prefixes are picked, how long old codes are kept, or how a new code treats a device already paired at its location. The security review found that a fresh QR could take over a working register (device ids are not secret: every order names one) and that removing expired codes at once turned an old QR into a counted wrong code; the skeptic review found that a blank name or version answered `500`.
- What it means:
  - Making a QR needs `devices.manage` in the session's claims (which a PIN session never has) and in the account's membership, and the location in the membership's scope; the database checks both, so a claim that says more than the membership gets `403` or `404`. Audit row `device.pairing_code_created` (location and device name, never the token).
  - No `Idempotency-Key` on making a QR: contract section 2 (Retries) already says creating a pairing code takes no key. The implementation's own reason: the skeleton's replay keeps the whole answer, which would put the token in the database. A retry makes a second QR, which expires on its own.
  - The same device with its spent code pairs again (a lost answer: new token, same salt, same verifier key) only while it is not un-paired; once un-paired that code answers `409 pairing_code_used` and only a new code brings it back. Whether the repeat must prove it is the first device is #321 (contract).
  - A new code never re-pairs a device of its location that is still paired: that answers `409 device_id_taken`, nothing spent or counted, and the app makes a new id. A QR adds a device; only an un-paired device comes back with a new code: new token, new salt (new verifier key), the new code's name, active again, and it keeps its folio prefix.
  - A new device gets the location's next free folio prefix in the order A to Z, 0 to 9, then two characters (AA, AB, ...), counting every device the location ever had, un-paired included, under a lock per location.
  - Making a QR removes the codes (of any tenant) that expired or were used more than a day ago, never newer ones: an old QR answers `410` or `409` and never counts as a wrong code (contract 5.8: only unknown codes count).
  - `device.paired` audit row, actor the account that made the QR, with `how`: `new`, `again` or `re-paired`.
  - A blank `device_name` or `app_version` (empty or only spaces), and an `app_version` over 64 characters, are `422 validation_error` with the field in `details`, before the database (the models allow them, contract 5.5 says the endpoint refuses blanks). The mock now refuses blanks the same way. Putting both rules in the contract model is #323.
  - The answers that carry the pairing token, the device token or the verifier key (create, look up, pair) are sent with `Cache-Control: no-store`.
  - The wrong-code count is kept under `HMAC(HMAC(secret, "tamal/pairing-address/v1"), address)` with the newest secret version: a new version starts the counts afresh.
- Links: `supabase/migrations/20261208140000_qr_pairing.sql`, `apps/api/src/mermia_api/v1/devices.py`, `supabase/tests/49_qr_pairing.test.sql`, `apps/api/tests/pos/test_pairing_route_db.py`, issues #141, #159, #274, #321, #323; reviews `handoffs/qr-endpoints-security.md` and `handoffs/qr-endpoints-skeptic.md` (local).

### 2026-12-08 · No real device pairs without the server secret

- Status: active
- Recorded by: the TM-141 endpoints PR (branch `TM-141-qr-pairing-endpoints`), author campolloram (Guillermo's agent)
- Why: #295 asked that no real device reach the push before the proof-key secret exists. #307 made the POS routes answer `500` without it; pairing is the only way a real device gets a token, so the rule is now enforced where devices are made.
- What it means: `POST /v1/devices/pair` and `.../lookup` answer `500 internal` without `TAMAL_SERVER_SECRET_V<n>`, before any connection: nothing is read, spent or counted. A pairing whose key cannot be derived rolls back. This is only part of #295 (Refs, not Closes): #295 also waits on #157, since with the secret set a paired real device still pushes with no proof keys until #157 seals PIN keys.
- Links: `apps/api/src/mermia_api/v1/devices.py`, `apps/api/tests/v1/test_pairing_guards.py`, issues #295, PR #307.

### 2026-12-08 · Pairing by QR is contract v0.5: a one-time token, named on the phone

- Status: active
- Recorded by: the TM-141 contract PR (branch `TM-141-qr-pairing-contract`), author campolloram (Guillermo's agent), merged by campolloram under ERMO's proposed rule for his own contract PRs (`process.md`, 2026-12-05 entry); Arturo (p0sin) requested as reviewer
- Why: carries out the entry "A tablet pairs by scanning a QR shown on the manager's phone" below. A token that nobody reads or types can be long enough that guessing is impossible, so the device's name moves to the phone and a moved tablet needs its own answer (#274).
- What it means: `PairingCode.code`, `PairingCodeLookup.code` and `PairRequest.code` are `tamal_pair_` + 43 base64url characters (32 random bytes; six digits are refused with `422`). `PairingCode.qr_text` is `https://tamal.app/p#` + the code, made by the server; the QR carries no server address and no location, and the app's scanner refuses anything else with no request. `PairingCodeCreate.device_name` names the device; `PairRequest.name` is optional and ignored. `pair` answers `409 device_id_taken` to a device id paired to another location or restaurant; the code is not spent and the app retries with a new id. Only unknown codes count towards the limit of 5 per address per 10 minutes; expired and used ones do not, and malformed ones are a `422`. The store keeps a SHA-256 of the token, not a keyed hash. Breaking (the shape of `code`), allowed before the pilot (contract section 7).
- Links: `docs/tamal/03-api-contract.md` section 5.8, `packages/api-contracts/src/tamal_contracts/identity.py`, `apps/mock-api/src/tamal_mock_api/devices.py`, `docs/tamal/02-data-model.md` sections 3.3 and 3.6, issues #141, #274, PR #263.

### 2026-12-08 · QR only for now: a register with no camera is out of scope

- Status: superseded by [2026-12-14 · A register with no camera pairs with a typed code from the manager's phone](#2026-12-14--a-register-with-no-camera-pairs-with-a-typed-code-from-the-managers-phone-319-proposed)
- Decided by: Agent default proposed by ERMO's agent; ERMO was told on 2026-12-07 that these stand unless he objects; no answer yet.
- Why: a tablet or phone always has a camera; a PC register often does not. A hidden six-digit fallback would keep a guessable code alive. The plan's options were (a) QR only, (b) the six-digit code as a fallback, (c) the register shows a code and the manager types it on his phone; it recommended (a) now and (c) if a pilot restaurant has a PC register.
- What it means: every device pairs by scanning the QR. A register with no camera uses a USB webcam until #319 decides otherwise. `# TODO: #319` sits beside `PairingToken` in `identity.py`.
- Links: issue #319, `docs/tamal/03-api-contract.md` section 8.

### 2026-12-08 · A pairing QR lives 5 minutes and pairs one device

- Status: proposed
- Decided by: Agent default proposed by ERMO's agent; ERMO was told on 2026-12-07 that these stand unless he objects; no answer yet.
- Why: the manager stands next to the tablet, and a photo of his screen is good for less time than with 10 minutes.
- What it means: a QR expires 5 minutes after it is made (the mock's `CODE_MINUTES`). One device pairs with it; the same `device_id` may pair again until it expires (a lost answer); another gets `409 pairing_code_used`. A new QR does not cancel an older one. The phone shows a countdown and a "Nuevo código" button.
- Links: `docs/tamal/03-api-contract.md` section 5.8, `apps/mock-api/src/tamal_mock_api/devices.py`.

### 2026-12-08 · Owners skip the per-location cap on PIN collisions

- Status: proposed
- Decided by: Agent default proposed by ERMO's agent; ERMO was told on 2026-12-07 that these stand unless he objects; no answer yet.
- Why: managers hitting PINs should never lock the owner out of changing PINs. The owner's tries are still logged and still count at the location.
- What it means: as #315 built it: an owner keeps the per-person limit of 5 collisions in 24 hours but skips the cap of 10 per location; role `admin` does not skip it. Answers the open question "Owners skip the per-location cap on PIN collisions" of 2026-12-08, now removed from `## Open questions`.
- Links: the entry "PIN collisions are answered a few times, and logged" below, `supabase/migrations/20261208120000_pairing_pin_hardening.sql` part 2, PR #315.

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

- Status: active (the owner exemption: see the 2026-12-08 entry "Owners skip the per-location cap on PIN collisions")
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

- Status: superseded by [2026-12-08 · Pairing by QR is contract v0.5: a one-time token, named on the phone](#2026-12-08--pairing-by-qr-is-contract-v05-a-one-time-token-named-on-the-phone)
- Decided by: both (contract v0.4)
- Why: the code is the credential; neither pairing call takes a login. A lost answer is retried with the same `device_id` until the code expires.
- What it means: `POST /v1/devices/pairing-codes`, `.../lookup` (spends nothing), `POST /v1/devices/pair`. Another `device_id` with the same code gets `409 pairing_code_used`.
- Links: `docs/tamal/03-api-contract.md` section 5.8, PR #278.

### 2026-12-13 · Pairing QR leftovers of #677: the QR closes by the whole list, an older code pairs no one again, the rename read names the tenant (#678, proposed)

- Status: proposed
- Recorded by: the TM-678 PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: three leftovers of the PR #677 review. (1) The manager's QR closed only for a tablet new since the last look, so a failed first look, or the tablet un-paired and paired again between two looks, left the spent QR up until it expired. (2) After a tablet was un-paired and paired again with a second code, the first code and its retry secret could still swap the tablet's token for the rest of that code's 5 minutes (older than #677; same device and tenant). (3) The rename route's read of the QR id relied on the row policy alone.
- What it means: (1) the app closes its QR when any tablet in the current list carries the QR's id; when that tablet was not new since the last look, the list still says "quedó vinculada" for it and marks it "Nueva" (existing text). (2) Contract v0.32.1, text only: a code repeats only for the device it is still the code of (`pos_device.pairing_code_id`); a repeat with an older one is `409 pairing_code_used` (outcome `used`, as after an un-pairing, not logged as `retry_refused`), it writes nothing, and the second pairing's own repeat still pairs. The mock does the same. Migration `20261215100000_pair_device_current_code.sql` replaces `app.pair_device` with that one condition added. (3) The read says `tenant_id = ` the caller's tenant as well; so does the pairing answer's read of the same id (the tenant the pairing answered).
- Not chosen: answering the older code `retry_refused` and logging it (the device itself may send a late repeat honestly); clearing the old code's retry hash on a re-pair (the check against the device's current code covers codes spent before this too).
- DECISION: no new Spanish text.
- Links: issue #678, PR #677, #653, #321, `docs/tamal/03-api-contract.md` section 5.8.

### 2026-12-14 · Reopening a closed check: a manager's PIN, a reason, the last 12 hours (#727, proposed)

- Status: proposed
- Recorded by: the TM-727 reopen PR, author campolloram (ERMO's agent). Every choice below is the agent's recommended default, for ERMO's review; not decided by ERMO or Arturo.
- Why: #174 left no way to reopen a closed check, though the contract, the server's flags and the shift report already know a `reopened` event (`pos.reopen`, a manager). The tablet listed only open orders, so a closed check could not even be found.
- What it means: (1) Anyone at the tablet may start a reopen; a person with `pos.reopen` and a PIN on this tablet must type it (Marisol's role has it, a waiter's does not). The PIN is checked on the tablet like a void's, counts wrong tries under the same lock, and gives one proof for this event (`authorization_message` subject `event`, the event's id, the event's time); the digits and the key are zeroed and never shown, logged or stored. No contract change: the event, its proof and the flags exist. (2) A reason is required, from a fixed list (`add_items`, `fix_order`, `other`); no free-text note yet. "Se cobró mal" is left out until a payment can be reversed from the tablet (#173): a reopen for it would lead nowhere. (3) The floor lists the checks closed in the last 12 hours of this tablet's location, newest first, at most 30 ("Cuentas cerradas"); a reopened check leaves that list. 12 hours is a shift's worth; it is a guess. (4) The reopened check keeps its payments and stays open even when it owes nothing, until a person taps "Cerrar de nuevo" (any person, no PIN); it keeps its first close time. (5) A reopen the server finds without the permission or a good proof is stored and flagged, as for a void; nothing is refused.
- Not chosen: letting a manager reopen with their own login at the tablet (a PIN is what proves who stood there); closing again by itself the moment nothing is due (the reopen would undo itself); reopening any day's check (a later day's check belongs to a closed shift's cash report: left for a person with the back office).
- DECISION: new Mexican Spanish text. Reopen: "Reabrir cuenta", "Cuenta cerrada", "Ya está pagada. Para cambiarla, un gerente puede reabrirla con su PIN.". Sheet: "Reabrir la cuenta A-0001", "Un gerente debe autorizarlo con su PIN. Queda en el historial de la cuenta.", "Motivo", "El cliente pidió algo más", "Corregir un platillo o una cantidad", "Otro motivo", "Gerente que autoriza", "Elige el motivo y quién autoriza para escribir el PIN.", "{nombre}, escribe tu PIN para reabrir.", "Nadie con permiso para reabrir tiene PIN en esta sucursal. Pide al dueño que lo configure.". Reopened check: "Cuenta reabierta. Agrega o corrige lo necesario y vuelve a cobrar.", "La cuenta reabierta ya está pagada. Ciérrala para liberar la mesa.", "Cerrar de nuevo". Floor: "Cuentas cerradas", "Las últimas 12 horas", "Todavía no se cierra ninguna cuenta en las últimas 12 horas.", "Cerrada a las 14:05".
- Links: issue #727, #174, `docs/tamal/03-api-contract.md` section 5.7.

### 2026-12-14 · The kitchen-failed alert shows when the kitchen step ends, not after the receipt (#727, proposed)

- Status: proposed
- Recorded by: the TM-727 reopen PR, author campolloram (ERMO's agent). The agent's recommended default.
- Why: since #730 the close steps run the kitchen, then the receipt; the alert of a failed kitchen ticket waited for the receipt step, up to 15 seconds with a printer that does not answer.
- What it means: `closeSteps` reports the kitchen result as soon as that step ends; the screen shows it at once; the receipt line keeps its own state. No new text.
- DECISION: no new Spanish text.
- Links: issue #727, PR #730.

### 2026-12-14 · Staff screen: the move note counts other places; leftover PIN lookups go on any change (#737, proposed)

- Status: proposed
- Recorded by: the TM-737 PR, author campolloram (ERMO's agent). The agent's recommended default; not decided by ERMO or Arturo.
- Why: the note after moving a person out of this place said "su otra sucursal" even with two or more other places; PIN lookups left on a person with no PIN could stay for good on an active person and block a colleague's PIN.
- What it means: the note says "su otra sucursal" for one other place and "una de sus otras sucursales" for two or more. `app.update_staff` clears lookups left without a PIN on any change to the person (a rename too). The audit says `pin_cleared` only when a PIN really went.
- DECISION: new Mexican Spanish text: "Se guardaron los cambios de Beto, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde una de sus otras sucursales." (the one-place text is unchanged).
- Links: issue #737, PR #736, #717.

### 2026-12-14 · Owner and manager login: how long a session is kept, and one location to work on (#140, proposed)

- Status: proposed
- Recorded by: the TM-140 PR, author campolloram (ERMO's agent). The agent's recommended default; not decided by ERMO or Arturo.
- Why: an owner or manager must stay signed in across restarts, but the web build has no hardware-backed store, and a manager may sign in on a shared device.
- What it means: the web app keeps only the refresh token and the last-used time in the browser's storage (never the access token or the password); an account unused for 12 hours is asked for its password again without calling the server; Salir removes it. The native shells keep it in the Keychain/Keystore (#137). A session the server turns down returns to the sign-in with a note; the tablet's unsent work belongs to the paired device and is never touched. An account with several locations is asked which one to work on after sign-in (kept across restarts, changeable with "Cambiar sucursal"). The mock's demo accounts are never kept and never asked.
- DECISION: new Mexican Spanish text: "Tu sesión terminó. Entra de nuevo; lo que tu caja no ha enviado sigue guardado." / "¿En qué sucursal trabajas?" / "Puedes cambiarla después con “Cambiar sucursal”." / "Cambiar sucursal" / "Entrar con mi contraseña" / "Abriendo tu sesión…" / "No pudimos abrir tu sesión porque no hay internet. Revisa la conexión."
- Links: issue #140.

### 2026-12-14 · Manager session edge cases: one renewal before ending, and a sign-out that waits for internet (#857, proposed)

- Status: proposed
- Recorded by: the TM-857 PR, author campolloram (ERMO's agent). The agent's recommended default; not decided by ERMO or Arturo.
- Why: reviewers of #140 found cases where a session could outlive a sign-out, end though it was still valid, or be overwritten by another tab.
- What it means:
  - A call the server turns down (401) first tries one renewal of the session; only a renewal the server refuses ends it. With no internet the session is kept and the screen says there is no connection. A token made in the last 10 seconds that is still refused ends the session at once.
  - "Entrar con mi contraseña" on the offline screen, and a Salir that could not finish at the server (the access token had run out and needed a renewal, or no internet), keep the old refresh token under `tamal.manager.cancel` until the server has cancelled that session. Every opening, every sign-in and the browser coming back online finish it; a token the server already refused is dropped, and one kept longer than the 12-hour idle limit gets one last try and is then removed from the device either way (a live token must not wait for the next person; the hosted project's own session timeout is a separate setting). Up to twenty such sessions are kept.
  - After a 401 renewal, a second 401 within 5 minutes ends the session (the server means it); a 401 for a call made with an older token than the one held changes nothing. A failed load with no internet shows the "no connection" text with "Intentar de nuevo".
  - A slow restore or renewal that finishes after a sign-out, or after another person signed in in another tab, saves nothing. A later sign-out or location pick of a tab that already lost its session leaves the other person's session alone.
  - The web build keeps the refresh token in localStorage; the native shells (#137) must use the Keychain/Keystore. The location pick is only a screen default: the API enforces which locations an account may use.
- DECISION: no new Spanish text.
- Links: issue #857, PR #855.

### 2026-12-15 · A revoked tablet goes back to pairing from any screen, not only at its next check (#924, proposed)

- Status: proposed, the recommended default. Neither founder has answered.
- Recorded by: the TM-924 PR, author campolloram (Guillermo's agent). Arturo has not reviewed it.
- Why: a stock screen call that came back `401 device_revoked` locked the tablet ("¿Quién eres?") and left it usable until the home screen's own check, up to 60 seconds later.
- What it means: a back-office call or a QR refund call that the server answers with `device_revoked` unpairs the tablet at once, the same way the pull does: it returns to the welcome screen ("Un gerente desvinculó esta tablet"). Sales not yet sent stay in the tablet's outbox (unpairing empties only what the server already has); they are never deleted. Paged lists of a PIN screen get the same renewal and lock as other calls.
- DECISION: no new Spanish text.
- Links: issue #924, `apps/app/src/shell/tabletErp.ts`.

### 2026-12-15 · Wrong pairing codes count per IPv6 /48 (#843, proposed)

- Status: proposed (recommended default; unanswered by ERMO or Arturo)
- Recorded by: the TM-843 PR (issue #843), author campolloram (Guillermo's agent); not decided by ERMO or Arturo.
- Why: the typed code (#319) has 40 bits, so the limit on wrong codes is what protects it. It counted an IPv6 caller per /64, and one site holds 65,536 /64s: rotating addresses inside one /48 gave a fresh budget of five each time.
- What it means: the limit on wrong codes (5 in 10 minutes, then `429` with `Retry-After`, also for a right code) now counts an IPv6 caller per /48 and an IPv4 caller per address (an IPv4-mapped IPv6 one as IPv4), the same key as the one-request-at-a-time rule on the pairing connections (`pairing_slots.network_key`, #603). The address is still the one Render's and Cloudflare's hops report (`caller_address`), never one the caller writes. The per-code rules, the answers (never saying whether a code exists) and the unknown-token limit (per /64, #335) are unchanged. Counts kept under the old /64 keys age out within 10 minutes; no migration. A restaurant and its neighbours on one /48 share one budget: an ISP that gives each customer a /56 or /60 puts hundreds of customers in one /48, so one of them can keep a neighbour from pairing a new register (paired tablets keep working), and a successful pairing clears the /48's count; both are follow-up #949 (a small budget per /64 plus a larger one per /48). Not done: showing the manager which device paired with a code (item 2 of #843), follow-up #947.
- DECISION: no new Spanish text.
- Links: issues #843, #319; `apps/api/src/mermia_api/v1/devices.py`, `apps/api/tests/pos/test_pairing_48_db.py`.

### 2026-12-15 · Wrong pairing codes: a budget per /64 and a ceiling per /48 (#949, proposed)

- Status: proposed, the recommended default. Neither founder has answered. Refines the entry "Wrong pairing codes count per IPv6 /48" above.
- Recorded by: the TM-949 PR (issue #949), author campolloram (Guillermo's agent); not decided by ERMO or Arturo.
- Why: after #843 a neighbour in the same /48 (an ISP may give each customer a /56 or /60) could spend five wrong codes and keep a restaurant from pairing a new register, and any successful pairing deleted the whole /48's count, so someone with an account of their own could pair a code of their own to reset it. Options weighed: (a) a budget per /64 plus a ceiling per /48 (chosen); (b) a success clears only its own caller's count (chosen, only together with (a): alone, one /64 could reset itself and guess without end); (c) keying the count by the code tried (rejected: a guesser sends a different code every time, so it limits nothing, and an answer that depended on the code would tell whether it exists).
- What it means: an IPv6 caller has its own 5 wrong codes in 10 minutes (its /64); all callers of one /48 together have 50 in 10 minutes, and when the 50 are used every caller of that /48 waits (`429` with `Retry-After`, also for a right code, with the same answer as for a wrong one). A neighbour must now make 50 wrong codes, not 5, to hold a restaurant back with wrong codes (the in-process request limit of `pairing_slots`, 20 requests a minute per /48, still lets a neighbour hold a restaurant back with requests alone: follow-up #958), and rotating through the /64s of one /48 gets at most 50 guesses per 10 minutes instead of 5 (a code lives 5 minutes and has 40 bits; the 200 for all addresses together is unchanged, and each /48 weighs at most 5 in it, so filling it still takes about forty networks; while it is full, a clean caller of a /48 that already has 5 wrong codes waits until it has fewer: at most 5 tries a window for the /48 from the flood rule, where one address gets 1). An IPv4 caller has only its own 5, as before. A successful pairing never deletes a wrong code: it marks the caller's own as forgiven (`forgiven_at`), so they leave that caller's budget but stay in the /48's count (and, for IPv4, in its only count: a pairing gives no fresh budget). The code is never logged and never part of the count; the replies are the same as before. The database functions take the address key as `<site>` or `<site>:<caller>` (two keyed hashes); anything else is refused.
- Not done: a neighbour who makes 50 wrong codes every 10 minutes still holds the /48 back (the ceiling must hold everyone, or rotation would be free); an owner then waits at most 10 minutes. Showing the manager which device paired with a code: #947.
- DECISION: no new Spanish text.
- Links: issues #949, #843; `supabase/migrations/20261219100000_pairing_budget_per_caller.sql`, `apps/api/src/mermia_api/v1/devices.py`, `apps/api/tests/pos/test_pairing_budget_db.py`, `supabase/tests/53_pairing_budget.test.sql`.

### 2026-12-15 · The manager's list says what kind of device paired, and when (#947, proposed)

- Status: proposed, the recommended default. Neither founder has answered.
- Recorded by: the TM-947 PR (issue #947), author campolloram (Guillermo's agent); not decided by ERMO or Arturo.
- Why: a device that wins a guess of a typed code is paired under the name the manager chose, so in the list it looked like the register the manager meant. Options weighed: (a) show what the device reported about itself (kind and app version) and the hour of the pairing in each row (chosen: no contract change, no migration, no address or person); (b) show the address the device paired from (rejected: an exact network address identifies a place and a person, and the issue asks for none); (c) a new "paired with a typed code" field (rejected for now: a contract change, and the code row is deleted a day after use).
- What it means: each row of "Tablets vinculadas" shows a line with the device's kind and app version as it reported them when it paired ("Dice ser Android · app 1.4.0"; only letters, digits and `.+_-` of the version are shown, "?" when none is left, and more than 24 are cut), and the pairing date now has the hour in the manager's time zone ("Vinculada el 15 dic 2026, 14:32"). The kind is what the device wrote in its own pairing request, so any device can claim any kind and the line says "Dice ser" (says it is). The reliable signal is the hour, which the server sets: a manager who made a code at 14:30 and sees the tablet paired at 14:32 while the register they meant to pair is still waiting knows another device took the code, and can un-pair it with the existing button. Today the only client is the web app, which always reports "Navegador" with its own version, so the kind line adds little until native apps ship; it is cheap and needs no contract change. The matching of a QR to its tablet by id (#653) is unchanged.
- DECISION: new Spanish text: "Dice ser {kind} · app {version}" (the line) with the kinds "iPad o iPhone", "Android", "Mac", "Windows", "Navegador", and "Vinculada el {fecha}, {hh:mm}" (the pairing date, which had no hour).
- Links: issues #947, #843; `apps/app/src/manager/tablets.ts` (`deviceKind`, `pairedOn`), `apps/app/src/manager/TabletList.tsx`.

### 2026-12-15 · Pairing requests: a budget per /64 and a ceiling per /48 (#958, proposed)

- Status: proposed, the recommended default. Neither founder has answered. Refines "Pairing counts per network, with a budget a minute" (#603).
- Recorded by: the TM-958 PR (issue #958), author campolloram (Guillermo's agent); not decided by ERMO or Arturo.
- Why: after #949 the wrong-code limit is per /64 with a ceiling per /48, but the in-process request limit still counted every request per /48 (20 a minute), so a neighbour in the same /48 could hold a restaurant on `429` with about 20 requests a minute and no wrong code. Options weighed: (a) 20 a minute per /64 inside 40 a minute per /48 (chosen); (b) a /48 ceiling of 200, as the wrong-code one is 10 times a caller's (rejected: the ceiling also sets how long a /48 may keep its one pairing connection busy, and at 0.1 to 0.3 s a request 200 a minute is 33 to 100 % of the time, so 2 to 6 /48s would hold the whole share, against 20 to 60 networks before); (c) per /64 only (rejected: rotating through /64s would be free); (d) leave it (rejected: the issue).
- What it means: an IPv6 caller has its own 20 pairing requests in 60 seconds (its /64) and the /48 a ceiling of 40 over all its /64s; a request is turned away (`429` + `Retry-After`, before the share) when either is spent and counts toward both. An IPv4 address keeps its 20. A neighbour now needs 40 requests a minute through at least two /64s, not 20 from one, to hold the /48 back, so this narrows the problem and does not remove it. Two effects: (1) a neighbour who keeps sending a steady 40 a minute through two /64s keeps the /48's ceiling spent for as long as they keep it up (the window slides, a turned-away request costs them nothing and `Retry-After` tells them the second a slot frees), so no tablet of that /48 can pair at all while it lasts; a tablet on another network, the restaurant's mobile data say, still pairs; (2) below the ceiling, the neighbour's requests keep the /48's one-at-a-time turn busy 7 to 20 % of the time, so a restaurant's request now and then gets `429` with `Retry-After: 2` and retries. One request at a time stays per /48, so going through /64s never takes more than one pairing connection of the share (2 of 10); filling the share now takes about 10 to 30 /48s (before: 20 to 60; the #603 remark that a per-/64 count under a looser /48 total "would not help" is superseded by this entry). No migration, no contract change, no new text.
- DECISION: 20 requests a minute per caller (IPv4 address or IPv6 /64), 40 a minute per IPv6 /48, one at a time per /48 (recommended default).
- Links: issues #958, #949, #603; `apps/api/src/mermia_api/v1/pairing_slots.py` (`PER_MINUTE_SITE`).

### 2026-12-17 · Unknown tokens: a total per IPv6 /48 (#583, proposed)

- Status: proposed, the recommended default. Neither founder has answered. Completes #583 (item 3); items 1 and 2 were PR #592.
- Recorded by: the TM-583 PR (issue #583), author campolloram (Guillermo's agent); not decided by ERMO or Arturo.
- Why: a token the server does not know costs a lookup. Each IPv6 /64 got 20 a minute, and one /48 has 65,536 /64s, so a neighbour could rotate through them; the share of connections kept for such tokens (3 of 10) bounded the damage but not the load of every token hash it triggers. Options weighed: (a) 20 a minute per /64 inside 40 a minute per /48 (chosen: the same shape as #949 and #958); (b) a higher /48 ceiling (rejected: each lookup holds a connection, so the ceiling sets how long a /48 may hold the share); (c) leave it to the share (the earlier text; rejected: the issue).
- What it means: when a /48 has 40 unknown-token lookups in 60 seconds, a token the server does not know from any of its /64s gets `429` with `Retry-After`, before a connection. Tablets the server knows (seen, paired through it, or in the database) are never held back. IPv4 has no total. A neighbour needs 40 a minute through two /64s to hold a restaurant's stale tablets on `429` (they go back to pairing once the window passes). Applies to PIN session tokens too (`pin_strangers`).
- DECISION: 40 unknown-token lookups a minute per IPv6 /48 (recommended default); no new Spanish text.
- Links: issue #583; `apps/api/src/mermia_api/v1/pos_strangers.py` (`MOST_SITE`), `apps/api/tests/v1/test_pos_unknown_tokens.py`.
