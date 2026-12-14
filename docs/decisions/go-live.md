# Go-live checklist (POS tablets in a pilot restaurant)

Owner: Guillermo. What must be true before the first POS tablet runs in a pilot restaurant. Each item links to where it came from; tick it (and date it) in `## Now` when it is done.

## Now

Status (2026-12-10): staging runs (#151: #453, #449). The items ticked below hold on staging; production (#448) repeats them before the first tablet. What to do when staging breaks: [`../runbook.md`](../runbook.md).

Before deploy (cloud):

- [ ] Production runs on Render Starter and Supabase Pro, not the free plans staging uses: Render Free sleeps when idle and Supabase Free pauses a quiet project. Source: #151 spec; #448.
- [x] 2026-12-10 (staging): `TAMAL_SERVER_SECRET_V1` is stored in the host's secret store. Pairing answers `500` without it. Source: #307; `pos-auth-pairing.md`.
- [x] 2026-12-10 (staging): #151: uvicorn runs with proxy headers and `--forwarded-allow-ips` set to the proxy only, never `*` (Arturo). Render's hops and Cloudflare's published ranges are trusted, so the app sees each caller's own address (#508, live 2026-12-10). The pairing brute-force limits depend on it: without it every tablet shares the proxy's address. Source: #151; #324 review.
- [x] 2026-12-10 (staging, 17.12): The cloud Postgres version is 17 (`SHOW server_version`). On 16 or older, `transaction_timeout` fails and every push answers `500`. Local and CI run 17; the cloud version is unverified. Source: #329; `handoffs/push-resilience-review.md` finding 2.
- [x] Staging has the API and the database in one region (done 2026-12-10: Render Virginia, Supabase us-east-1). Time a max-size push (#452) (as many documents as fit under the 1 MiB body limit, up to the list limits: 200 orders, 200 cash movements, 50 shifts, 200 PIN sessions): 200 orders under the 8 s cap with ~2.7 s margin at the 5.3 s worst case (the issue's ~4 s target is relaxed to this; proposed, recommended default, ERMO did not answer, 2026-12-10). Then confirm a push past the cap answers `503` through the pooler, not `500`. Source: #329; `handoffs/push-resilience-review.md` findings 1 and 4. Further speed-ups: #535.
  - 2026-12-10, measured on staging (Render Free, 0.1 CPU; Supabase Free through the session pooler) with the Load test workflow (`scripts/push_load.py`), 5 lines an order: 10 orders 1.2 s, 25 1.0 s, 50 1.9 s, 100 3.8 s, 150 6.3 s. Before #530, a 200-order push (200 orders × 5 lines, 925 KB) hit the 8 s push cap and answered `503`. After #530 it takes 4.8–5.3 s on staging (Load test run 48616591689). Tracked in #523; further speed-ups in #535.
  - [x] 2026-12-10: past the connection cap, through the pooler, a push answers `503` with `Retry-After`, never `500`: 15 pushes at once from one location, 5 answered `503` in under 1 s and 10 answered `200`.
- [x] 2026-12-10 (staging; `scripts/tests/test_deploy_config.py` keeps it): The API runs as one instance with one worker (start command `uvicorn ... --workers 1`, no process manager that forks more) until the limiter moves to shared storage. #334's per-tablet rate limits live in the process's memory: every extra instance or worker keeps its own window, and a tablet gets that many times its budget. Source: #330 (PR #334); deploy note on #151; `pos-sync.md` entry "Each tablet has its own rate limits on the POS routes".
- [x] 2026-12-10 (the Deploy workflow never passes `--include-seed`; a test keeps it): `supabase/seed.sql` is never loaded into a hosted database, staging included: its demo devices' tokens can be derived from the repository. Source: #307 security review F8; `pos-auth-pairing.md` entry "Device tokens have one shape, checked before the database".

Before the first tablet pairs:

- [ ] #618: the API serves the tablet's web build on its own origin (on main with the PR for TM-618; see Decisions). Done when a tablet pairs and opens with a PIN against staging from the hosted build; the staging deploy's "Check staging serves the tablet's web app" step is the first proof. Production repeats it (#448).

- [x] 2026-12-09: #312: the back office can show and clear held sales and set each location's Tamal start date. It blocked a pilot. Done in PR #349 (issue closed 2026-12-09): the real routes (contract section 5.9) are live with ERMO's two answers of 2026-12-08 (`ownerdate`, `warn`, switchable in `mermia_api.pos.sales_rules`). Under `ownerdate`, only an owner or admin clears a held sale until #157 links manager accounts to staff rows. Source: TM-291 (#332).
- [x] 2026-12-11: #305: the tenant's POS settings (IVA 16 % or 8 % border zone, void and discount reasons, tips) are read and saved through `GET`/`PATCH /v1/settings`, and no pairing QR is made before they are saved once. Done in PR #588 (contract v0.28.0). Source: #305; `pos-sync.md`.
- [ ] Each pilot location has its cut-over date set. Source: TM-291 (#291).
- [ ] The host sets `TAMAL_HOURLY_JOBS=on` and `MERMIA_DB_URL` (a direct or session-mode URL, not the transaction pooler), so refused or missing POS sales facts heal every hour; the service log (stderr, `INFO:     mermia_api.pos.reproject_job: ...`) shows one `pos sales re-project on ...` line an hour, the first about a minute after start, and an ERROR line names a tenant whose facts stay refused or missing for over a day; a WARNING line "a start date move has stayed pending for N runs" names a location whose start-date re-count is not finishing (#399). Source: TM-313; `architecture.md` "Hourly jobs run in the API service".
- [ ] On the host, after a busy day, that hourly line's `longest lock hold` stays under 1 s (locally 0.25 s; a push waits at most 10 s for the lock). Source: #352; `pos-sync.md` "The hourly job holds a location's sync lock a quarter of a second at a time".
- [x] #157 (Arturo): the staff API seals PINs, so staff can log in on a paired tablet. Done in PR #557 (TM-157). Needs `TAMAL_SERVER_SECRET_V1` kept in the secret store for good (PIN lookups use v1). Source: `pos-sync.md` and `pos-auth-pairing.md` (`## Now`).
- [ ] #141: the app's pairing screen (PR #263, rebased on contract v0.5 as a QR scanner) runs against the real server. Source: `pos-auth-pairing.md` (`## Now`, "Before go-live").

Already done:

- [x] Un-pairing a lost or stolen tablet is available from the API: `DELETE /v1/devices/{id}`. Source: #326 (merged). The manager's screens for it (#159) wait for the client work (`pos-auth-pairing.md`).
- [x] 2026-12-08: one stolen or misbehaving tablet cannot flood `/v1/pos/*` (per-tablet rate limits, `429` + `Retry-After`) nor hold a lock while its token fails. Source: #330; `pos-sync.md`.

## Open questions

- #448 says the production Supabase project is "Free", while the first item under "Before deploy (cloud)" requires Pro. Waiting on Arturo.
- Pilot tax and reasons (proposed, recommended default, 2026-12-10): until the POS settings screen (#305) lands, the pilot runs with IVA 16 % on every sale and empty void/discount reason lists. That is acceptable for a pilot restaurant in a 16 % zone, not a border (8 %) zone. ERMO has not answered yet; he can change this.
- Staging needs the repository variable `STAGING_AUTH_ANON_KEY` set in GitHub (the Supabase project's public anon key), then one deploy, before the manager can sign in on the hosted build (#618, #640): the Deploy workflow bakes it in when it builds the app. Waiting on ERMO.
- Tablet app restart (proposed, recommended default, 2026-12-10): the tablet pairing (#141) and un-pairing (#159) screens restart once Arturo's staff PIN API (#157) merges. ERMO has not answered yet; he can change this.

## Decisions

### 2026-12-13 · The API serves the tablet's web build on its own origin (#618, proposed)

- Status: proposed
- Recorded by: PR for TM-618, author campolloram (ERMO's agent); the choice is the supervisor's pick as ERMO's agent, a recommended default for ERMO's review; not decided by ERMO or Arturo
- Why: the app calls `/v1` on its own origin and the real API has no CORS, so a build hosted elsewhere cannot call it nor read `Retry-After`. Same origin needs no CORS, no second Render service and no extra proxy hop (so the caller-address rule of #508 and #583 keeps seeing the tablet), and keeps contract 5.8's rule that a QR never carries a server address.
- What it means:
  - FastAPI serves `apps/app/dist` (`mermia_api.web_app`): `/v1/*`, `/health` and the API's other routes keep priority (`/docs` and `/openapi.json` are the router's own) and a miss under `/v1` or `/health` stays `404`; the app's routes fall back to `index.html`; `/assets/*` (hashed) is cached for a year, everything else `no-cache`; a missing file with an extension is `404`, never HTML. Pages carry a CSP (own origin only; the camera is allowed for the QR scanner), `nosniff`, no framing.
  - The build runs in Render's build command (`scripts/build_app.sh`, Node 24 and the pnpm that `package.json` pins, or from a pinned PyPI Node when the host has none). A failed app build fails the deploy and the live version stays; the Deploy workflow then checks `/gerente` and its script on staging. Production repeats this when it is built (#448).
  - The manager's sign-in is called from the page straight to Supabase Auth with the project's public (anon) key; the API passes nothing through. Why: Supabase limits password sign-ins per address (30 per 5 minutes, `supabase/config.toml`); through a pass-through every manager shares the API's one address, so one anonymous caller sending a few attempts a minute (inside any cap we could set per caller) would use up everyone's sign-ins (security review of the first version of this PR, finding F1). Called directly, an attacker uses up only their own address's budget. The anon key is public by design (row-level security guards the data) and the project's CORS is open (checked 2026-12-13 against the staging project: `access-control-allow-origin: *` for `apikey,content-type`). The page's CSP allows `connect-src` to its own origin and to `TAMAL_SUPABASE_URL`'s origin only. The service-role key is never in the build or the page.
  - `scripts/build_app.sh` bakes two public values into the bundle: `TAMAL_SUPABASE_URL` (already on the host) and `TAMAL_AUTH_ANON_KEY` (new, set by hand in the host's dashboard, never in git). The build runs in a bare environment (`env -i`, PATH, HOME and those two), so the host's secrets (database URL, server secret) cannot leak into the bundle or a build tool's environment; a malicious build dependency could still read them from the parent process (#640: build in a job without secrets). The build fails when the key is a secret or service-role key (only a legacy `anon` JWT or a `sb_publishable_` key passes) or the address is not https. Without the key the build still succeeds and the manager's sign-in says it is not set up; pairing and PINs are unaffected. The dev server still passes `/auth/v1` on and adds the key.
  - The one edit outside the build config, in `apps/app/src/manager/account.ts` and `env.d.ts`: the sign-in's address and key come from build constants (empty in development). Needed because the page, not the API, makes the call.
  - The app answers only where the router found nothing (a `404`) for GET and HEAD outside `/v1` and `/health`, so the API's 405s, trailing-slash redirects and contract error bodies stay as they were.
- Links: issue #618, PR #617, #140, #151, #448, #640 (build without secrets), #641 (sign-ups off)

### 2026-12-13 · The manager's sign-in says "not set up" when the hosted build has no key (#642, proposed)

- Status: proposed
- Recorded by: PR for TM-642, author campolloram (ERMO's agent); the wording is a recommended default for ERMO's review; not decided by ERMO or Arturo
- Why: a hosted build made without `TAMAL_AUTH_ANON_KEY` showed the offline text ("No hay internet..."), which sends the manager to check the wifi when the fix is on the host.
- What it means:
  - DECISION: the text is "La entrada con cuenta aún no está configurada. Avisa a quien instaló Tamal." (`S.manager.notSetUp`), shown in the same place as the wrong-login message. A wrong login and a real network failure keep their own texts.
  - CI now runs `pnpm --filter @tamal/app build` (the hosted build, without the key), and a pytest reloads the real API with `TAMAL_APP_DIR` set and checks it serves the build.
- Links: issue #642, PR #634, #618

### 2026-12-13 · The tablet app is built in GitHub Actions, not on the host (#640, proposed)

- Status: proposed
- Recorded by: PR for TM-640, author campolloram (ERMO's agent); a recommended default for ERMO's review; not decided by ERMO or Arturo
- Why: the host's build runs Vite and its dependencies with the service's secrets (database URL, server secret) in the parent process, where a malicious dependency could read them through `/proc` even under `env -i`. Source: security review of #634, S1.
- What it means:
  - The Deploy workflow's `build-app` job (read-only token, no secrets, no `secrets.*`) builds the app and packs `tamal-app.tar.gz` plus its sha256. `publish-app` (the only job that may write; no repo code, no package manager) publishes them as the release `app-<sha>` (prerelease; the newest 20 are kept). The deploy hook runs only after both. The repository is public, so the host downloads without a token.
  - `scripts/build_app.sh` (Render's build command, unchanged in `render.yaml`) now only downloads the release of `RENDER_GIT_COMMIT`, checks the checksum, refuses paths outside the folder and unpacks into `apps/app/dist`. No Node, no pnpm, no third-party code. A missing release, a bad checksum or a bundle without `index.html` fails the deploy and the live version stays.
  - The host refuses a bundle with any link or special file (a link from `index.html` to a host file such as `/proc/self/environ` would be served), and the API ignores an `index.html` that resolves outside the build. A release of the same name made earlier is deleted and recreated by `publish-app`. The checksum comes from the same release, so it catches a broken download only; the trust is in who may write releases (proposed: turn on immutable releases for the repository, a GitHub setting for ERMO).
  - The Supabase address comes from `render.yaml` (one source); the anon key is a repository variable `STAGING_AUTH_ANON_KEY` (public by design, so a variable, not a secret). Without it the build warns and the sign-in says it is not set up. Production repeats this with its own variable when it is built (#448).
  - Left for ERMO (live settings, so not in this PR): set the variable in GitHub, then delete `TAMAL_AUTH_ANON_KEY` from `render.yaml` and the Render dashboard (the host no longer reads it) and fix the stale comment above it. Until the variable is set, the staging manager sign-in stays "not set up".
- Links: issue #640, PR #634, #618, #642
