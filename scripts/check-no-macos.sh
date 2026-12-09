#!/usr/bin/env bash
# Platform gate: the rewrite must run on Linux, so no macOS-only code in server/, contract/ or client/ (shipped code and the
# scripts, config, cases and fixture builders around it; tests may use SQLITE_CUSTOM_LIB_PATH and are not scanned).
# Usage: check-no-macos.sh [root]   (root defaults to the repo root; the self-check passes a scratch tree)
set -euo pipefail
cd "${1:-$(dirname "$0")/..}"

# A renamed or missing scope must fail the gate, not pass it silently.
dirs=(server/src server/scripts contract/src contract/cases client/src client/scripts)
files=(server/drizzle.config.ts contract/fixtures/*.ts client/vite.config.ts)
for d in "${dirs[@]}"; do
  [ -d "$d" ] || { echo "check-no-macos: missing $d" >&2; exit 2; }
done
for f in "${files[@]}"; do
  [ -f "$f" ] || { echo "check-no-macos: missing $f" >&2; exit 2; }
done
scope=("${dirs[@]}" "${files[@]}")

fail=0

# grep exits 0 = match, 1 = no match, >1 = error (unreadable file etc.): only 1 is "clean".
# -i is deliberately stricter than the plan's pattern: a platform gate should catch Darwin/Homebrew too.
rc=0; grep -rnEi 'homebrew|\.dylib|darwin' "${scope[@]}" || rc=$?
case $rc in
  0) echo "check-no-macos: macOS-specific reference found (above)" >&2; fail=1 ;;
  1) ;;
  *) echo "check-no-macos: grep failed (exit $rc)" >&2; exit 2 ;;
esac

# setCustomSQLite is process-global and macOS-dev-only: one call site, server/src/db/sqlite.ts.
# No "(" in the pattern, so `setCustomSQLite (p)`, `?.(` and bracket access are caught too.
rc=0; hits=$(grep -rn 'setCustomSQLite' "${scope[@]}") || rc=$?
[ "$rc" -le 1 ] || { echo "check-no-macos: grep failed (exit $rc)" >&2; exit 2; }
hits=$(printf '%s\n' "$hits" | grep -v '^server/src/db/sqlite\.ts:' || true)
if [ -n "$hits" ]; then
  printf '%s\n' "$hits"
  echo "check-no-macos: setCustomSQLite outside server/src/db/sqlite.ts (above)" >&2
  fail=1
fi

exit "$fail"
