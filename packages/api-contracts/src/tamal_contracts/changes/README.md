# Version notes (TM-1931)

Nobody types a version number. Each PR adds its own note, so two PRs never clash on a version line.

- **Contract change** (anything under `packages/api-contracts/` `src/`, `openapi/` or `vectors/`):
  add `contract/TM-<n>.md`, one line: what changed and whether it breaks clients.
- **Needs a newer tablet app** (an older app would misread what the server now sends or keeps): add
  `min_app/TM-<n>.md`, one line: what an older app gets wrong.
- A second PR of the same ticket names its note `TM-<n>-<slug>.md` (lowercase letters, digits,
  hyphens).

Once merged: `API_VERSION` = 0.(contract base + contract notes).0, and the app's version and the
server's least app = 0.(min_app base + min_app notes).0, the bases being `bases.json`. The numbers
show in `GET /v1/health` after the deploy; never write one in a PR title, note or decision entry.

Never delete or rename a note, and never lower a base: a version would go back, and a lower least
app would let old tablets sync. A revert keeps its note. The "Branch clash" CI job enforces all of
this (`scripts/check_branch_clash.py`).

The notes are also the contract's change log: nobody adds a line to the header of
`docs/tamal/03-api-contract.md` any more (TM-2039; the "Branch clash" job fails a PR that does).
So write the note for a reader: what changed, and the section of the contract it is in.

<!-- TODO: #1944 move the older change log at the top of docs/tamal/03-api-contract.md into these notes. -->
