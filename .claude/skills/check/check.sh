#!/bin/bash
# Runs the repo's fast checks: ruff lint, ruff format, mypy, pytest, pgTAP.
# Usage: check.sh [--fix]   (--fix applies ruff fixes and formatting instead of only reporting)
set -uo pipefail

cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 1

fix=0
[ "${1:-}" = "--fix" ] && fix=1

passed=()
failed=()
skipped=()

run() {
  local label=$1
  shift
  echo "::: $label: $*"
  if "$@"; then
    passed+=("$label")
  else
    failed+=("$label")
  fi
}

if [ "$fix" = 1 ]; then
  run "ruff lint" uv run ruff check --fix .
  run "ruff format" uv run ruff format .
else
  run "ruff lint" uv run ruff check .
  run "ruff format" uv run ruff format --check .
fi
run "mypy" uv run mypy
run "pytest" uv run pytest -q

# Needs a local db: `supabase db start`.
if command -v supabase >/dev/null 2>&1; then
  run "pgTAP" supabase test db
else
  skipped+=("pgTAP (supabase CLI not installed)")
fi

echo
echo "=== check summary ==="
for p in "${passed[@]+"${passed[@]}"}"; do echo "PASS  $p"; done
for f in "${failed[@]+"${failed[@]}"}"; do echo "FAIL  $f"; done
for s in "${skipped[@]+"${skipped[@]}"}"; do echo "SKIP  $s"; done

[ "${#failed[@]}" = 0 ]
