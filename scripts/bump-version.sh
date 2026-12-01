#!/usr/bin/env bash
#
# Run by the pre-commit hook: raises the minor number of the version the footer shows (v1.4 -> v1.5) and stages it.
# A version already changed in what is being committed (a major bump, v1.9 -> v2.0) is left as it is.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
FILE=packages/shared/src/version.ts

version_in() { git show "$1:$FILE" 2>/dev/null | sed -nE 's/^export const APP_VERSION = "(v[0-9]+\.[0-9]+)";$/\1/p'; }

head=$(version_in HEAD || true)
staged=$(version_in "" || true)
if [[ -z $staged ]]; then
  echo "bump-version: no 'export const APP_VERSION = \"vMAJOR.MINOR\";' line in $FILE" >&2
  exit 1
fi
[[ $staged == "$head" ]] || exit 0

# `git commit <paths>` commits from a temporary index: a file staged here would be left looking reverted afterwards.
if [[ $(basename "${GIT_INDEX_FILE:-index}") == next-index-* ]]; then
  echo "bump-version: stage the files with git add and run git commit without paths" >&2
  exit 1
fi
if ! git diff --quiet -- "$FILE"; then
  echo "bump-version: $FILE has unstaged changes; stage or discard them first" >&2
  exit 1
fi

next="${staged%.*}.$((${staged##*.} + 1))"
sed -i.bak -E "s/^(export const APP_VERSION = \")v[0-9]+\.[0-9]+(\";)$/\1$next\2/" "$FILE"
rm -f "$FILE.bak"
git add -- "$FILE"
echo "bump-version: $staged -> $next"
