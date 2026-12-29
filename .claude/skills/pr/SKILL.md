---
name: pr
description: Open, document, review and merge a pull request in Tamal, and catch up on what the other founder's agents did and decided. Use when starting a ticket, before opening a PR, when opening or merging a PR, or when asked what changed or what was decided lately.
argument-hint: "[claim | catch-up | open | merge <n>]"
---

# pr

Mode: `$ARGUMENTS` (`claim`, `catch-up`, `open` or `merge <n>`). With no argument, ask which one.

Two founders (ERMO, GitHub `campolloram`; Arturo, GitHub `p0sin`) each run their own agents and each merge their own PRs. The decision log in `docs/decisions/` is how each side learns what the other decided. Its rules are in `docs/decisions/README.md`. Wrap `gh` and `git` network commands with a time limit: `perl -e 'alarm 90; exec @ARGV or die "exec failed: $!\n"' <cmd>`. Every `gh` command takes `-R ta-mal/tamal`: a checkout cloned before the repo was renamed has an `origin` with the old name, and then `gh pr list --search` returns `[]` with no error. An empty merged list over a week is suspicious: recheck with `gh pr list -R ta-mal/tamal --state merged --limit 10`.

## claim

Run before starting a ticket, before `catch-up` (proposed, see `docs/decisions/process.md`: Arturo and his agents still need to agree; the CI check applies to every PR from the merge on).

1. Check that nobody has it: `gh pr list -R ta-mal/tamal --state open --limit 100` (drafts are included) for a PR that names the issue, and `gh issue view <n> -R ta-mal/tamal --json assignees`. If someone else has claimed it, skip the work and say so.
2. Claim it: `gh issue edit <n> -R ta-mal/tamal --add-assignee @me`. As soon as the branch has its first commit, push it and open a draft PR (`gh pr create -R ta-mal/tamal --draft`) with `Closes #<n>` in the body. Mark it ready in `open` step 6.
3. Never pick a version number (TM-1931). A PR that changes the contract (`packages/api-contracts`: src, openapi, vectors) adds `packages/api-contracts/src/tamal_contracts/changes/contract/TM-<n>.md`, one line: what changed and whether it breaks clients. A PR that needs a newer tablet app adds `.../changes/min_app/TM-<n>.md`, one line: what an older app gets wrong. Leave `API_VERSION`, `apps/app/package.json`'s version and render.yaml's `TAMAL_MIN_APP_VERSION` alone: the numbers are counted from the notes once the PR is on main (`GET /v1/health`), so PR titles, notes and decision entries name the ticket, never "contract 0.x". The "Branch clash" CI job (`scripts/check_branch_clash.py`) fails a PR whose new migration has a timestamp at or before main's newest, a contract PR that adds no contract note, and any PR that deletes or renames a note or lowers `changes/bases.json`. The note rules read only the PR's own changes, so a moving main does not turn them red; `merge` re-runs the check on current main for migrations. Fix: rename the migration, or add the note.

## catch-up

Run at the start of any ticket and again before opening a PR.

1. `git fetch origin`.
2. Find what changed in the log since you last looked. The date: the newest `## Now` bullet date you read last time, else 14 days ago. Then:
   - `git log origin/main --since=<date> --format='%h %ad %an %s' -- docs/decisions`
   - `git diff <oldest commit above>^ origin/main -- docs/decisions`
   - PRs merged since: `gh pr list -R ta-mal/tamal --state merged --limit 100 --search "merged:>=<date>" --json number,title,author,body,mergedAt` (read the "Decisions" section of each body).
3. Read `docs/decisions/README.md` (`git show origin/main:docs/decisions/README.md`).
4. Read "Now" and "Open questions" in every topic file the work touches: `git ls-tree --name-only origin/main docs/decisions/`, then `git show origin/main:docs/decisions/<topic>.md`. For `pos-sync` and `process` also read the newest per-ticket entries: `python3 scripts/decision_entries.py index <topic> --now` (TM-2039).
5. Check overlap: `gh pr list -R ta-mal/tamal --state open --limit 100 --json number,title,author,files`. Compare the files of the other founder's open PRs with the files you plan to change.
6. Check migrations: `git ls-tree --name-only origin/main supabase/migrations/ | tail -1` for main's newest, and `gh pr view <n> -R ta-mal/tamal --json files` for each open PR that touches `supabase/migrations/`. Yours must sort after the newest.
7. Report in short bullets only what changes the plan:
   - a superseded or deprecated rule you were about to follow;
   - a new open question that blocks you, or one waiting on you;
   - an open PR by the other founder on the same files;
   - a migration that now sorts after yours.
   If nothing changes the plan, say "catch-up: nothing changes the plan".

