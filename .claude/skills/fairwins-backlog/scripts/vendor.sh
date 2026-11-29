#!/usr/bin/env bash
# Vendor the shared backlog CLI from chippr-tf-modules (ways-of-working/tools/backlog/) into this skill.
#
#   .claude/skills/fairwins-backlog/scripts/vendor.sh <chippr-tf-modules clone> [ref]          # ref defaults to origin/main
#   .claude/skills/fairwins-backlog/scripts/vendor.sh --check <chippr-tf-modules clone> [ref]  # exit 1 if the copy differs
#
# chippr-tf-modules is the source of truth (shared with fukuii). Never edit the vendored files here:
# change them there, merge, then re-run this. SOURCE_SHA records the commit the copy came from.
set -euo pipefail

check=0
if [[ "${1:-}" == "--check" ]]; then check=1; shift; fi
src="${1:?usage: vendor.sh [--check] <chippr-tf-modules clone> [ref]}"
ref="${2:-origin/main}"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
files=(backlog.py test_backlog.py README.md)

git -C "$src" fetch --quiet origin 2>/dev/null || true
sha="$(git -C "$src" rev-parse --verify "$ref^{commit}")"

tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
git -C "$src" archive "$sha" ways-of-working/tools/backlog | tar -x -C "$tmp"
up="$tmp/ways-of-working/tools/backlog"

if (( check )); then
  bad=0
  for f in "${files[@]}"; do cmp -s "$up/$f" "$here/$f" || { echo "differs: $f" >&2; bad=1; }; done
  (( bad )) && { echo "vendored backlog CLI differs from $ref ($sha); run vendor.sh to refresh" >&2; exit 1; }
  echo "vendored backlog CLI matches $ref ($sha)"; exit 0
fi

for f in "${files[@]}"; do cp "$up/$f" "$here/$f"; done
printf '%s\n' "$sha" > "$here/SOURCE_SHA"
echo "vendored ${files[*]} <- $ref ($sha)"
