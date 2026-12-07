# Decision log (bitácora)

One place for what we decided, by topic and by date. It is also the project STATUS. Both founders and
all their agents read it before starting and update it in the same PR as the code.

## How it works

1. **One file per topic**: `docs/decisions/<topic>.md`. Two PRs on different topics never conflict.
2. **Each file has three sections, in this order**:
   - `## Now`: what is live on main (with PR numbers), what is in progress (PRs, branches, whose), what is next, what it waits on. Dated bullets.
   - `## Open questions`: the question, the options, who decides, the date asked, where it is discussed.
   - `## Decisions`: newest first. Heading `### YYYY-MM-DD · <short title>`.
3. **A decision entry has these fields**: `Status`, `Decided by`, `Why`, `What it means`, `Links`.
   - `Status` is `active`, `superseded by <link to the entry>`, or `deprecated since YYYY-MM-DD (removal: <ticket or condition>)`.
   - `Decided by` is ERMO, Arturo, both, or "agent, approved by <name>".
4. **Entries are append-only, like migrations.** Never delete or rewrite one. Only its `Status` line changes when it is superseded or deprecated. The new entry links back to the old one.
5. **Dated titles, not numbers.** The two founders' agents never collide on an id.
6. **Every entry links to where it was decided or recorded** (a PR, an issue, a doc). No link, no entry. Never invent a decision.
7. **Every PR that changes a topic updates that topic's `## Now`**, adds an entry for each decision it makes or changes, and touches the index row below. A PR with no decisions says "Decisions: none".
8. **Where the docs disagree**: `docs/tamal/` wins over older MermIA text; this log wins over both for process. If two sources conflict, write the conflict in `## Open questions` and ask the owner.
9. **Use `/pr`** (`.claude/skills/pr/SKILL.md`) to catch up, open and merge PRs.

## Topics

| Topic | File | Owner | Status in one line | Updated |
|---|---|---|---|---|
| Process | [process.md](process.md) | both | Each founder merges his own PRs; ours need a skeptic review and green CI. Contract-PR rule awaits Arturo. | 2026-12-07 |
| Product scope | [product-scope.md](product-scope.md) | both | Tamal is a POS and an ERP in one app; milestones M0, M1, M2, then v1.1+. | 2026-12-07 |
| Architecture | [architecture.md](architecture.md) | both | T1 to T10 accepted 2026-12-02; T3 only while the Android tablet check H2 holds. | 2026-12-07 |
| Contracts and API | [contracts-api.md](contracts-api.md) | Arturo (API platform); Guillermo for `/v1/pos/*` | Contract v0.4 merged; `/v1` skeleton live (#301); ERP half is a first draft. | 2026-12-07 |
| POS sync | [pos-sync.md](pos-sync.md) | Guillermo | Snapshot, pull and push data layers merged; routes wait on #148 follow-ups; clock-reset question open (#296). | 2026-12-07 |
| POS auth and pairing | [pos-auth-pairing.md](pos-auth-pairing.md) | Guillermo | Six-digit code pairing in contract 5.8; PR #263 open; pairing method and dated-price start undecided. | 2026-12-07 |
| Data model | [data-model.md](data-model.md) | both (POS tables Guillermo, ERP tables Arturo) | Migrations append-only; role-based reads (#286); ERP tables merged (#279). | 2026-12-07 |
| Money | [money.md](money.md) | both | Integer centavos; prices include IVA; one totals engine. | 2026-12-07 |
| Invoices and CFDI | [invoices-cfdi.md](invoices-cfdi.md) | Guillermo (supplier CFDI import); Arturo (ERP purchasing) | Supplier CFDI becomes price proposals (#110); same-day gap open (#285). | 2026-12-07 |
| Legacy | [legacy.md](legacy.md) | both | WhatsApp agent and eval parked under `legacy/` (#300); returns in v1.1. | 2026-12-07 |
| AI and LLM | [ai-llm.md](ai-llm.md) | both | AI never produces a number (T10); no model chosen; details in [llm.md](llm.md). | 2026-12-07 |

Also here: [llm.md](llm.md), the MR-20 model memo (kept as written).

## How to find things

```bash
grep -rn "^- Status: deprecated" docs/decisions            # everything deprecated
grep -n "^- Status: active" docs/decisions/<topic>.md      # the rules in force for a topic
grep -n -A12 "^## Open questions" docs/decisions/*.md      # every open question
grep -rn "Arturo to confirm" docs/decisions                # waiting on Arturo
grep -rln "#<pr number>" docs/decisions                    # which topics a PR touched
```

## Deprecated sources

`docs/ai-context/` is a snapshot from 2026-10-18 and is out of date. Each file carries a banner that points here. See `process.md`.
