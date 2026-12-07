# POS sync

Owner: Guillermo (POS and `/v1/pos/*`). The rules are in `docs/tamal/03-api-contract.md` section 5 and the code in `packages/pos-core`.

## Now

- 2026-12-07: on main: the merge engine (`tamal_pos_core`, in #278); snapshot and pull data layer (#284, 2026-12-04); pulls that catch dated price changes and archived modifier groups (#297, 2026-12-05); push apply data layer (#290, 2026-12-05); deadlock retry on `apply_pending_change` (#298, 2026-12-04).
- In progress (Guillermo): route wiring and the 413 and 409 mappings (#148), real `ProofKeySource` (#141, #157), inventory events and closed orders into the sales tables (#162 step 5, #182), the conformance test (#150). Client side: outbox (PR #264) and local database (PR #256), open.
- The push route must not take real devices until #141 and #157 land.

## Open questions

1. **A device with a reset clock can override real facts.** The earliest-fact rule lets a tablet whose clock reset (for example to 1970) replace real voids, reversals and shift closes. Options: (a) reject facts dated before the device was paired; (b) let the later fact win when `clock_skew` is set on the push. Decides: ERMO and Arturo. Asked: 2026-12-04 (found in the review of #290). Discussed: issue #296.
2. **When a dated price starts** (midnight or the 05:00 business day): see `pos-auth-pairing.md`, open question 2. It changes the pull logic of #297.

## Decisions

### 2026-12-05 · Pulls record the day on the first pull of the day

- Status: active
- Decided by: agent, approved by ERMO (PR #297 author; the open boundary question is separate)
- Why: a price that starts on a date changes a menu item without writing any row, so a device pulling from an old cursor never heard about it. A nightly job would be new infrastructure, and would leave devices on the old price from midnight until it runs.
- What it means: `app.record_sync_day` records items whose price or recipe dates fall between `sync_counter.dated_through` and the location's business today. It runs on the first pull or snapshot of the day, in its own transaction with `lock_timeout` 5 s and `statement_timeout` 60 s; on failure the route answers 503 with `Retry-After` (`SyncDayBusy`). Archiving or restoring a modifier group or a station records the menu items that hang on it.
- Links: PR #297 (migration `20261204200000_pos_sync_converge.sql`), issues #287 and #289. The contract text change in section 5.5 was flagged "needs p0sin's approval".

### 2026-12-05 · The push is one transaction per push, per-document savepoints

- Status: active
- Decided by: agent, approved by ERMO (PR #290)
- Why: pushing the same batch twice must be harmless, and the server never refuses a sale that already happened.
- What it means: tenant and location come from the paired device, never the body. One bad document answers `rejected` alone and the rest apply. Lock or statement time limits and lost connections fail the whole push and write nothing, so the tablet retries. The same batch twice answers `unchanged` with no new sync number. Totals that disagree are stored with the server's centavos and flagged `totals_mismatch`. Pushes at one location run one after the other. The key fingerprint is the sha256 of the request without `sent_at`, per device, reusable after 72 hours. `permission_missing` also covers `pos.pay`, `pos.shift` and `pos.cash_movement`.
- Links: PR #290, issue #162, `docs/tamal/03-api-contract.md` section 5.2.

### 2026-12-04 · The database records catalog changes, not the API

- Status: active
- Decided by: agent, approved by ERMO (PR #284); the contract text change was flagged for Arturo
- Why: the import, approved price changes and the API cannot forget to record a change if triggers do it.
- What it means: each device's pull gets each change once, oldest first, in pages. Archived, deleted or moved-away rows arrive as deleted ids. Old change rows are pruned. Lock order is documented; the backend retries on deadlock (`40P01`), see PR #298.
- Links: PR #284 (migration `20261203150000_pos_sync_read.sql`), PR #298, issue #161.

### 2026-12-02 · An order merges fact by fact; the earliest fact wins for set-once facts

- Status: active
- Decided by: both (contract v0.4 accepted in #278)
- Why: any number of devices working offline, pushing in any order and any number of times, must end with the same order. Every fact has a rule that does not look at who arrived first.
- What it means: lines, payments and events are only added by id. Set-once facts (a line's `sent_at` and `void`, a payment's `reversal`, `closed_at`, a shift's `close`) keep the earliest. A fact that can change has its own clock in `changed_at`; the later clock wins. Status only moves forward. Amounts are computed by the server. The server never refuses a sale that already happened: it stores it and flags it. Known weakness: a reset device clock (open question 1).
- Links: `docs/tamal/01-architecture.md` T6, `docs/tamal/03-api-contract.md` section 5.1, PR #278 (commit 96feda3), `CLAUDE.md` ("Tamal sync rules").
