#!/usr/bin/env bash
# Prints one version's section of CHANGELOG.md:  release-notes.sh CHANGELOG.md X.Y.Z
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ $# -eq 2 ] || die 'usage: release-notes.sh CHANGELOG.md X.Y.Z'

notes="$(awk -v heading="## [$2]" '
  /^## \[/ { inside = (index($0, heading) == 1); next }
  inside { print }
' "$1")"
[[ "$notes" =~ [^[:space:]] ]] || die "CHANGELOG.md has no text under [$2]"
printf '%s\n' "$notes"