## open

Run before pushing a PR.

1. Rebase or merge `origin/main` into your branch (`git merge --no-commit origin/main`, then commit). Check that your migrations sort after main's newest, and renumber if not.
2. Update the decision log in the same PR:
   - a new entry for every decision the PR makes or changes (format below). For `pos-sync` and `process` it is a new file `docs/decisions/entries/<topic>/TM-<n>.md`, never an edit to the end of the topic file; other topics get it in the topic file;
   - `Status:` changes on entries it supersedes or deprecates, with a link to the new entry;
   - the topic's `## Now` (live on main, in progress, next, blocked on), written as it will read once this PR is merged (for example "on main: #<this PR>"), and its `## Open questions`. For `pos-sync` and `process` the "Now" text is the `- Now: <dated text>` line of the entry file, never a new bullet in the topic file;
   - never a line in the header of `docs/tamal/03-api-contract.md`: a contract change's one-line note `changes/contract/TM-<n>.md` is its change log. CI ("Branch clash", `scripts/decision_entries.py check`) fails a PR that edits those shared lists.
   The README index holds only Topic, File and Owner: touch it only for a new topic. List the entries in the PR body's `## Decisions` section, or write `none` there.
3. Mark each follow-up: file an issue, and put a one-line `# TODO: #<issue> <what>` at the spot in the code.
4. Run `/check`, then `/review` (the skeptic review). Fix every must-fix and run `/check` again.
5. Fill `.github/pull_request_template.md` completely. `/review` only replies in chat, so write the review summary into the body's "Review" section (or one PR comment titled "Review summary" that the body links): the verdict per round (SHIP or FIX FIRST) with the full commit sha the reviewer read (`git rev-parse HEAD` of the reviewed tree), findings fixed, findings deferred with issue numbers, and any decision left open. Never cite a local or untracked path (`handoffs/`, a scratch file): the other founder and his agents can't read it. A review file you want kept goes in the PR as a tracked file or in the comment.
6. Open the PR (or mark your draft ready with `gh pr ready <n> -R ta-mal/tamal`) and request the other founder as reviewer. This is for information; it does not block merging, except for the contract rule below.

A decision entry:

```markdown
### YYYY-MM-DD · <short title>

- Status: active | proposed
- Decided by: <founder> (quote the doc, comment or PR body where he decides); or ERMO (in chat, recorded by his agent)
  -- or --
- Recorded by: PR #<n>, author <x>, merged by <y>; reviewed by <z> (approved / changes requested / no review)
- Why: <the reason, with the evidence>
- What it means: <the rule to follow, in plain words>
- Links: <PRs, issues, docs>
```

Take the "Recorded by" facts from `gh pr view <n> -R ta-mal/tamal --json reviews,author,mergedBy`. Never write "approved by" for an author merging his own PR.

Entries are append-only (for `pos-sync` and `process`: each entry is its own file, so nothing is appended to a shared list). Never delete or rewrite one. When one is superseded, change only its Status line to `superseded by <link>`; when deprecated, `deprecated since YYYY-MM-DD (removal: <ticket or condition>)`. Never record a decision without a link to where it was made. If the log and `CLAUDE.md` or another doc disagree, do not pick one: add a bullet to `## Open questions`, ask your founder, and follow the older written rule until both founders agree. One exception: a founder's own PRs may follow a proposed rule he decided himself, as long as the log records it (today: ERMO's own contract PRs, step 5 of `merge`). Everything else follows the older written rule.

## merge <n>

Apply in order. Stop at the first step that fails and say which.

