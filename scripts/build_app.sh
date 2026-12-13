#!/usr/bin/env bash
# Builds the tablet's web app into apps/app/dist, which the API serves on its own origin
# (TM-618, mermia_api.web_app). Run by render.yaml's buildCommand after `uv sync`, from anywhere.
#
# - Build environment: the host's build environment holds the service's secrets (database URL,
#   server secret), and a build runs third-party code (Vite, its plugins). So the build gets a
#   bare environment: PATH, HOME and the two PUBLIC values the page needs (the Supabase project's
#   address and anon key, which end up in the bundle by design). Nothing else.
# - Node: Render's Python runtime may not carry Node 24 (package.json "engines"). Without it this
#   runs the build under the `nodejs-wheel-binaries` PyPI package (a pinned Node), through uv, with
#   pnpm at the version package.json names.
# - A failed build fails the deploy: Render keeps the version that is live, and the Deploy
#   workflow's check of the app turns red. Never a silent API without its app.
set -euo pipefail
cd "$(dirname "$0")/.."

PNPM=pnpm@11.29.0
NODE_WHEEL=nodejs-wheel-binaries==24.19.0

# What the build may see (public values only; empty when the host sets none).
PUBLIC=(
  "TAMAL_SUPABASE_URL=${TAMAL_SUPABASE_URL:-}"
  "TAMAL_AUTH_ANON_KEY=${TAMAL_AUTH_ANON_KEY:-}"
)

major=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || true)
if [ "${major:-0}" -ge 24 ] && command -v pnpm >/dev/null 2>&1; then
  env -i PATH="$PATH" HOME="$HOME" "${PUBLIC[@]}" pnpm install --frozen-lockfile
  env -i PATH="$PATH" HOME="$HOME" "${PUBLIC[@]}" pnpm --filter @tamal/app build
else
  # --no-project: the wheel's node, npm and npx only, not the repo's Python environment. The
  # whole workspace is installed: the app's type check needs the root's TypeScript.
  PNPM="$PNPM" uv run --no-project --with "$NODE_WHEEL" -- bash -c '
    set -euo pipefail
    clean=(env -i PATH="$PATH" HOME="$HOME" "$@")
    "${clean[@]}" npx --yes "$PNPM" install --frozen-lockfile
    "${clean[@]}" npx --yes "$PNPM" --filter @tamal/app build
  ' _ "${PUBLIC[@]}"
fi

test -f apps/app/dist/index.html || { echo "build_app: no apps/app/dist/index.html" >&2; exit 1; }
