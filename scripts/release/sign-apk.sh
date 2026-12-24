#!/usr/bin/env bash
# Signs a release APK with both keys:  sign-apk.sh UNSIGNED.apk SIGNED.apk
# The keys arrive only as the five environment variables below, never as arguments.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ $# -eq 2 ] || die 'usage: sign-apk.sh UNSIGNED.apk SIGNED.apk'
require_file "$1"

missing=()
for name in RELEASE_OLD_KEYSTORE_B64 RELEASE_OLD_KEYSTORE_PASSWORD \
  RELEASE_NEW_KEYSTORE_B64 RELEASE_NEW_KEYSTORE_PASSWORD RELEASE_LINEAGE_B64; do
  [ -n "${!name:-}" ] || missing+=("$name")
done
[ "${#missing[@]}" -eq 0 ] || die "missing signing secret: ${missing[*]}"

apksigner="$(build_tool apksigner)" || exit 1
umask 077
work="$(mktemp -d "${RUNNER_TEMP:-${TMPDIR:-/tmp}}/signing.XXXXXXXX")"
cleanup() {
  rm -f "$work/old.p12" "$work/new.p12" "$work/lineage.bin"
  rmdir "$work"
}
trap cleanup EXIT

# printf is a shell builtin, so the value never appears in a process list.
decode() {
  printf '%s' "${!1}" | base64 -d >"$2" 2>/dev/null || die "$1 is not valid base64"
  require_file "$2"
}
decode RELEASE_OLD_KEYSTORE_B64 "$work/old.p12"
decode RELEASE_NEW_KEYSTORE_B64 "$work/new.p12"
decode RELEASE_LINEAGE_B64 "$work/lineage.bin"

quiet "$apksigner" sign \
  --in "$1" --out "$2" \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
  --debuggable-apk-permitted false \
  --rotation-min-sdk-version "$ROTATION_MIN_SDK" --lineage "$work/lineage.bin" \
  --ks "$work/old.p12" --ks-pass env:RELEASE_OLD_KEYSTORE_PASSWORD \
  --next-signer --ks "$work/new.p12" --ks-pass env:RELEASE_NEW_KEYSTORE_PASSWORD ||
  die 'apksigner could not sign the APK'
echo "Signed $(basename "$2")"
