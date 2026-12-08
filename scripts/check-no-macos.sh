#!/usr/bin/env bash
# Platform gate: the rewrite must run on Linux, so no macOS-only code in server/ or contract/.
# Usage: check-no-macos.sh [root]   (root defaults to the repo root; the self-check passes a scratch tree)
set -euo pipefail
cd "${1:-$(dirname "$0")/..}"

# A renamed or missing scope must fail the gate, not pass it silently.
for d in server/src contract/src; do
  [ -d "$d" ] || { echo "check-no-macos: missing $d" >&2; exit 2; }
done

fail=0

# grep exits 0 = match, 1 = no match, >1 = error (unreadable file etc.): only 1 is "clean".
# -i is deliberately stricter than the plan's pattern: a platform gate should catch Darwin/Homebrew too.
rc=0; grep -rnEi 'homebrew|\.dylib|darwin' server/src contract/src || rc=$?
case $rc in
  0) echo "check-no-macos: macOS-specific reference found (above)" >&2; fail=1 ;;
  1) ;;
  *) echo "check-no-macos: grep failed (exit $rc)" >&2; exit 2 ;;
esac

# setCustomSQLite is process-global and macOS-dev-only: one call site, server/src/db/sqlite.ts.
# No "(" in the pattern, so `setCustomSQLite (p)`, `?.(` and bracket access are caught too.
rc=0; hits=$(grep -rn 'setCustomSQLite' server/src contract/src) || rc=$?
[ "$rc" -le 1 ] || { echo "check-no-macos: grep failed (exit $rc)" >&2; exit 2; }
hits=$(printf '%s\n' "$hits" | grep -v '^server/src/db/sqlite\.ts:' || true)
if [ -n "$hits" ]; then
  printf '%s\n' "$hits"
  echo "check-no-macos: setCustomSQLite outside server/src/db/sqlite.ts (above)" >&2
  fail=1
fi

exit "$fail"
