#!/usr/bin/env bash
# Makes the ES256 key that local Supabase signs session tokens with, as hosted Supabase does
# (TM-451), so the API's JWKS check works the same locally as in production.
#
# Run once per clone or worktree, then restart Supabase: `supabase stop && supabase start`.
# Usage: scripts/setup_local_signing_key.sh [--force]
#   With a key already there it changes nothing. --force replaces it: tokens signed with the
#   old key stop working (log in again).
#
# The key file (supabase/signing_keys.json, a JSON array as `[auth] signing_keys_path` expects)
# is gitignored and is a local test key only: never import it into a hosted project.
set -euo pipefail

force=0
case "${1:-}" in
  "") ;;
  --force) force=1 ;;
  *) echo "usage: $0 [--force]" >&2; exit 2 ;;
esac

root=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
key="$root/supabase/signing_keys.json"

if [ -e "$key" ] && [ "$force" = 0 ]; then
  # Kept only if it is what signing_keys_path expects: an array whose first key is ES256.
  if ! python3 -I -c '
import json, sys
keys = json.load(open(sys.argv[1], encoding="utf-8"))
ok = isinstance(keys, list) and keys and isinstance(keys[0], dict)
sys.exit(0 if ok and keys[0].get("alg") == "ES256" and keys[0].get("d") else 1)
' "$key" 2>/dev/null; then
    echo "$key is not an array starting with an ES256 private key; rerun with --force." >&2
    exit 1
  fi
  echo "Signing key kept: $key already exists (--force replaces it)."
  exit 0
fi

# Never write a private key where git could pick it up.
if ! git -C "$root" check-ignore -q "$key"; then
  echo "Refusing: $key is not ignored by git (check .gitignore)." >&2
  exit 1
fi
if ! command -v supabase >/dev/null 2>&1; then
  echo "The supabase CLI is not installed." >&2
  exit 1
fi

umask 077
tmp=$(mktemp "$key.tmp.XXXXXX")
# An empty work dir: in the repo the CLI loads config.toml and fails on the missing key file.
workdir=$(mktemp -d)
trap 'rm -f "$tmp"; rm -rf "$workdir"' EXIT

# The CLI prints one JWK object; the config wants an array. Checked here, never printed.
supabase gen signing-key --algorithm ES256 --workdir "$workdir" | python3 -I -c '
import json, sys
jwk = json.load(sys.stdin)
ok = isinstance(jwk, dict) and jwk.get("alg") == "ES256" and jwk.get("kty") == "EC"
if not (ok and jwk.get("d") and jwk.get("kid")):
    sys.exit("supabase gen signing-key did not print an ES256 private key")
json.dump([jwk], sys.stdout, indent=2)
' >"$tmp"

mv "$tmp" "$key"
trap - EXIT
rm -rf "$workdir"
echo "Signing key written: $key"
echo "Now restart Supabase: supabase stop && supabase start"
