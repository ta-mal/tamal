# Runbook: staging

What to do when staging breaks, for whoever is on hand. Production gets its own section with #448.

Staging is the API `tamal-api-staging` on Render (Blueprint "tamal", `render.yaml`) and the database `tamal-staging` on Supabase. Every merge to `main` that passes CI runs the Deploy workflow (`.github/workflows/deploy.yml`): migrate the database, deploy that commit, wait until `/health` answers with it.

## Is it up, and what is it running?

```sh
curl -s https://tamal-api-staging.onrender.com/health      # {"status":"ok","commit":"<sha>"}
curl -s https://tamal-api-staging.onrender.com/v1/health   # api_version, min_app_version
```

Alerts: Better Stack emails when `/health` stops answering (checked every 3 min); Sentry (project `tamal-fastapi`) gets every unhandled error and every ERROR log line, tagged `staging` and with the commit as release.

## Roll back code

A bad commit reached staging. Go back to the deploy before it:

1. Render → `tamal-api-staging` → **Events**, find the last good deploy, **Rollback**. Render keeps its build, so it takes about a minute.
2. Check: `/health` shows that deploy's commit.
3. Fix forward: revert or fix the commit on `main` with a PR. The next merge deploys `main` again, which ends the rollback.

Rollback runs old code on the new schema. That works because migrations only add (append-only): new columns have defaults, nothing old is dropped in the same release. A migration that drops or renames something needs expand-contract across two releases, or rollback breaks.

Do not re-run an old Deploy workflow run to roll back: its `supabase db push` would find migrations on the database that its checkout lacks, and fail.

## Roll back schema

Migrations are never edited or deleted once merged. To undo one, add a new migration that reverses it, in a PR, and merge: the Deploy workflow applies it. If code depends on the change, roll the code back first.

## The Supabase project is paused

Supabase Free pauses a project after 7 days of low activity. Signs: the Deploy workflow fails at "Migrate the staging database" with a connection error; API routes that read the database answer `500`, Sentry shows connection errors, while `/health` still answers (it reads no database).

1. Supabase dashboard → `tamal-staging` → **Resume project**; wait until it says healthy (a few minutes). Data and settings come back as they were.
2. Re-run the failed deploy: GitHub → Actions → Deploy → the failed run → **Re-run failed jobs** (or `gh run rerun <run id> --failed`).
3. Check: `/health` shows the commit of that run.

A project can be resumed for one year after it was paused. Production is on Supabase Pro, which never pauses.

## Where each secret lives

Never paste a secret into a chat, a ticket or a log. To set a GitHub secret from the clipboard: `pbpaste | gh secret set NAME`.

| Secret | Lives in | What it is | If it leaks |
|---|---|---|---|
| `STAGING_DB_URL` | GitHub → Settings → Secrets (Actions) | Session pooler URL of `tamal-staging`, with the database password; the Deploy workflow migrates with it | Reset the database password in Supabase (Settings → Database), then update this and the API's database URL below |
| `RENDER_STAGING_DEPLOY_HOOK` | GitHub → Settings → Secrets (Actions) | Render deploy hook URL; anyone with it can deploy any commit of the repo | Render → service → Settings → Deploy Hook → regenerate, then update this |
| `MERMIA_DB_URL` (new name `TAMAL_DB_URL`) | Render → `tamal-api-staging` → Environment | The API's database URL (session mode, not the transaction pooler). The code reads `TAMAL_DB_URL` first, then `MERMIA_DB_URL`; the host still has only the old one (TM-128 S2) | As `STAGING_DB_URL` |
| `TAMAL_SERVER_SECRET_V1` | Render → `tamal-api-staging` → Environment | 32 random bytes, base64; derives device verifier keys and seals PIN keys | Add `TAMAL_SERVER_SECRET_V2` and re-pair devices; keep V1 until no device or PIN key uses it (`decisions/pos-auth-pairing.md`, 2026-12-07) |
| `SENTRY_DSN` | Render → `tamal-api-staging` → Environment | Where the API sends errors; it can only send, not read | Sentry → project settings → Client Keys → new key, revoke the old one |

Not secret: `STAGING_API_URL` (GitHub → Settings → Variables) and the rest of `render.yaml`.

Accounts: Render, Supabase, GitHub `ta-mal`, Sentry, Better Stack. Before production (#448), both owners must have access to each.
