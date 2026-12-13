#!/usr/bin/env bash
# Builds the tablet's web app into apps/app/dist, which the API serves on its own origin
# (TM-618, mermia_api.web_app). Run by render.yaml's buildCommand after `uv sync`, from anywhere.
#
# Render's Python runtime may not carry Node 24 (package.json "engines"), so without it this runs
# the build under the `nodejs-wheel-binaries` PyPI package (a pinned Node), through uv, and pnpm
# at the version package.json names. A failed build fails the deploy: Render keeps the version
# that is live, and the Deploy workflow's check of the app turns red. Never a silent API without
# its app.
set -euo pipefail
cd "$(dirname "$0")/.."

PNPM=pnpm@11.29.0
NODE_WHEEL=nodejs-wheel-binaries==24.19.0

build() {
  "$@" pnpm --filter "@tamal/app..." install --frozen-lockfile
  "$@" pnpm --filter @tamal/app build
}

major=$(node -v 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/' || true)
if [ "${major:-0}" -ge 24 ] && command -v pnpm >/dev/null 2>&1; then
  build env
else
  # --no-project: the wheel's node, npm and npx only, not the repo's Python environment.
  uv run --no-project --with "$NODE_WHEEL" -- bash -c '
    set -euo pipefail
    npx --yes '"$PNPM"' --filter "@tamal/app..." install --frozen-lockfile
    npx --yes '"$PNPM"' --filter @tamal/app build
  '
fi

test -f apps/app/dist/index.html || { echo "build_app: no apps/app/dist/index.html" >&2; exit 1; }
