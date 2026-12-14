# Tamal (formerly MermIA)

A point of sale and an ERP for restaurants in Mexico: two modules of one app over one database.
The product pivoted on 2026-11-30; start with `docs/tamal/00-roadmap.md`. `CLAUDE.md` has the
stack and the conventions. `docs/kickoff/` is the research and plan of the earlier MermIA phase
(a WhatsApp agent on top of another POS); its schema, costing engine and CFDI parser are reused.

## Layout

```
apps/api/                 The one FastAPI service (uv workspace member)
legacy/mock-rpc/           Mock server for the 11 read RPCs, answered from the fixtures
supabase/                 Supabase CLI project: migrations (append-only), pgTAP tests
packages/contracts/       Python package: generated DB row models and the NormalizedBatch contract
packages/api-contracts/   Tamal API contract: models, OpenAPI file, money rules and their test cases
packages/money/           The same money rules for the client (TypeScript), compared with the server's
apps/mock-api/            Every endpoint of the Tamal contract, answered with the demo restaurant
docs/tamal/               Tamal roadmap, architecture decisions, data model and API contract
docs/kickoff/             Research, architecture (09) and the 4-week plan (08)
docs/superpowers/         Design specs and implementation plans
.github/workflows/ci.yml  CI: ruff, mypy, pytest, pgTAP
```

## Prerequisites

Docker running, the Supabase CLI (`brew install supabase`; 2.121.0 was used) and `uv`.
The Supabase CLI finds `supabase/` from any folder inside the repo, so run its commands
from wherever you are.

## Development

Requires [uv](https://docs.astral.sh/uv/). Python 3.12 is installed by uv from `.python-version`.

```bash
uv sync --all-packages --all-groups   # install every workspace member and dev tools
uv run ruff check . && uv run ruff format --check .
uv run mypy
uv run pytest
uv run uvicorn mermia_api.main:app --reload   # local API at http://127.0.0.1:8000/health
TAMAL_ENV=development uv run uvicorn tamal_mock_api.app:app --port 8600   # Tamal mock API, docs at http://127.0.0.1:8600/docs
```

Or run all checks at once: `.claude/skills/check/check.sh` (`/check` in Claude Code).

Layout (a `uv` workspace, see `docs/kickoff/09-architecture.md` §1):
- `apps/api`: the one FastAPI service.
- `packages/*`: shared code, starting with `packages/contracts` (MR-10) and `packages/db` (MR-14).

CI (`.github/workflows/ci.yml`) runs ruff, mypy and pytest on every PR, plus pgTAP once a `supabase/` project exists.

## Database

Once per clone or worktree, run `scripts/setup_local_signing_key.sh`, then
`supabase stop && supabase start`. It writes the ES256 key local Auth signs session tokens with,
as hosted Supabase does (`supabase/signing_keys.json`, gitignored; `--force` replaces it), so a
real login works against the local API. Without it `supabase start` fails.

```bash
supabase start -x realtime,storage-api,imgproxy,mailpit,postgres-meta,studio,edge-runtime,logflare,vector,supavisor
supabase db reset          # applies every migration from an empty database
supabase test db           # pgTAP: structure, privileges, tenant and location isolation
supabase stop --no-backup
```

Migrations are created with `supabase migration new <name>` and never edited once merged.
A new table must call `app.finish_table(...)` in the same migration (RLS, privileges, text
checks) and tag its unit columns with `app.tag(...)`; the catalog test fails otherwise.

## Onboarding a tenant (concierge)

One command creates a restaurant, its locations and its users with their roles, from a spec
file (YAML or JSON; start from `apps/api/src/mermia_api/admin/example.yaml`, and keep real
specs out of git because they hold phone numbers):

```bash
export MERMIA_DB_URL=postgresql://postgres:postgres@127.0.0.1:<your stack's port>/postgres   # the admin (postgres) URL
uv run python -m mermia_api.admin pilot.yaml --operator <you> --dry-run   # report, save nothing
uv run python -m mermia_api.admin pilot.yaml --operator <you>             # apply, in one transaction
```

Each user gets an `app_user`, a verified WhatsApp identity (so the channel can resolve the
sender) and a `membership`: `owner`, `admin` and `support` see every location by default; a
`manager` lists theirs. The first run creates the tenant and prints its id: add it to the spec
as `tenant.id` before rerunning (a spec without an id is refused when a tenant with that name
exists). Rerunning the same file then changes nothing; edit it and rerun to update. A phone
that already belongs to someone under another name is refused, and a member of another tenant
needs `existing_user: true`. Nothing is deleted (members left out of the spec keep their
access; the run warns), every change writes an `audit_log` row with your `--operator` handle,
and phone numbers are printed masked. A real run against the local database adds a second
tenant that some seed tests do not expect; `supabase db reset` brings it back to the seed.

## Contracts package

```bash
cd packages/contracts
uv run pytest                                   # contract tests, no database needed
export MERMIA_DB_URL=postgresql://postgres:postgres@127.0.0.1:<your stack's port>/postgres   # no default: gen_db_models refuses without it, db tests skip
uv run pytest -m db                             # generated models against the live schema
uv run python -m mermia_contracts.tools.gen_db_models           # regenerate db/models.py
uv run python -m mermia_contracts.tools.gen_db_models --check   # fail if it is stale
```

`mermia_contracts/db/models.py` is generated from the migrated database; never edit it. After
any migration, run `supabase db reset` and regenerate. The exposure test through the Data API
(`uv run pytest -m rest`) also needs `MERMIA_API_URL` and `MERMIA_API_KEY` from
`supabase status -o env` (local demo values), and `MERMIA_SIGNING_KEYS_FILE`, the path of
`supabase/signing_keys.json`: the tests sign their tokens with that local key.

## Units, conversion and rounding

| What | Type | Unit |
|---|---|---|
| Ledger amounts (sales, taxes, tips, totals, prices, margins, dish cost) | `bigint` | centavos |
| Unit prices and unit costs (`ingredient_price`, `purchase_line`) | `numeric(20,6)` | pesos per base unit (per purchase unit on `purchase_line`) |
| Quantities | `numeric(18,6)` | the row's unit |
| Percentages (`*_pct`) | `numeric(7,4)` | **percent points**: 34.1 means 34.1 %, never 0.341 |
| Tax rate | `numeric(5,4)` | fraction: 0.1600 is 16 % |

Convert pesos to centavos once, at the end of a calculation: `round(pesos * 100)` (half away
from zero). Never round intermediate results and never use floating point for money.

## Security model in one paragraph

Every table has row-level security; clients read through `authenticated` with the claims
`tenant_id`, `app_role` and `location_ids` (never the JWT `role` claim). An absent, empty or
malformed `location_ids` means no location; only an explicit `null` from a trusted issuer, for a
membership with `all_locations = true`, means all. Ten tables are backend-only. RLS reads claims
but does not make them trustworthy: see sections 7.5 and 7.6 of
`docs/superpowers/specs/2026-10-18-mr-10-contracts-schema-design.md` for who may issue them and
what production needs before real data is loaded.

## Visibility

This repository is **private** (decided 2026-12-02, TM-126). It holds customer interviews,
pricing and business plans. It lives at `ta-mal/tamal` (moved there from `mermia-tech/tamal` in December 2026); the final
name and domain are still to be chosen (TM-130).
