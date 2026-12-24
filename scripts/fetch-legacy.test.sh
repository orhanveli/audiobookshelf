#!/usr/bin/env bash
# Self-check for fetch-legacy.sh, in scratch repositories. A copy of the script gets the scratch commit as the expected one.
set -euo pipefail
script="$(cd "$(dirname "$0")" && pwd)/fetch-legacy.sh"
t=$(mktemp -d)
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
export GIT_AUTHOR_NAME=test GIT_AUTHOR_EMAIL=test@example.com GIT_COMMITTER_NAME=test GIT_COMMITTER_EMAIL=test@example.com

fail() { echo "FAIL $1" >&2; cat "$t/out" >&2; exit 1; }

# new_repo <name>: a repository with the old app at its root, tagged v2.38.0, and a later commit without it.
new_repo() {
  repo="$t/$1"
  git init -q "$repo"
  (
    cd "$repo"
    mkdir -p build client docs server test scripts
    for f in .dockerignore Dockerfile build/x client/x docs/x server/x test/x docker-compose.yml docker-template.xml eslint.config.mjs \
      index.js package-lock.json package.json prod.js tailwind.config.js tsconfig.server.json custom-metadata-provider-specification.yaml readme.md; do
      echo "old $f" > "$f"
    done
    git add . && git commit -qm old
    git -c tag.gpgSign=false tag -a -m v2.38.0 v2.38.0
    git rm -rq . && mkdir -p scripts && echo new > server.txt
    git add . && git commit -qm new
  )
  mkdir -p "$repo/scripts"
  sed "s/^commit=.*/commit=$(git -C "$repo" rev-parse 'v2.38.0^{commit}')/" "$script" > "$repo/scripts/fetch-legacy.sh"
  chmod +x "$repo/scripts/fetch-legacy.sh"
}

run() { # run <expected exit code> <label>, from another folder than the repository
  local got=0
  # The outer redirect hides the shell's own "Terminated" line.
  { (cd "$t" && "$repo/scripts/fetch-legacy.sh") > "$t/out" 2>&1; } 2> /dev/null || got=$?
  [ "$got" -eq "$1" ] || fail "$2: exit $got, want $1"
}

says() { grep -qF -- "$1" "$t/out" || fail "$2: no '$1' in the output"; }
no_leftover() { [ -z "$(find "$repo" -maxdepth 1 -name 'legacy*')" ] || fail "$1: left a folder behind"; }

new_repo fresh
run 0 "fresh"
[ "$(cat "$repo/legacy/server/x")" = 'old server/x' ] || fail "fresh: legacy/server/x"
[ -f "$repo/legacy/.dockerignore" ] || fail "fresh: legacy/.dockerignore"
[ ! -e "$repo/legacy/docs" ] && [ ! -e "$repo/legacy/readme.md" ] || fail "fresh: more than the app"
[ "$(find "$repo" -maxdepth 1 -name 'legacy*' | wc -l)" -eq 1 ] || fail "fresh: left a temporary folder behind"
echo "ok   fresh"

echo changed > "$repo/legacy/server/x"
run 0 "already there"; says 'already there' "already there"
[ "$(cat "$repo/legacy/server/x")" = changed ] || fail "already there: overwritten"
echo "ok   already there"

new_repo leftovers
mkdir -p "$repo/legacy/node_modules"
run 1 "leftovers of an old checkout"; says 'Move it away' "leftovers"
[ "$(ls -A "$repo/legacy")" = node_modules ] || fail "leftovers: changed"
echo "ok   leftovers of an old checkout"

new_repo missing
git -C "$repo" tag -d v2.38.0 > /dev/null
run 1 "tag missing"; says 'git fetch origin tag v2.38.0' "tag missing"; no_leftover "tag missing"
echo "ok   tag missing"

new_repo wrong
cp "$script" "$repo/scripts/fetch-legacy.sh"
run 1 "wrong commit"; says 'b7fc1d60de7e8b87bb6a47293bd4692374f891ac' "wrong commit"; no_leftover "wrong commit"
says 'git fetch --force origin tag v2.38.0' "wrong commit"
echo "ok   wrong commit"

# stub_tar <last command>: a tar that unpacks a part of the app and then ends that way.
stub_tar() {
  mkdir -p "$t/bin"
  printf '#!/bin/sh\necho half > "$4/index.js"\n%s\n' "$1" > "$t/bin/tar"
  chmod +x "$t/bin/tar"
}

for how in 'exit 1' 'kill -TERM "$PPID"'; do
  new_repo "unfinished-${how%% *}"
  mkdir "$repo/legacy.tmp.other"
  stub_tar "$how"
  want=1; [ "$how" = 'exit 1' ] || want=143
  PATH="$t/bin:$PATH" run "$want" "unpacking ends with $how"; says 'did not finish' "unpacking ends with $how"
  [ "$(cd "$repo" && echo legacy*)" = legacy.tmp.other ] || fail "unpacking ends with $how: wrong folders left: $(cd "$repo" && echo legacy*)"
  echo "ok   unpacking ends with $how"
done
