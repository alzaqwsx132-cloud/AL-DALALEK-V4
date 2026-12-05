#!/usr/bin/env bash
# Run on a trusted machine, with authorized PostgreSQL access to the verified source.
# Configure PGSERVICE and credentials locally (never commit them).
set -euo pipefail
umask 077
: "${PGSERVICE:?Configure the verified source database as a local PostgreSQL service first}"
: "${1:?Pass an existing private backup directory outside the project repository}"
root="$(cd "$1" && pwd -P)"
if git -C "$root" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  echo "Refusing to save confidential database data in a Git working tree." >&2
  exit 1
fi
out="$(mktemp -d "$root/aldalalek-$(date -u +%Y%m%dT%H%M%SZ)-XXXXXXXX")"
pg_dump --no-password --format=custom --file="$out/database.dump"
test -s "$out/database.dump"
pg_restore --list "$out/database.dump" > "$out/archive-index.txt"
test -s "$out/archive-index.txt"
(cd "$out" && sha256sum database.dump archive-index.txt > SHA256SUMS && sha256sum -c SHA256SUMS)
printf 'Archive created and archive index/checksums verified: %s\n' "$out"
printf 'NOT restore-tested. Export object storage files and required platform configuration separately.\n'
