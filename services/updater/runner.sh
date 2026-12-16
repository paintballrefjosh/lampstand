#!/usr/bin/env bash
#
# The upgrade runner (docs/upgrade-gui.md, 3.2). Runs inside the updater image, in the checkout (mounted at the same path
# as on the host), and runs scripts/upgrade.sh. It leaves data/upgrade/rollouts/<id>/ with `log`, `phase` and, when it
# has finished, `result` (the exit status of upgrade.sh).
#
#   runner.sh <id> <commit, 40 hex> [upgrade.sh options]
#   runner.sh <id> rollback [upgrade.sh options]
set -uo pipefail

# An image's environment must never name the build (scripts/build-id.sh takes BUILD_ID as an override).
unset BUILD_ID

ID="${1:-}" TARGET="${2:-}"
[[ "$ID" =~ ^[A-Za-z0-9-]{1,64}$ ]] || { echo "runner: not a usable id: '$ID'" >&2; exit 2; }
[[ "$TARGET" == rollback || "$TARGET" =~ ^[0-9a-f]{40}$ ]] || { echo "runner: the target is a full commit id or 'rollback'" >&2; exit 2; }
shift 2
for a in "$@"; do
  case "$a" in --prod|--dev|--backup|--no-backup|--no-prune) ;; *) echo "runner: option not allowed: $a" >&2; exit 2 ;; esac
done

OUT="data/upgrade/rollouts/$ID"
mkdir -p "$OUT" || exit 1
[[ ! -e "$OUT/result" ]] || { echo "runner: $ID has already run" >&2; exit 2; }
exec > >(tee -a "$OUT/log") 2>&1
finish() { sleep 1; printf '%s\n' "$1" >"$OUT/result.tmp" && mv "$OUT/result.tmp" "$OUT/result"; exit "$1"; }
refuse() { echo "runner: $*" >&2; echo "outcome=unchanged" >>"$OUT/phase"; finish 1; }

args=("$@" --yes)
SCRIPT=scripts/upgrade.sh
if [[ "$TARGET" == rollback ]]; then
  args+=(--rollback)
else
  # Only forward, and only to what the checkout's own origin has on master: whoever wrote the request, this is checked here.
  git fetch --quiet --tags origin || refuse "cannot reach the repository (origin)."
  git cat-file -e "$TARGET^{commit}" 2>/dev/null || refuse "the repository has no commit $TARGET."
  git merge-base --is-ancestor "$TARGET" origin/master || refuse "$TARGET is not on origin/master."
  git merge-base --is-ancestor HEAD "$TARGET" || refuse "$TARGET does not come after the version that is checked out."
  # The target's own upgrade.sh, so that a fix in it applies to the upgrade that delivers it.
  git show "$TARGET:scripts/upgrade.sh" >data/upgrade/upgrade.next.sh.tmp 2>/dev/null \
    && mv -f data/upgrade/upgrade.next.sh.tmp data/upgrade/upgrade.next.sh && SCRIPT=data/upgrade/upgrade.next.sh
  args+=(--to "$TARGET")
fi

UPGRADE_ROOT="$PWD" UPGRADE_STATUS_FILE="$PWD/$OUT/phase" NO_COLOR=1 bash "$SCRIPT" "${args[@]}"
finish $?
