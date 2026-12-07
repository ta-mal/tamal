# Process: tickets, branches, reviews, merging, languages

Owner: both founders.

## Now

- 2026-12-07: this decision log and the `/pr` skill are added (TM-decisions, branch `TM-decisions-pr-skill`, PR to follow). Until it merges, the `/pr` steps are not on main.
- 2026-12-07: the merge rule below is in force. It is also written in the local `CLAUDE.md` of ERMO's checkout, but that line is not on main yet. Do not copy it into `CLAUDE.md` in this PR.
- 2026-12-07: `docs/ai-context/` is deprecated (entry below). Its files carry a banner.
- Next: Arturo confirms the contract-PR rule (open question 1).

## Open questions

1. **Does the merge rule cover PRs that change contracts?** Arturo to confirm.
   - Context: `CLAUDE.md` on main says "Both devs approve contract changes" and `docs/tamal/03-api-contract.md` section 7 says "Both devs approve" (CODEOWNERS lists both owners as alternatives). ERMO confirmed on 2026-12-05 that each founder merges his own PRs also when they change contracts.
   - Options: (a) keep "both approve" and treat the 2026-12-05 entry as void; (b) the author merges alone and the other founder is informed; (c) the other founder must approve contract PRs only.
   - Decides: Arturo and ERMO. Asked: 2026-12-07. Discussed: nowhere yet; ERMO relays it.
   - Until answered, follow the 2026-12-05 entry (ERMO's instruction) and request the other founder as reviewer.

## Decisions

### 2026-12-07 · Decision log in the repo, and the `/pr` skill

- Status: active
- Decided by: ERMO (design stated 2026-12-07); Arturo to confirm
- Why: two founders each run their own agents and each merges his own PRs. Each side's agents need to know what the other side did and decided. A log in the repo is reviewed in the same PR as the code, every agent has it on checkout, and git keeps its history. A wiki, Discussions or a Projects board would not.
- What it means: read `docs/decisions/README.md` and the topic file before starting. Update the topic in the PR that changes it. Open and merge PRs with `/pr`. The PR template has a "Decisions" section.
- Links: this PR (TM-decisions), `.claude/skills/pr/SKILL.md`, `.github/pull_request_template.md`, `docs/decisions/README.md`.

### 2026-12-07 · `docs/ai-context/` is deprecated

- Status: deprecated since 2026-12-07 (removal: when nothing links to it; delete nothing now)
- Decided by: agent, approved by ERMO (brief of 2026-12-07)
- Why: it is a snapshot from 2026-10-18 (branch `MR-10-contracts-schema` at `094fecd`) written for ChatGPT as a planning companion. It predates the Tamal pivot of 2026-11-30 and most of what is on main.
- What it means: do not use it as a source. Each file has a one-line banner pointing to `docs/decisions/README.md`. Use `docs/tamal/`, `CLAUDE.md` and this log.
- Links: `docs/ai-context/00-overview-and-prompting.md` (states the snapshot date), `docs/tamal/00-roadmap.md` (the pivot).

### 2026-12-05 · The merge rule also covers PRs that change contracts

- Status: active (Arturo to confirm; see open question 1)
- Decided by: ERMO
- Why: ERMO confirmed on 2026-12-05 that the 2026-12-03 rule holds for contract changes too. The older "Both devs approve contract changes" line predates this. No other reason is recorded.
- What it means: the author of a contract PR merges it after the skeptic review and green CI. Request the other founder as reviewer for information only.
- Links: PRs #290, #284 and #110 ask "needs p0sin's approval" for contract text, which is the older rule; `CLAUDE.md` ("Both devs approve contract changes"); `.github/CODEOWNERS`.

### 2026-12-03 · Each founder merges his own PRs

- Status: active
- Decided by: both (ERMO reported the agreement)
- Why: not recorded in a source; ERMO reported the agreement.
- What it means: ERMO and Arturo each merge their own PRs without waiting for the other's review. Our PRs need a skeptic review (`/review`) and green CI first. The other founder is requested as reviewer for information only. This does not by itself settle the contract rule (see 2026-12-05 and open question 1).
- Links: ERMO's report of 2026-12-03 (no earlier written source; recorded first in this log).

### 2026-11-30 · Ticket and branch naming is `TM-<issue number>`

- Status: active
- Decided by: both (founders' planning meeting of 2026-11-30, as recorded in the ticket guide and `CLAUDE.md`)
- Why: the pivot to Tamal. `MR-` tickets belong to the earlier plan and are closed.
- What it means: branch `TM-<n>-slug`, commit `TM-<n>: <what changed>`, PR title like the issue, body `Closes #<n>`. Epics are issues labelled `epic` with stories as sub-issues. Squash merge, PRs under about 400 lines. The "Branch `MR-<n>-slug`" line lower in `CLAUDE.md` is the earlier plan's text.
- Links: `CLAUDE.md` ("Tickets"), `docs/process/ticket-guide.md` (banner at the top).

### 2026-11-30 · Languages

- Status: active
- Decided by: both (carried over from the MermIA conventions)
- Why: customers are Mexican restaurants; the code and dev talk are English.
- What it means: code, technical docs and dev communication in English. Everything customers see (UI text, reports, messages, marketing) in Mexican Spanish, in the "tú" voice. Every API error carries `message` and `message_es`.
- Links: `CLAUDE.md` ("Conventions"), `PRODUCT.md` ("Brand Commitments"), `docs/tamal/03-api-contract.md` section 1 rule 7.

### 2026-11-30 · Owners

- Status: active
- Decided by: both (meeting of 2026-11-30; the two open areas were assigned in the roadmap)
- Why: not stated beyond the assignment; the roadmap says the POS endpoints went to Guillermo because the sync client and server are one problem.
- What it means: Guillermo owns app platform and POS, including `/v1/pos/*`. Arturo owns design, API platform and ERP. A few read-only ERP screens go to Guillermo to balance the load.
- Links: `CLAUDE.md` ("Owners"), `docs/tamal/00-roadmap.md` ("Who does what").

### 2026-11-30 · The repo carries no customer names

- Status: active
- Decided by: both
- Why: the interviews covered real restaurants and people (the roadmap names none).
- What it means: never name an interviewed restaurant or person in code, docs, commits or tickets. The demo restaurant "Taquería El Güero" is fictional.
- Links: `CLAUDE.md` ("Public repo"), `docs/tamal/00-roadmap.md`, `PRODUCT.md` ("Evidence on Hand").
- Conflict: `CLAUDE.md` still says "Public repo", while PR #269 (2026-12-02) records the repo as private. The rule applies either way.
