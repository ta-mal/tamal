# Money

Owner: both founders. Rules: `docs/tamal/03-api-contract.md` section 4, `tamal_contracts/money.py`, `packages/api-contracts/vectors/totals.json`, `packages/money`.

## Now

Status (2026-12-07): integer centavos; prices include IVA; one totals engine; nothing in progress.

- 2026-12-07: on main: the totals engine on the server and in the client with shared test cases, compared on random orders (#278).
- Nothing in progress on money rules.

## Open questions

- None open. (Pay-at-table commission is in `product-scope.md`, "Pay-at-table QR".)

## Decisions

### 2026-12-02 · Integer centavos, prices include IVA, one totals engine

- Status: active
- Decided by: both (T8 accepted in #119)
- Why: owners said their current POS does not close to the centavo with tips and split checks. Tamal must be boringly exact.
- What it means: money is an integer number of centavos everywhere, within plus or minus 2^53 - 1; no floats. Menu prices include IVA. One written algorithm for totals, implemented on the server and in the client with shared test cases. A split check always adds up to the order: leftover centavos go to the first checks.
- Links: `docs/tamal/01-architecture.md` T8, `docs/tamal/03-api-contract.md` section 4, PR #278 (commit 040b378), `PRODUCT.md` ("Product Principles" 4).

### 2026-12-02 · Quantities, unit prices, percentages and rates are decimal strings

- Status: active
- Decided by: both (contract v0.4)
- Why: no client ever rounds them through a float.
- What it means: `"1.5"`, `"34.1"` (percent points), `"0.16"` (a rate). A JSON number is refused, also a whole one. Unit prices are pesos per unit without IVA. Whole numbers of a POS document that are not money (modifier counts, check `seq`) stop at 9,999.
- Links: `docs/tamal/03-api-contract.md` section 1 rules 3 and 9, `CLAUDE.md` ("Tamal wire rules").

### 2026-11-30 · MermIA money conventions still apply to the database

- Status: active
- Decided by: both (carried from MermIA; `CLAUDE.md` "Conventions")
- Why: the schema and costing engine are reused.
- What it means: bigint centavos in the database; unit prices numeric pesos; `*_pct` in percent points (34.1 means 34.1 %); no floats; round once at the end. The LLM never computes money (see `ai-llm.md`).
- Links: `CLAUDE.md` ("Conventions", "Agent rules"), `docs/tamal/00-roadmap.md` ("Reused from MermIA").
