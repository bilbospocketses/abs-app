#!/usr/bin/env bash
# Checks that an APK carries the app's LICENSE and THIRD-PARTY-NOTICES.md, as they are in this repo.
#   check-apk-licenses.sh APK
set -euo pipefail
[ $# -eq 1 ] || { echo 'usage: check-apk-licenses.sh APK' >&2; exit 2; }
apk="$1" repo="$(dirname "${BASH_SOURCE[0]}")/../.."
[ -f "$apk" ] || { echo "ERROR: $apk is not there" >&2; exit 1; }

bad=0
for name in LICENSE THIRD-PARTY-NOTICES.md; do
  inside="assets/public/$name"
  if ! unzip -l "$apk" "$inside" >/dev/null; then
    problem='is missing'
  elif [ "$(unzip -p "$apk" "$inside" | wc -c)" -eq 0 ]; then
    problem='is empty'
  elif ! unzip -p "$apk" "$inside" | cmp -s - "$repo/$name"; then
    problem="is not the repo's $name"
  else
    echo "OK: $inside"
    continue
  fi
  echo "ERROR: $inside in $(basename "$apk") $problem" >&2
  bad=1
done
exit "$bad"
