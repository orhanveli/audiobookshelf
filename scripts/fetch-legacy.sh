#!/usr/bin/env bash
# Unpack the old Node/Vue app (2.38.0) into the git-ignored legacy/. The server tests and the parity suite compare with it.
# Its API description is not unpacked: that lives on in docs/api/. An existing legacy/ is never changed.
set -euo pipefail
cd "$(dirname "$0")/.."

tag=v2.38.0
commit=b7fc1d60de7e8b87bb6a47293bd4692374f891ac
paths=(.dockerignore Dockerfile build client docker-compose.yml docker-template.xml eslint.config.mjs index.js package-lock.json
  package.json prod.js server tailwind.config.js test tsconfig.server.json)

if [ -f legacy/package.json ]; then
  echo "fetch-legacy: legacy/ is already there, nothing to do"
  exit 0
fi
if [ -e legacy ]; then
  echo "fetch-legacy: legacy/ exists without the app in it, probably node_modules or builds of an old checkout. Move it away and run this again." >&2
  exit 1
fi

found=$(git rev-parse -q --verify "refs/tags/$tag^{commit}") || {
  echo "fetch-legacy: the tag $tag is missing. Get it with: git fetch origin tag $tag" >&2
  exit 1
}
if [ "$found" != "$commit" ]; then
  echo "fetch-legacy: the tag $tag is commit $found here, expected $commit. The original project has a tag of the same name. Replace it with the one of this fork: git fetch --force origin tag $tag" >&2
  exit 1
fi

# Unpacked beside it first: an interrupted run never leaves half an app in legacy/.
tmp=
cleanup() {
  [ -n "$tmp" ] || return 0
  rm -rf "$tmp" # only the folder this run made
  echo "fetch-legacy: unpacking did not finish, there is no legacy/. Run this again." >&2
}
trap cleanup EXIT
tmp=$(mktemp -d legacy.tmp.XXXXXX)
git archive "$commit" -- "${paths[@]}" | tar -xf - -C "$tmp"
chmod 755 "$tmp"
mv "$tmp" legacy
tmp=
echo "fetch-legacy: unpacked $tag into legacy/. Build it with: (cd legacy && npm ci && npm run build:server)"
