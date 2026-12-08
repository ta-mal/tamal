# Legacy: the parked WhatsApp agent

Owner: both founders.

## Now

Status (2026-12-07): the WhatsApp agent and eval harness are parked under `legacy/` (#300); the channel returns in v1.1.

- 2026-12-07: `apps/eval` and `apps/mock-rpc` are under `legacy/` (#300, Arturo, 2026-12-06), out of the uv workspace, `mypy_path` and ruff. CI does not lint or test them.
- 2026-12-07: still live and tested: the agent contracts in `packages/contracts`, the Soft Restaurant and CFDI parsers, and the router tests in `apps/api` (they read the parked eval cases from `legacy/eval/cases`).
- Next: the WhatsApp channel returns in v1.1, probably in another shape.

## Open questions

- None open.

## Decisions

### 2026-12-06 · The WhatsApp-agent code is parked under `legacy/`

- Status: active
- Recorded by: PR #300, author p0sin, merged by p0sin; no review. It follows the 2026-11-30 roadmap.
- Why: the assistant returns in v1.1, so the code should not slow every check until then.
- What it means: history is kept (`git mv`). To revive one folder, follow `legacy/README.md` (move back to `apps/`, add to the workspace and `mypy_path`, `uv lock`, restore the `.gitignore` entry, check it still passes; it will have drifted). Parsers stay where they are because the ERP reuses them.
- Links: PR #300, issue #129, `legacy/README.md`, `docs/tamal/00-roadmap.md` ("Reused from MermIA").

### 2026-11-30 · Park the agent, the eval harness and the other POS's parsers

- Status: active
- Decided by: both
- Why: Tamal is a POS and an ERP; the parsers for another POS's exports come back as import connectors in v1.2+.
- What it means: parked, not deleted. The MermIA agent rules in `CLAUDE.md` ("Agent rules": the 12 tools, no `apply_*` by the LLM, no phone numbers, RFCs or full staff names to the LLM) apply only when the agent returns. T10 (`ai-llm.md`) covers the MVP photo capture.
- Links: `docs/tamal/00-roadmap.md` ("Reused from MermIA"), `docs/tamal/01-architecture.md` T1.
