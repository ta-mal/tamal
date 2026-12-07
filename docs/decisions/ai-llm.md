# AI and LLM

Owner: both founders. The model-choice memo stays in [llm.md](llm.md) as written; this file is the status and the rules.

## Now

- 2026-12-07: no model is chosen. [llm.md](llm.md) is provisional since 2026-10-31: the eval gate was built (#69) and a preliminary run showed that neither model tested passed.
- 2026-12-07: the final eval run (MR-68) needs paid keys for three vendors. The eval harness is parked under `legacy/eval` (#300), so reviving it comes first.
- In the MVP the model has one job: read a photo of a supplier note into a draft purchase that a person confirms, capped per plan and metered (T10).

## Open questions

1. **Which model for the MVP photo capture and, later, for the agent?** Decides: both. Asked: 2026-10-31 (MR-20, deferred to MR-68). Discussed: [llm.md](llm.md).

## Decisions

### 2026-12-02 · AI helps; it never produces a number

- Status: active
- Decided by: both (T10 accepted in #119)
- Why: owners need figures that are exact (see `money.md`).
- What it means: alerts are rules in code; the daily summary is assembled from the database. When recommendations arrive (v1.1), every figure still comes from the database and every change goes through propose and approve. The pending-change flow (`propose_change`, then confirmation, then `apply_pending_change`) is the only path to a write; the LLM never calls `apply_*`. No phone numbers, RFCs or full staff names go to the LLM.
- Links: `docs/tamal/01-architecture.md` T10, `PRODUCT.md`, `CLAUDE.md` ("Agent rules").

### 2026-10-31 · No LLM model is chosen yet

- Status: active
- Decided by: "the product owner" (not named in PR #69)
- Why: the preliminary run (1 run, 2 models) was too small. Neither GPT-5.6 Luna nor Gemini 3.5 Flash-Lite passed every threshold.
- What it means: keep the provider behind a thin adapter so the choice is a config change. Decide with the final run described in [llm.md](llm.md), applying the decision rule of the MR-20 spec.
- Links: PR #69, issue #20, [llm.md](llm.md), `docs/kickoff/13-llm-and-token-strategy.md`.
