#!/usr/bin/env bash
# Platform gate: the rewrite must run on Linux, so no macOS-only code in server/ or contract/.
set -euo pipefail
cd "$(dirname "$0")/.."

fail=0

if grep -rnEi 'homebrew|\.dylib|darwin' server/src contract/src; then
  echo "check-no-macos: macOS-specific reference found (above)" >&2
  fail=1
fi

# setCustomSQLite is process-global and macOS-dev-only: one call site, server/src/db/sqlite.ts.
if grep -rn 'setCustomSQLite(' server/src contract/src | grep -v '^server/src/db/sqlite\.ts:'; then
  echo "check-no-macos: setCustomSQLite( outside server/src/db/sqlite.ts (above)" >&2
  fail=1
fi

exit "$fail"
