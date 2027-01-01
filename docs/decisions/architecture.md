# Architecture

Owner: both founders. The ten decisions T1 to T10 live in `docs/tamal/01-architecture.md`. This file links them and records changes after 2026-12-02. It does not copy them.

## Now

Status (2026-12-07): T1 to T10 accepted on 2026-12-02; T3 holds only while the Android tablet check H2 holds.

- 2026-12-07: T1 to T10 are accepted (#119, merged in #278 on 2026-12-03). T3 is conditional on the mid-range Android tablet check (H2).
- 2026-12-07: the client stack spike (#138, PR #245) is open. `docs/tamal/04-client-stack.md` does not exist on main yet. No physical tablet or printer was used in the spike.
- 2026-12-07: the domain `tamal.app` and the bundle id `app.tamal` are recorded in T2 (#302). Issue #130 is closed (2026-12-07); the IMPI trademark filing is tracked outside GitHub by Arturo.
- 2026-12-08: TM-313 (branch `TM-313-reproject-job`): scheduled jobs run in a background thread of the API service, off unless the host sets `TAMAL_HOURLY_JOBS=on`; Procrastinate (`docs/kickoff/09-architecture.md` section 7) is still not wired in. Proposed: entry "Hourly jobs run in the API service" below.
- 2026-12-13: PR #245 merged as documentation only: `docs/tamal/04-client-stack.md` is on main with status "proposed". The proof code (shells, printer plugin, ESC/POS encoder, SQLite drivers) stays in PR #245's commit `54c7724e258d306ecd019870f1bdf3ce09f548f7`, because main's `apps/app` is the later web client (#141) and the shells, SQLite and printing return with their own tickets (shells under #137, printing in #167 under #160). Recorded by ERMO's agent; T3 is unchanged and H2 has not run.
- 2026-12-29: the app shell has two layouts and two sides, the office and the point of sale (#2054, on main once its PR merges; `docs/tamal/05-app-shell.md`).
- 2026-12-13: on main: the app shell (#139, PR #666), proposed. `apps/app` has a navigation built from `GET /v1/me` (modules by permission, loaded per family), four layouts by container width and a connectivity store, on main's sign-in, PIN session and routing. PR #252 is closed in its favour. Five product questions are open in `docs/tamal/05-app-shell.md` section 7. No native shell yet (#137).
- 2026-12-13: in this PR (#159, second slice, no contract change, no migration), proposed: the manager's side has the floor screens, "Menú > Salón y mesas" (areas and tables: add, rename, reorder, archive) and "Menú > Estaciones" (add, rename, change kind, archive), on the existing `/v1/floor/*` and `/v1/stations` routes. Staff, PINs and the menu editor (#158) are not built yet. Entry "The manager sets up the floor and the stations" below.
- 2026-12-13: in this PR (#159, staff slice, no contract change, no migration), proposed: "Personal > Equipo" on the manager's side lists the people of a location and adds a person with a role and an optional PIN, changes the name or the role, sets or replaces the PIN and deactivates, on the existing `/v1/staff` and `/v1/staff/{id}/pin` routes (#157, #557). Entry "The manager runs the team from the app" below.
- 2026-12-13: in this PR (TM-694, items 2 to 4 of #694; contract v0.34.0, one migration), proposed: the staff list gets a "Dados de baja" view and a manager can bring a person back, which clears their PIN; adding a location asks before it removes the PIN; `Staff.editable` hides edit buttons the server would refuse. Entry "Staff: bringing people back, places and who is editable" below.
- 2026-12-14: pay-at-table plan (TM-868, proposed; on main once its plan PR merges): guest page in the API service, provider adapter, server-made payment facts. Entry "Pay at the table: hosted checkout, provider adapter, server-made payment facts" below. Nothing built.
- Waiting on: hardware checks (H2 and others) before T3 is final.

## Open questions

### 2026-12-02 · Does the Android tablet check H2 pass?

- If not, T3 is reopened. Decides: Guillermo. Discussed: `docs/tamal/01-architecture.md` T3, PR #245.

### 2026-12-07 · Stay public or private?

- T1 says "decide on purpose whether it stays public". PR #269 (2026-12-02) records the repo as private, but `CLAUDE.md` (line 11), `docs/tamal/00-roadmap.md` (line 7), `docs/tamal/01-architecture.md` (T1) and `docs/process/ticket-guide.md` (banner) still say public. Decides: both. Found while seeding this log.

## Decisions

### 2026-12-14 · Pay at the table: hosted checkout, provider adapter, server-made payment facts

- Status: proposed (recommended default; neither founder has reviewed it)
- Recorded by: ERMO's agent, planning lane for TM-868.
- Why: pay-at-table is in launch scope (`product-scope.md`, 2026-12-14); it adds the first guest-facing page, the first money taken outside a tablet, and the first order facts made by the server.
- What it means:
  - The guest page and `/v1/guest/*` are served by the API service, with no login; a per-table token (128 random bits, stored as a hash, rotatable and revocable) sits in the QR URL's fragment.
  - The guest reads the server's merged copy of the order. A checkout starts, and is captured, only when every recently seen device of the location has pulled in the last 90 seconds with an empty outbox (pulls report their outbox).
  - A provider adapter interface (Stripe first, Mercado Pago as the fallback), hosted checkout only: no card data reaches Tamal (PCI SAQ A).
  - One active checkout per check, a 10-minute hold, authorize then capture: under the order's lock the server re-reads what the check owes and writes the payment before it captures; a double charge the server could not see ends as `sync_conflict` and a manager refund.
  - The payment is a `Payment` (`method: qr`) made by the location's system actor and system device, with an id fixed when the checkout started, merged through `merge_push` like a push (proof checks off for the server's own fact); captured money is never refused. Provider events are matched only by the provider's own ids, with the restaurant's account checked.
- Links: TM-868, `docs/tamal/09-pay-at-table.md`, `docs/tamal/03-api-contract.md` section 9.

### 2026-12-14 · Staff screen follow-ups: a person moved away from a place

- Status: proposed (recommended default; neither founder has reviewed it)
- Recorded by: this PR (TM-717, issue #717), author campolloram (Guillermo's agent). Not decided by Arturo.
- Why: the review of PR #716 found that a manager who removes the current place and adds another to a person with a PIN is told nothing about the PIN the API just cleared, because the person leaves the list.
- What it means: the screen says the PIN was cleared and that the new one is set from the person's other place. The API also treats lookups left without a PIN as a PIN to clear, and the mock clears `has_pin` as the API does.
- DECISION (copy, proposed): "Se guardaron los cambios de Rosa, que ya no está en esta sucursal. Su PIN se borró: ponle uno nuevo desde su otra sucursal."
- Links: issue #717, PR #716.

### 2026-12-13 · Staff: bringing people back, places and who is editable

- Status: proposed (recommended default; ERMO was told and did not object; neither founder has reviewed it)
- Recorded by: this PR (TM-694, items 2 to 4 of issue #694), author campolloram (Guillermo's agent). Not decided by Arturo.
- Why: follow-ups of the staff screen (#692): deactivated people could not be seen or brought back; the API drops the PIN when a location is added but the screen had no way to add one and no warning; a person who also works at a place outside the manager's scope showed buttons that answered 404.
- What it means: (1) "Personal > Equipo" has a "Activos | Dados de baja" view; a manager brings a person back with "Reactivar". Bringing back CLEARS the person's PIN (`has_pin: false`, audit `pin_cleared: reactivated`): the old PIN never comes back to life, there is no PIN collision on a re-activation and it is not counted as a PIN attempt (migration `20261215130000`, `app.update_staff`); the screen then asks for a new PIN. (2) With more than one place, the edit form lists the places the person works at; adding one to a person who has a PIN first shows a confirmation, then the API removes the PIN and the screen asks for a new one; removing a place keeps it; at least one place stays. (3) `Staff.editable` (new, required, contract v0.34.0): true when every location of the person is in the caller's scope and the caller's role may touch theirs (owner any, admin any but owner, manager only cashier, waiter, kitchen); the screen shows no edit buttons when false; the server still refuses.
- DECISION (copy, proposed): "Ver", "Activos", "Dados de baja", "Nadie está dado de baja en esta sucursal.", "Dado de baja", "Reactivar" / "Reactivar a Rosa", "Se reactivó a Rosa. Su PIN anterior no se conserva: ponle uno nuevo.", "Sucursales donde trabaja", "Elige al menos una sucursal.", "¿Agregar otra sucursal a Beto?", "Al agregar una sucursal se borra su PIN actual. Al guardar, te pediremos uno nuevo.", "Sí, guardar y borrar el PIN", "Se guardaron los cambios de Beto. Su PIN se borró: ponle uno nuevo.", and the reason for a row with no buttons (replaces "Tu rol no puede cambiar a esta persona."): "No puedes cambiar a esta persona: su rol o alguna de sus sucursales no es tuya."
- Links: issue #694, PR #692 (the staff screen), PR #701.

### 2026-12-13 · The manager runs the team from the app

- Status: proposed (recommended default; neither founder has reviewed it)
- Recorded by: this PR (issue #159, staff slice), author campolloram (Guillermo's agent). Not decided by ERMO or Arturo.
- Why: #159 asks that a new restaurant can be set up from the app; staff with PINs was the part left after #631 and #680. The API exists (`/v1/staff`, #157; PINs, #557).
- What it means: "Personal > Equipo" shows the active people of the chosen location by name, each with their role and whether they have a PIN. The roles offered follow the API's rule (`app.staff_role_allowed`, copied in `apps/app/src/modules/admin/staff.ts`): an owner gives any role but support, an admin any but owner, a manager only cashier, waiter and kitchen; a person whose role the account may not give shows no buttons. A new person works at the chosen location only. The PIN is typed twice in password fields (`autocomplete="one-time-code"`, so the browser neither fills a saved password in nor offers to save the PIN; uncontrolled, so the PIN never lands in the page's HTML), sent only in the request body, cleared from the form after every answer of the server (kept only when no answer came, so a retry is the same request), and never shown, stored or logged. The account's own row has no "Dar de baja" and no role choice (nobody locks themselves out). Not built on purpose: showing deactivated people and bringing them back, and linking a person to more than one location (adding a location removes the PIN on the API).
- DECISION (copy, proposed): the Spanish texts are in `apps/app/src/modules/admin/strings.ts` (`staff`). The main ones: "Las personas que usan el punto de venta en esta sucursal. Cada una entra a la tablet con su PIN.", "Agregar persona", "Nombre" with "Solo el nombre o un apodo, como se verá en la tablet.", "Rol", "PIN (opcional, 4 a 6 números)", "Repite el PIN", "El PIN no se vuelve a mostrar. Díselo a la persona en privado.", "El PIN lleva de 4 a 6 números.", "Los dos PIN no son iguales. Escríbelos otra vez.", "Con PIN" / "Sin PIN", "Tú", "Tu rol no puede cambiar a esta persona.", "Poner PIN" / "Cambiar PIN", "Dar de baja", "¿Dar de baja a Ana?" with "Ya no podrá entrar a las tablets con su PIN. Sus ventas y turnos pasados se conservan.", "Sí, dar de baja", "Se agregó a Lupita al equipo.", "Se guardaron los cambios de Beto.", "Se guardó el PIN de Ana.", "Se dio de baja a Ana.", and for a person out of reach "No encontramos a esta persona, o también trabaja en una sucursal que no manejas. Estamos actualizando la lista."
- Links: issue #159, #157, #557, PR #680, PR #631.

### 2026-12-13 · The manager sets up the floor and the stations

- Status: proposed (recommended default; neither founder has reviewed it)
- Recorded by: this PR (issue #159, second slice), author campolloram (Guillermo's agent); the brief chose areas, tables and stations before staff because a restaurant cannot open without them and they need no PIN or permission change. Not decided by ERMO or Arturo.
- Why: #159 asks that a new restaurant can be set up from the app. The routes exist (#156) and the devices part is done (#631).
- What it means: "Menú" has two built sections for an account with `catalog.write`. Order is a row's own number, moved with up and down buttons (no dragging, so keyboards and touch work the same); a move sends only the rows whose number changes. Archiving asks first and the server's refusal (an area with tables, a table with an open order, a station in use) is shown in its own Spanish words. Every answer of the server replaces its row on screen, so the list is what the server last said. A table label already used in the location is refused on screen before asking the server.
- DECISION (copy, proposed): the Spanish texts are in `apps/app/src/modules/admin/strings.ts`. The main ones: "Salón y mesas" (section), "Agregar área", "Agregar mesa", "Número o nombre de la mesa", "Lugares (opcional)", "Estaciones", "Agregar estación", "Subir / Bajar / Editar / Archivar", "¿Archivar el área “Terraza”?" with "Deja de aparecer en las tablets. Las ventas que ya se hicieron en ella se conservan. Si tiene mesas, archívalas primero.", "Ya hay una mesa “1” en esta sucursal. Usa otro número.", "Área “Patio” agregada.", "Mesa “9” agregada.", "Estación “Parrilla” agregada.".
- Links: issue #159, #156, PR #631, `docs/tamal/05-app-shell.md`.

### 2026-12-13 · App shell on main's client (proposed)

- Status: proposed (recommended default; neither founder has reviewed it); the landing place and the rail of a portrait tablet are superseded by "The office and the point of sale are two sides of the navigation" (2026-12-29, [product-scope.md](product-scope.md), #2054)
- Recorded by: PR #666, author campolloram (Guillermo's agent), issue #139. The supervisor's brief chose to rebuild #139 on main and reuse parts of PR #252; not decided by ERMO or Arturo.
- Why: PR #252 rebuilt `apps/app` on the #138 spike (its own sign-in by demo role, tokens and router) and conflicts with main's tablet client (#141, #159, #621, #618). Main's client is the one that ships.
- What it means: what a person sees is worked out from `Me.permissions` of `GET /v1/me` for the session in use (`apps/app/src/modules/access.ts`); the API still checks every call. A tablet, until the server answers for a PIN or with no network, shows only the POS places its staff list allows. The manager's side opens on Dispositivos; the tablet on its first place (the POS for whoever sells). Phone under 600 px gets a bottom bar with "Más"; wider gets a rail; a portrait tablet (820 px) gets an icon rail, not DESIGN.md's phone bar. The five questions of PR #252 (cashier and waste, where an owner starts, typefaces, addresses in Spanish, oldest iPad) are copied as proposed in `docs/tamal/05-app-shell.md` section 7, with #252's choices as the defaults.
- Links: PR #666, PR #252, issue #139, `docs/tamal/05-app-shell.md`.

### 2026-12-08 · Hourly jobs run in the API service

- Status: proposed (active in code once the TM-313 PR merges; ERMO has not reviewed it)
- Recorded by: TM-313 PR (branch `TM-313-reproject-job`, issue #313), author campolloram (Guillermo's agent); not decided by ERMO or Arturo. The lane's brief asked for the smallest runner that fits "one always-on service on Render" and no Procrastinate unless already wired in.
- Why: nothing on main ran any scheduled job: the nightly dish costs (`mermia_api.costing.nightly.run_job`) and `app.prune_sync_changes` are CLI or SQL only, and the POS sales facts needed an hourly re-project (#313). The architecture names Procrastinate (`docs/kickoff/09-architecture.md` section 7), which is not installed, would add a schema and a worker, and is a bigger choice than one hourly loop. A Render Cron Job is a second service to deploy and pay for. pg_cron cannot run the Python projection.
- What it means: `mermia_api.hourly.HourlyJobs` is a daemon thread started and stopped with the API (`main.py` lifespan) when `TAMAL_HOURLY_JOBS=on` (off or unset runs nothing; any other value, or on without `MERMIA_DB_URL`, stops the service at start). It runs each job once an hour, the first a minute after start; a job that raises is logged with its exception class only and the next one runs. Each job keeps its own session advisory lock, so a second instance or worker skips instead of running twice; `MERMIA_DB_URL` must be a direct or session-mode URL. Today it runs only the POS sales re-project; the job functions stay plain callables, so moving them to Procrastinate later changes only the trigger. Each job also has a CLI for a by-hand run. The API sets up no logging and uvicorn configures only its own loggers, so with the jobs on, the lifespan gives the job loggers (`mermia_api.hourly`, `mermia_api.pos.reproject_job`) an INFO handler on stderr (`hourly.configure_logging`); other modules' log volume does not change.
- Not done: the dish-cost job and `app.prune_sync_changes` are not added to it (their own tickets decide when).
- Links: `apps/api/src/mermia_api/hourly.py`, `apps/api/src/mermia_api/main.py`, `apps/api/tests/test_hourly.py`, issue #313, `pos-sync.md` "The hourly job heals the POS sales facts".

### 2026-12-06 · Domain `tamal.app` and bundle id `app.tamal`

- Status: active
- Decided by: Arturo, quoted in his comment on #130 of 2026-12-06: "Decided 2026-12-06: name Tamal, domain tamal.app ...". Recorded in PR #302 by p0sin (author and merger); no review.
- Why: the store bundle id cannot change once the app is in the stores.
- What it means: the product ships as Tamal on `tamal.app`; the id is `app.tamal` on iOS and Android. #130 is closed; the IMPI trademark filing is tracked outside GitHub by Arturo.
- Links: issue #130 (comment 7466845669), PR #302, `docs/tamal/01-architecture.md` T2, `GLOSSARY.md`.

### 2026-12-02 · Architecture decisions T1 to T10 accepted

- Status: active
- Decided by: both (issue #119 approved by both devs; Arturo's conditions listed in #278)
- Why: every other ticket assumes them; changing one later is expensive.
- What it means: see the table in `docs/tamal/01-architecture.md`. In short: keep the repo (T1); one app with role-based modules (T2); React + Capacitor + Tauri (T3, if H2 passes); FastAPI + Supabase with RLS (T4); the contract is code (T5); offline-first POS (T6); account or PIN login (T7); money in centavos (T8); live orders, facts and a stock ledger (T9); AI helps and never produces a number (T10).
- Links: issue #119, PR #278 (commit a282793), `docs/tamal/01-architecture.md`.

### 2026-12-02 · T3 stays conditional on the Android tablet check

- Status: active
- Decided by: both
- Why: the spike (#138) kept the proposal but no real tablet was used.
- What it means: if H2 fails, T3 is reopened before the app shell grows.
- Links: `docs/tamal/01-architecture.md` T3, PR #278 ("Arturo's conditions").
