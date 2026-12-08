#!/usr/bin/env bash
# Self-check for check-no-macos.sh: the gate must fail when it should, and pass on a clean tree.
set -euo pipefail
gate="$(cd "$(dirname "$0")" && pwd)/check-no-macos.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/server/src/db" "$t/contract/src"

expect() { # expect <exit code> <label>
  local want=$1 label=$2 got=0
  "$gate" "$t" >/dev/null 2>&1 || got=$?
  [ "$got" -eq "$want" ] || { echo "FAIL $label: exit $got, want $want" >&2; exit 1; }
  echo "ok   $label"
}

expect 0 "clean tree"
echo 'Database.setCustomSQLite(p)' > "$t/server/src/db/sqlite.ts"; expect 0 "setCustomSQLite in the allowed file"
echo 'Database.setCustomSQLite (p)' > "$t/server/src/x.ts";        expect 1 "setCustomSQLite with a space elsewhere"
echo 'x?.setCustomSQLite?.(p)' > "$t/server/src/x.ts";             expect 1 "optional-call setCustomSQLite elsewhere"
echo '/opt/Homebrew/lib' > "$t/server/src/x.ts";                   expect 1 "Homebrew path"
rm "$t/server/src/x.ts"
rm -r "$t/contract/src";                                           expect 2 "missing contract/src"
mkdir "$t/contract/src"
mv "$t/server/src" "$t/server/src.off";                            expect 2 "missing server/src"
mv "$t/server/src.off" "$t/server/src"
# chmod 000 does not stop root from reading, so skip that case when running as root
if [ "$(id -u)" -ne 0 ]; then
  echo ok > "$t/server/src/x.ts"; chmod 000 "$t/server/src/x.ts";  expect 2 "unreadable file"
  chmod 644 "$t/server/src/x.ts"
fi
