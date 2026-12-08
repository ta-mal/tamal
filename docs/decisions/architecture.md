# Architecture

Owner: both founders. The ten decisions T1 to T10 live in `docs/tamal/01-architecture.md`. This file links them and records changes after 2026-12-02. It does not copy them.

## Now

Status (2026-12-07): T1 to T10 accepted on 2026-12-02; T3 holds only while the Android tablet check H2 holds.

- 2026-12-07: T1 to T10 are accepted (#119, merged in #278 on 2026-12-03). T3 is conditional on the mid-range Android tablet check (H2).
- 2026-12-07: the client stack spike (#138, PR #245) is open. `docs/tamal/04-client-stack.md` does not exist on main yet. No physical tablet or printer was used in the spike.
- 2026-12-07: the domain `tamal.app` and the bundle id `app.tamal` are recorded in T2 (#302). Issue #130 is closed (2026-12-07); the IMPI trademark filing is tracked outside GitHub by Arturo.
- Waiting on: hardware checks (H2 and others) before T3 is final.

## Open questions

### 2026-12-02 · Does the Android tablet check H2 pass?

- If not, T3 is reopened. Decides: Guillermo. Discussed: `docs/tamal/01-architecture.md` T3, PR #245.

### 2026-12-07 · Stay public or private?

- T1 says "decide on purpose whether it stays public". PR #269 (2026-12-02) records the repo as private, but `CLAUDE.md` (line 11), `docs/tamal/00-roadmap.md` (line 7), `docs/tamal/01-architecture.md` (T1) and `docs/process/ticket-guide.md` (banner) still say public. Decides: both. Found while seeding this log.

## Decisions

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
