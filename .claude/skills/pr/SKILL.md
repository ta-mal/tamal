---
name: pr
description: Open, document, review and merge a pull request in Tamal, and catch up on what the other founder's agents did and decided. Use when starting a ticket, before opening a PR, when opening or merging a PR, or when asked what changed or what was decided lately.
argument-hint: "[catch-up | open | merge <n>]"
---

# pr

Mode: `$ARGUMENTS` (`catch-up`, `open` or `merge <n>`). With no argument, ask which one.

Two founders (ERMO, GitHub `campolloram`; Arturo, GitHub `p0sin`) each run their own agents and each merge their own PRs. The decision log in `docs/decisions/` is how each side learns what the other decided. Its rules are in `docs/decisions/README.md`. Wrap `gh` and `git` network commands with a time limit: `perl -e 'alarm 90; exec @ARGV or die "exec failed: $!\n"' <cmd>`.

## catch-up

Run at the start of any ticket and again before opening a PR.

1. `git fetch origin`.
2. Find the last catch-up date: the newest "Updated" date you already know, else 7 days ago. List PRs merged since then, with author, title and the "Decisions" section of each body:
   `gh pr list --state merged --search "merged:>=<date>" --json number,title,author,body,mergedAt`
3. Read `docs/decisions/README.md` (from `origin/main`: `git show origin/main:docs/decisions/README.md`).
4. Read "Now" and "Open questions" in every topic file the work touches. List the files with `git show origin/main:docs/decisions/<topic>.md`.
5. Check overlap: `gh pr list --state open --json number,title,author,files`. Compare the files of the other founder's open PRs with the files you plan to change.
6. Check migrations: list `supabase/migrations/` on `origin/main` and in open PRs. Yours must sort after the newest.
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
   - a new entry in the topic file for every decision the PR makes or changes (format below);
   - `Status:` changes on entries it supersedes or deprecates, with a link to the new entry;
   - the topic's `## Now` (live on main, in progress, next, blocked on) and `## Open questions`;
   - the `Updated` date in the README index. A new topic gets a new row and file.
   No decisions? Write "Decisions: none" in the PR body.
3. Mark each follow-up: file an issue, and put a one-line `# TODO: #<issue> <what>` at the spot in the code.
4. Run `/check`, then `/review` (the skeptic review). Fix every must-fix and run `/check` again.
5. Fill `.github/pull_request_template.md` completely. Put the skeptic verdict and the path of its report in "Review".
6. Open the PR and request the other founder as reviewer. This is for information; it does not block merging.

A decision entry:

```markdown
### YYYY-MM-DD · <short title>

- Status: active
- Decided by: ERMO | Arturo | both | agent, approved by <name>
- Why: <the reason, with the evidence>
- What it means: <the rule to follow, in plain words>
- Links: <PRs, issues, docs>
```

Entries are append-only. Never delete or rewrite one. When one is superseded, change only its Status line to `superseded by <link>`; when deprecated, `deprecated since YYYY-MM-DD (removal: <ticket or condition>)`. Never record a decision without a link to where it was made.

## merge <n>

Apply in order. Stop at the first step that fails and say which.

1. The skeptic review is done and its verdict is SHIP. Our PRs need it.
2. CI is green and the PR is mergeable: `gh pr view <n> --json statusCheckRollup,mergeable,mergeStateStatus`.
3. The decision log was updated, or the PR body says "Decisions: none".
4. `gh pr merge <n> --squash`. Keep the branch.
5. Confirm the issues in "Closes" closed: `gh issue view <issue> --json state`. Close by hand if not.
6. If merging changed a topic's status, update its `## Now` in a follow-up commit or in your next PR.
7. Remove your worktree: `git worktree remove <path>` (no `--force` unless only your own untracked scratch is left).

Merge rule (`docs/decisions/process.md`): each founder merges his own PRs without waiting for the other. The rule for PRs that change contracts is open (Arturo to confirm): follow the log's current entry.

## See also

- `/start-ticket` begins a ticket (it runs `catch-up` first).
- `/check` runs the local checks. `/review` runs the skeptic review.
- Ticket and branch format: `docs/process/ticket-guide.md`.
