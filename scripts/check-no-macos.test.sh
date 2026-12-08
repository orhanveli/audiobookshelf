#!/usr/bin/env bash
# Self-check for check-no-macos.sh: the gate must fail when it should, and pass on a clean tree.
set -euo pipefail
gate="$(cd "$(dirname "$0")" && pwd)/check-no-macos.sh"
t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
mkdir -p "$t/server/src/db" "$t/server/scripts" "$t/contract/src" "$t/contract/cases" "$t/contract/fixtures" "$t/client/src" "$t/client/scripts"
echo ok > "$t/server/drizzle.config.ts"; echo ok > "$t/contract/fixtures/build.ts"; echo ok > "$t/client/vite.config.ts"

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
# Scope the gate must cover as well (they are not shipped, but they are code): scripts, config, cases, fixture builders.
for f in server/scripts/x.ts server/drizzle.config.ts contract/cases/x.ts contract/fixtures/build.ts client/src/x.ts client/scripts/x.ts client/vite.config.ts; do
  echo '/opt/Homebrew/lib' > "$t/$f";                                 expect 1 "Homebrew path in $f"
  echo ok > "$t/$f"
done
rm -r "$t/contract/src";                                           expect 2 "missing contract/src"
mkdir "$t/contract/src"
rm "$t/server/drizzle.config.ts";                                  expect 2 "missing server/drizzle.config.ts"
echo ok > "$t/server/drizzle.config.ts"
mv "$t/server/src" "$t/server/src.off";                            expect 2 "missing server/src"
mv "$t/server/src.off" "$t/server/src"
mv "$t/client/src" "$t/client/src.off";                            expect 2 "missing client/src"
mv "$t/client/src.off" "$t/client/src"
mv "$t/client/vite.config.ts" "$t/client/vite.config.off";         expect 2 "missing client/vite.config.ts"
mv "$t/client/vite.config.off" "$t/client/vite.config.ts"
# chmod 000 does not stop root from reading, so skip that case when running as root
if [ "$(id -u)" -ne 0 ]; then
  echo ok > "$t/server/src/x.ts"; chmod 000 "$t/server/src/x.ts";  expect 2 "unreadable file"
fi
