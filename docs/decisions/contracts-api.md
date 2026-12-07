# Contracts and API

Owners: Arturo for the API platform and the ERP half of the contract; Guillermo for `/v1/pos/*` and the POS half. The contract is `docs/tamal/03-api-contract.md` plus `packages/api-contracts`.

## Now

- 2026-12-07: contract v0.4 is on main (#278, 2026-12-03): models, money rules, the mock API, the OpenAPI file and the generated TypeScript client. The doc header still says "proposed, v0.4".
- 2026-12-07: the `/v1` service skeleton is on main (#301, Arturo, 2026-12-06): error body with `request_id`, keyset pages, `Idempotency-Key` replay, one audit row per write, account sessions checked locally against the JWKS, `GET /v1/me` and `GET /v1/locations/{id}`.
- 2026-12-07: CI fails when the generated TypeScript client is stale (#282).
- In progress: route wiring for the POS endpoints (#148 follow-ups); PIN sessions in `/me` (#141); local and CI ES256 signing key, pool and Render settings (#151); the conformance test (#150).
- Waiting on: the contract-PR approval rule (see `process.md`, open question 1).

## Open questions

1. **Who approves contract changes?** See `process.md`, open question 1. Decides: Arturo and ERMO. Asked: 2026-12-07.
2. **The contract doc still says "proposed".** Should it say "accepted" now that it is merged? Decides: Arturo (ERP half) and Guillermo (POS half). Asked: 2026-12-07.

## Decisions

### 2026-12-06 · The API is REST under `/v1`, with one transaction and one audit row per write

- Status: active
- Decided by: agent, approved by Arturo (PR #301 author and merger)
- Why: T4 says the app never talks to the database directly, so permissions, auditing and money rules live in one place.
- What it means: a write is idempotent by `Idempotency-Key` (another body under the same key answers `409 idempotency_conflict`). Everything commits in the request's transaction before the answer is sent. The Supabase JWT is checked locally (ES256 or RS256 only). Tenant, role and locations come from `membership`, and the request runs as `authenticated` so RLS filters every query. Another tenant's location answers `404`. One tenant per account (`membership_one_tenant_per_user`).
- Links: PR #301 (migration `20261206090000_api_platform.sql`), issue #148, `docs/tamal/01-architecture.md` T4.

### 2026-12-03 · A push needs the device and proof keys

- Status: active
- Decided by: agent, approved by Guillermo (review follow-up of #278)
- Why: a push or PIN session from another device must be rejected. Skipping PIN checks needs an explicit `UNCHECKED`, used only by the mock's demo device, the totals reference server and tests.
- What it means: `PushContext.device_id` and `proof_keys` are required. The mock counts the bytes it reads and answers `413 payload_too_large` past 1 MiB. A tokenless mock push may only name a demo device.
- Links: PR #283, issues #271 and #276, #274 (pairing id check, open).

### 2026-12-03 · The contract is final v0.4 only, with the generated client in CI

- Status: active
- Decided by: both (Arturo's conditions on #278)
- Why: no v0.2, v0.3 or v0.5 history in code or docs. One POS migration. His four review points: per-document push check, `price` instead of two meanings of `unit_price`, equal split 1..N, POS roles never approve a pending change.
- What it means: the OpenAPI file `packages/api-contracts/openapi/tamal.v1.json` is the contract of record; a test fails when it is stale, and so does CI when the generated TypeScript client is stale. Adding an optional field or an endpoint is safe. Renaming or removing a field is breaking; after the pilot starts, a breaking change needs `/v2`.
- Links: PR #278, PR #282, `docs/tamal/03-api-contract.md` section 7.

### 2026-12-02 · The contract is code, served by a mock

- Status: active
- Decided by: both
- Why: the frontend can build against the mock from day one; the backend implements the same routes.
- What it means: Pydantic models in `tamal_contracts`, exported as OpenAPI, served by `apps/mock-api`. Wire rules: JSON `snake_case`; money in integer centavos; quantities, prices, percentages and rates as decimal strings; ids made on the device for anything a POS creates; unknown request fields refused (422); a client ignores unknown response fields.
- Links: `docs/tamal/01-architecture.md` T5, `docs/tamal/03-api-contract.md` section 1, issue #119.
