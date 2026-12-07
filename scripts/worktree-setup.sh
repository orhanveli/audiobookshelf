#!/usr/bin/env bash
# Copy the gitignored local files listed in .worktreeinclude (dev config, SQLite DB,
# metadata, binaries) from the main checkout into a linked worktree.
# Runs automatically from .githooks/post-checkout on `git worktree add`; safe to re-run.
# Usage: scripts/worktree-setup.sh [worktree-dir]   (default: current directory)
set -euo pipefail

target="$(cd "${1:-.}" && git rev-parse --show-toplevel)"
main="$(cd "$target" && cd "$(git rev-parse --git-common-dir)/.." && pwd)"

if [ "$target" = "$main" ]; then
  echo "worktree-setup: $target is the main checkout, nothing to do"
  exit 0
fi

list="$main/.worktreeinclude"
[ -f "$list" ] || { echo "worktree-setup: no $list, nothing to do"; exit 0; }

while read -r entry || [ -n "$entry" ]; do
  case "$entry" in '' | '#'*) continue ;; esac
  entry="${entry%/}"
  for src in "$main"/$entry; do
    [ -e "$src" ] || continue
    rel="${src#"$main"/}"
    dst="$target/$rel"
    if [ -e "$dst" ]; then
      echo "worktree-setup: skip $rel (already exists)"
      continue
    fi
    mkdir -p "$(dirname "$dst")"
    cp -Rp "$src" "$dst"
    echo "worktree-setup: copied $rel"

    # A plain copy of a live SQLite DB can be torn if the main server is running:
    # replace each copied DB with an online backup and drop the source's WAL/SHM files.
    while IFS= read -r db; do
      rm -f "$db-wal" "$db-shm"
      sqlite3 "$main/${db#"$target"/}" ".backup '$db'"
      echo "worktree-setup: snapshotted ${db#"$target"/}"
    done < <(find "$dst" -name '*.sqlite' -type f)
  done
done < "$list"
