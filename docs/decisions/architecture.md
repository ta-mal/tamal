# Architecture

Owner: both founders. The ten decisions T1 to T10 live in `docs/tamal/01-architecture.md`. This file links them and records changes after 2026-12-02. It does not copy them.

## Now

Status (2026-12-07): T1 to T10 accepted on 2026-12-02; T3 holds only while the Android tablet check H2 holds.

- 2026-12-07: T1 to T10 are accepted (#119, merged in #278 on 2026-12-03). T3 is conditional on the mid-range Android tablet check (H2).
- 2026-12-07: the client stack spike (#138, PR #245) is open. `docs/tamal/04-client-stack.md` does not exist on main yet. No physical tablet or printer was used in the spike.
- 2026-12-07: the domain `tamal.app` and the bundle id `app.tamal` are recorded in T2 (#302). Issue #130 is closed (2026-12-07); the IMPI trademark filing is tracked outside GitHub by Arturo.
- 2026-12-08: TM-313 (branch `TM-313-reproject-job`): scheduled jobs run in a background thread of the API service, off unless the host sets `TAMAL_HOURLY_JOBS=on`; Procrastinate (`docs/kickoff/09-architecture.md` section 7) is still not wired in. Proposed: entry "Hourly jobs run in the API service" below.
- 2026-12-13: PR #245 merged as documentation only: `docs/tamal/04-client-stack.md` is on main with status "proposed". The proof code (shells, printer plugin, ESC/POS encoder, SQLite drivers) stays in PR #245's commit `54c7724e258d306ecd019870f1bdf3ce09f548f7`, because main's `apps/app` is the later web client (#141) and the shells, SQLite and printing return with their own tickets (shells under #137, printing in #167 under #160). Recorded by ERMO's agent; T3 is unchanged and H2 has not run.
- 2026-12-13: on main: the app shell (#139, PR #666), proposed. `apps/app` has a navigation built from `GET /v1/me` (modules by permission, loaded per family), four layouts by container width and a connectivity store, on main's sign-in, PIN session and routing. PR #252 is closed in its favour. Five product questions are open in `docs/tamal/05-app-shell.md` section 7. No native shell yet (#137).
- Waiting on: hardware checks (H2 and others) before T3 is final.

## Open questions

### 2026-12-02 · Does the Android tablet check H2 pass?

- If not, T3 is reopened. Decides: Guillermo. Discussed: `docs/tamal/01-architecture.md` T3, PR #245.

### 2026-12-07 · Stay public or private?

- T1 says "decide on purpose whether it stays public". PR #269 (2026-12-02) records the repo as private, but `CLAUDE.md` (line 11), `docs/tamal/00-roadmap.md` (line 7), `docs/tamal/01-architecture.md` (T1) and `docs/process/ticket-guide.md` (banner) still say public. Decides: both. Found while seeding this log.

## Decisions

### 2026-12-13 · App shell on main's client (proposed)

- Status: proposed (recommended default; neither founder has reviewed it)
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