1. Author check: `gh pr view <n> -R ta-mal/tamal --json author --jq .author.login` must equal `gh api user -q .login`. If it does not, refuse: merging the other founder's PR is his job.
2. Review: the PR body's "Review" section (or its "Review summary" comment) gives the skeptic verdict SHIP of the latest round (when it lists several rounds, the sha to compare is the one of that round) and the summary, with no local path, and names the full commit sha the reviewer read. Your own PRs (author = you) need it. Note that sha: step 3 reads the head and requires it to be equal (a review of an older commit fails step 3, and you restart at step 2). Any later push, a merge of main included, needs a new review round of that sha (it may read only the diff since the reviewed sha), recorded in the summary. Every restart in this procedure begins at step 2.
3. CI: `gh pr view <n> -R ta-mal/tamal --json statusCheckRollup,mergeable,mergeStateStatus,headRefOid`. There is at least one check (an empty list, as right after a push, fails this step), every check is SUCCESS, `mergeable` is MERGEABLE, and `mergeStateStatus` is CLEAN or HAS_HOOKS. Any other value fails: DRAFT (the PR was never marked ready: go back to `open` step 6), DIRTY (conflicts with main), BLOCKED, BEHIND or UNSTABLE (a check is failing or still running). UNKNOWN means GitHub is still working it out: read again after about 10 seconds and apply all of this step to the new output; fail if it stays UNKNOWN after three reads. The `headRefOid` must equal the full sha that step 2's review summary names; if not, stop and restart at step 2. Keep the last read's `headRefOid` for step 6. Main may have moved since CI ran: `git fetch origin`, note `git rev-parse origin/main`, check that `git rev-parse HEAD` in the PR's worktree equals that `headRefOid` (a mismatch fails the step), then run main's copy there: `clash=$(mktemp) && git show origin/main:scripts/check_branch_clash.py > "$clash" && python3 -I "$clash" --base origin/main; rc=$?; rm -f "$clash"; [ "$rc" -eq 0 ]`, so the exit code is the script's own (0 = pass). It passes only when the exit code is 0 and it prints "Branch clash check: no migration or note clash"; anything else fails the step, a `git show` error included (main has had the script since #444, so there is no fallback to the worktree's copy). On a clash, merge `origin/main`, renumber the migration or add the missing note (never a version number), push, get the new head reviewed (step 2), and wait for CI again.
4. Decision log: `gh pr diff <n> -R ta-mal/tamal --name-only` includes a path under `docs/decisions/`, or the body's `## Decisions` section says `none`.
5. Contract PRs (they change `packages/api-contracts` or `docs/tamal/03-api-contract.md`): the rule is open, see `docs/decisions/process.md`. The 2026-12-05 entry is `proposed`: a founder's own PRs may follow a proposed rule he decided himself (ERMO decided this one, and the log records it), so ERMO's own PRs may follow it (merge after steps 2 to 4). Any other contract PR needs the other founder's approval (`CLAUDE.md`, contract section 7). If in doubt, ask your founder.
6. `git fetch origin` again: if `git rev-parse origin/main` is not the commit noted in step 3, main moved after the clash check, so start again from step 3. Then `gh pr merge <n> -R ta-mal/tamal --squash --match-head-commit <headRefOid>`, with the `headRefOid` from step 3. GitHub then refuses the merge if anything was pushed to the PR after step 3's checks; if it does, start again from step 2 (the new head needs its own review). Keep the branch.
7. Confirm the issues in "Closes" closed: `gh issue view <issue> -R ta-mal/tamal --json state`. Close by hand if not. If the PR is on the "When to post" list in `CRONJOBS.md`, the main session posts it to #agentes; a sub-agent puts it in its report instead. The same goes for claiming or releasing a ticket in the other founder's area.
8. The topic's `## Now` was already written in the PR as it reads after the merge. If something changed since, fix it in your next PR.
9. Remove your worktree: `git worktree remove <path>` (no `--force` unless only your own untracked scratch is left).

Merge rule (`docs/decisions/process.md`): each founder merges his own PRs without waiting for the other.

## See also

- `/start-ticket` begins a ticket (it runs `claim`, then `catch-up`).
- `/check` runs the local checks. `/review` runs the skeptic review.
- Ticket and branch format: `docs/process/ticket-guide.md`.
