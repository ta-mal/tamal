# Decision log (bitácora)

One place for what we decided, by topic and by date. It is also the project STATUS. Both founders and
all their agents read it before starting and update it in the same PR as the code.

## How it works

1. **One file per topic**: `docs/decisions/<topic>.md`. The index below holds only stable columns, so two PRs on different topics never touch the same line and never conflict. Status and dates live in each topic's `## Now`.
2. **Each file has three sections, in this order**:
   - `## Now`: first line `Status (YYYY-MM-DD): <one line>`, then what is live on main (with PR numbers), what is in progress (PRs, branches, whose), what is next, what it waits on. Dated bullets.
   - `## Open questions`: each one is a `### YYYY-MM-DD · <short title>` heading with the question, the options, who decides, where it is discussed. Refer to a question by file and heading, never by number.
   - `## Decisions`: newest first. Heading `### YYYY-MM-DD · <short title>`.
   - **Per-ticket entry files (TM-2039).** For `pos-sync` and `process`, a PR never edits the "Now" list or adds to the end of the topic file (every PR did, so they conflicted). It adds `docs/decisions/entries/<topic>/TM-<n>.md` (a second PR of one ticket: `TM-<n>-<slug>.md`): first line the entry heading, then the fields below, plus an optional `- Now: <dated text>` line that is what a "Now" bullet used to be. Older entries stay where they are. List them newest first: `python3 scripts/decision_entries.py index [<topic>] [--now]`. CI ("Branch clash") fails a PR that adds a "Now" bullet or a `###` entry to those two files, or a line to the header of `docs/tamal/03-api-contract.md` (a contract change is logged by its note in `changes/contract/`). Other topics keep the old way until they start to conflict.
3. **A decision entry has these fields**: `Status`, `Decided by` or `Recorded by`, `Why`, `What it means`, `Links`.
   - `Status` is `active`, `proposed` (one founder's rule that the other has not confirmed), `superseded by <link to the entry>`, or `deprecated since YYYY-MM-DD (removal: <ticket or condition>)`.
   - Credit exactly what the evidence shows. Use `Decided by: <founder>` only where a doc, comment or PR body quotes that founder deciding (name the source), or for ERMO's own decision in chat ("ERMO (in chat, recorded by his agent)"). Otherwise write `Recorded by: PR #n, author <x>, merged by <y>; reviewed by <z> (approved / changes requested / no review)`, taken from `gh pr view <n> --json reviews,author,mergedBy`. Never write "approved by" for an author merging his own PR.
4. **Entries are append-only, like migrations.** Never delete or rewrite one. Only its `Status` line changes when it is superseded or deprecated. The new entry links back to the old one.
5. **Dated titles, not numbers.** The two founders' agents never collide on an id.
6. **Every entry links to where it was decided or recorded** (a PR, an issue, a doc). No link, no entry. Never invent a decision.
7. **Every PR that changes a topic updates that topic's `## Now`** as it will read once the PR is merged (for example "on main: #<this PR>"), and adds an entry for each decision it makes or changes. For `pos-sync` and `process` both go in the PR's entry file (see item 2), never in the topic file. The PR body's `## Decisions` section lists the entries, or says `none`.
8. **Where sources disagree**: `docs/tamal/` wins over older MermIA text. If the log and `CLAUDE.md` or another doc disagree, do not pick one: add a bullet to `## Open questions`, ask your founder, and follow the older written rule until both founders agree. One exception: a founder's own PRs may follow a proposed rule he decided himself, as long as the log records it (today: ERMO's own contract PRs, see `process.md`). Everything else follows the older written rule.
9. **Use `/pr`** (`.claude/skills/pr/SKILL.md`) to catch up, open and merge PRs.

## Topics

| Topic | File | Owner |
|---|---|---|
| Process | [process.md](process.md) | both |
| Product scope | [product-scope.md](product-scope.md) | both |
| Architecture | [architecture.md](architecture.md) | both |
| Contracts and API | [contracts-api.md](contracts-api.md) | Arturo (API platform); Guillermo for `/v1/pos/*` |
| POS sync | [pos-sync.md](pos-sync.md) | Guillermo |
| POS auth and pairing | [pos-auth-pairing.md](pos-auth-pairing.md) | Guillermo |
| Go-live checklist (POS tablets, pilot) | [go-live.md](go-live.md) | Guillermo |
| Data model | [data-model.md](data-model.md) | both (POS tables Guillermo, ERP tables Arturo) |
| Money | [money.md](money.md) | both |
| Invoices and CFDI | [invoices-cfdi.md](invoices-cfdi.md) | Arturo (ERP purchasing, CFDI import #202); Guillermo (parked MR-36 parser) |
| Legacy | [legacy.md](legacy.md) | both |
| AI and LLM | [ai-llm.md](ai-llm.md) | both |

Also here: [llm.md](llm.md), the MR-20 model memo (kept as written).

## How to find things

```bash
grep -rn "^Status (" docs/decisions                        # the status line of every topic
grep -rn "^- Status: deprecated" docs/decisions            # everything deprecated
grep -rn "^- Status: proposed" docs/decisions              # rules waiting for the other founder
grep -n "^- Status: active" docs/decisions/<topic>.md      # the rules in force for a topic
grep -n "^### " docs/decisions/*.md                        # every entry and open question, by date
python3 scripts/decision_entries.py index pos-sync --now   # the per-ticket entries of a topic, newest first
grep -rln "#<pr number>" docs/decisions                    # which topics a PR touched
```

## Deprecated sources

`docs/ai-context/` is a snapshot from 2026-10-18 and is out of date. Each file carries a banner that points here. See `process.md`.
