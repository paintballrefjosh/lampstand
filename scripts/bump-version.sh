#!/usr/bin/env bash
#
# Run by the pre-commit hook: raises the minor number of the version the footer shows (v1.4 -> v1.5) and stages it.
# A version already changed in what is being committed (a major bump, v1.9 -> v2.0) is left as it is.
# Either way the version pill in README.md is set to the same number and staged with it.
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
FILE=packages/shared/src/version.ts
README=README.md
BADGE='img\.shields\.io/badge/version-'

version_in() { git show "$1:$FILE" 2>/dev/null | sed -nE 's/^export const APP_VERSION = "(v[0-9]+\.[0-9]+)";$/\1/p'; }

head=$(version_in HEAD || true)
staged=$(version_in "" || true)
if [[ -z $staged ]]; then
  echo "bump-version: no 'export const APP_VERSION = \"vMAJOR.MINOR\";' line in $FILE" >&2
  exit 1
fi
next=$staged
[[ $staged != "$head" ]] || next="${staged%.*}.$((${staged##*.} + 1))"

badge=$(git show ":$README" | sed -nE "s#.*${BADGE}(v[0-9]+\.[0-9]+)-.*#\1#p")
if [[ -z $badge ]]; then
  echo "bump-version: no img.shields.io/badge/version-vMAJOR.MINOR pill in $README" >&2
  exit 1
fi
changing=()
[[ $next == "$staged" ]] || changing+=("$FILE")
[[ $next == "$badge" ]] || changing+=("$README")
[[ ${#changing[@]} -gt 0 ]] || exit 0

# `git commit <paths>` commits from a temporary index: a file staged here would be left looking reverted afterwards.
if [[ $(basename "${GIT_INDEX_FILE:-index}") == next-index-* ]]; then
  echo "bump-version: stage the files with git add and run git commit without paths" >&2
  exit 1
fi
# Check every file before touching any, so a refusal leaves nothing half done.
for f in "${changing[@]}"; do
  if ! git diff --quiet -- "$f"; then
    echo "bump-version: $f has unstaged changes; stage or discard them first" >&2
    exit 1
  fi
done

sed -i.bak -E "s/^(export const APP_VERSION = \")v[0-9]+\.[0-9]+(\";)$/\1$next\2/" "$FILE"
sed -i.bak -E "s#(${BADGE})v[0-9]+\.[0-9]+-#\1$next-#" "$README"
rm -f "$FILE.bak" "$README.bak"
git add -- "${changing[@]}"
echo "bump-version: $next (${changing[*]})"
