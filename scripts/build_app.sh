#!/usr/bin/env bash
# Puts the tablet's web app into apps/app/dist, which the API serves on its own origin
# (TM-618, mermia_api.web_app). Run by render.yaml's buildCommand after `uv sync`, from anywhere.
#
# The host does not build the app (TM-640). Its build environment holds the service's secrets, and
# a build runs third-party code, which could read them. GitHub Actions builds the app in a job with
# no secrets (.github/workflows/deploy.yml, `build-app`) and publishes it as a release asset named
# after the commit (`publish-app`). This script downloads the asset of the commit being deployed
# (Render's RENDER_GIT_COMMIT, the sha the Deploy workflow asked for), checks its checksum and
# unpacks it. It runs no package manager and no code from the bundle.
#
# - The public values the page needs (the Supabase address and anon key) are baked in by that CI
#   job, not read here.
# - A missing release, a bad checksum or a bundle without index.html fails the deploy: Render keeps
#   the version that is live. Never a silent API without its app.
# - Overrides, for a local run or a test: TAMAL_APP_COMMIT, TAMAL_APP_BUNDLE_BASE (a folder URL),
#   TAMAL_APP_DEST.
set -euo pipefail
cd "$(dirname "$0")/.."

fail() { echo "build_app: $*" >&2; exit 1; }

sha="${TAMAL_APP_COMMIT:-${RENDER_GIT_COMMIT:-}}"
[[ "$sha" =~ ^[0-9a-f]{40}$ ]] || fail "need the full 40-character commit sha (RENDER_GIT_COMMIT), got '${sha}'"
base="${TAMAL_APP_BUNDLE_BASE:-https://github.com/ta-mal/tamal/releases/download}/app-${sha}"
dest="${TAMAL_APP_DEST:-apps/app/dist}"

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

curl -fsSL --retry 3 --max-time 120 -o "$work/bundle.tar.gz" "$base/tamal-app.tar.gz" \
  || fail "no app bundle for commit $sha at $base (did the Deploy workflow's publish-app job run?)"
curl -fsSL --retry 3 --max-time 60 -o "$work/bundle.sha256" "$base/tamal-app.tar.gz.sha256" \
  || fail "no checksum for the app bundle of commit $sha"

expected=$(awk '{print $1; exit}' "$work/bundle.sha256")
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$work/bundle.tar.gz" | awk '{print $1}')
else
  actual=$(shasum -a 256 "$work/bundle.tar.gz" | awk '{print $1}')
fi
[[ "$expected" =~ ^[0-9a-f]{64}$ && "$expected" == "$actual" ]] \
  || fail "checksum of the app bundle does not match (expected '$expected', got '$actual')"

# Refuse a bundle that names a path outside its folder (absolute, or with ..).
# The listings go to files, not into `grep -q` through a pipe: grep quits at its first match, and
# under pipefail the killed `tar` would then read as "no match".
tar -tzf "$work/bundle.tar.gz" > "$work/names.txt" || fail "cannot read the app bundle"
if grep -qE '(^|/)\.\.(/|$)|^/' "$work/names.txt"; then
  fail "the app bundle has a path outside its folder"
fi
# Only plain files and folders: a link (index.html -> /proc/self/environ) would make the API serve
# a host file. A hard link extracts as a plain file, so the listing is checked as well.
tar -tvzf "$work/bundle.tar.gz" > "$work/long.txt" || fail "cannot read the app bundle"
if grep -qE '^[^-d]| link to | -> ' "$work/long.txt"; then
  fail "the app bundle has an entry that is not a plain file or folder"
fi
mkdir "$work/out"
tar -xzf "$work/bundle.tar.gz" -C "$work/out" --no-same-owner --no-same-permissions
[ -z "$(find "$work/out" ! -type f ! -type d)" ] || fail "the app bundle has a link or special file"
test -f "$work/out/index.html" || fail "the app bundle has no index.html"

rm -rf "$dest"
mkdir -p "$(dirname "$dest")"
mv "$work/out" "$dest"
echo "build_app: unpacked the app of commit ${sha:0:7} into $dest"
