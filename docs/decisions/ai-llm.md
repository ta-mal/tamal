# AI and LLM

Owner: both founders. The model-choice memo stays in [llm.md](llm.md) as written; this file is the status and the rules.

## Now

Status (2026-12-09): AI never produces a number (T10); no model is chosen; the WhatsApp agent refuses the POS roles (proposed).

- 2026-12-07: no model is chosen. [llm.md](llm.md) is provisional since 2026-10-31: the eval gate was built (#69) and a preliminary run showed that neither model tested passed.
- 2026-12-07: the final eval run (MR-68) needs paid keys for three vendors. The eval harness is parked under `legacy/eval` (#300), so reviving it comes first.
- In the MVP the model has one job: read a photo of a supplier note into a draft purchase that a person confirms, capped per plan and metered (T10).
- 2026-12-09: on main: #442 (TM-275): the agent's `answer()` answers only owner, admin, manager and support; cashier, waiter and kitchen get one fixed refusal before any template, LLM call or approval tap. The WhatsApp channel (#234) is not built yet; it must pass the role from `member_role()`. See the entry below (proposed).

## Open questions

### 2026-10-31 · Which model for the MVP photo capture and, later, for the agent?

- Decides: both. Deferred from MR-20 to MR-68. Discussed: [llm.md](llm.md).

### 2026-12-09 · Should any POS role use the WhatsApp agent?

- Today (proposed, TM-275): no. Options: keep it closed; or open part of it to a role, for example kitchen sending a photo of a supplier note, which needs its own permission and its own refusals per tool. Decides: both.

## Decisions

### 2026-12-09 · The WhatsApp agent answers only roles that read reports, costs, inventory and alerts

- Status: proposed
- Recorded by: PR #442, author campolloram, merged by campolloram; reviewed by no one but agent reviewers. Issue #275 (from the security review of TM-265) left open which role sees what; ERMO's agent took the least-access option, not confirmed by either founder.
- Why: the POS roles must not read cost, sales or purchase data through the agent. The read RPCs already refuse them (TM-277, #286), but nothing stopped their messages from reaching the LLM, the menu and the approval taps.
- What it means: `answer()` takes the member's role, which the caller reads with `member_role()` from `public.membership.role` for the request's tenant and user (never from the message), and answers only a role holding all four permissions the read RPCs ask for: `reports.read`, `costing.read`, `inventory.read`, `alerts.read` (`apps/api/src/mermia_api/agent/access.py`). Today that is owner, admin, manager and support. Cashier, waiter and kitchen get, to every message, tap or photo: "Tu puesto no tiene acceso a la información del restaurante por WhatsApp. Si necesitas un dato, pídeselo al dueño o al gerente." No template RPC, no LLM call, no confirmation handler runs. A user with no membership in the tenant, or a stored role the code does not know, gets the existing no-role reply; a known role missing from the permission table gets the refusal. Example: a waiter who writes "¿cuánto vendimos ayer?" gets the refusal; the owner asking the same gets the figure. A database test checks that the gate refuses exactly the roles the read RPCs refuse. Reversible: opening a role means adding it to the permission table or changing `AGENT_PERMISSIONS`.
- Links: #275, #286 (TM-277), `apps/api/tests/agent/test_role_gate.py`, `apps/api/tests/agent/test_role_gate_db.py`.

### 2026-12-02 · AI helps; it never produces a number

- Status: active
- Decided by: both (T10 accepted in #119)
- Why: owners need figures that are exact (see `money.md`).
- What it means: alerts are rules in code; the daily summary is assembled from the database. When recommendations arrive (v1.1), every figure still comes from the database and every change goes through the existing propose-and-approve flow. The MermIA agent rules in `CLAUDE.md` ("Agent rules": the LLM never calls `apply_*`; no phone numbers, RFCs or full staff names go to the LLM) apply when the agent returns, see `legacy.md`.
- Links: `docs/tamal/01-architecture.md` T10, `PRODUCT.md`, `CLAUDE.md` ("Agent rules").

### 2026-10-31 · No LLM model is chosen yet

- Status: active
- Recorded by: PR #69, author p0sin, merged by mermia-tech; no review. The PR credits "the product owner" without a name.
- Why: the preliminary run (1 run, 2 models) was too small. Neither GPT-5.6 Luna nor Gemini 3.5 Flash-Lite passed every threshold.
- What it means: keep the provider behind a thin adapter so the choice is a config change. Decide with the final run described in [llm.md](llm.md), applying the decision rule of the MR-20 spec.
- Links: PR #69, issue #20, [llm.md](llm.md), `docs/kickoff/13-llm-and-token-strategy.md`.
