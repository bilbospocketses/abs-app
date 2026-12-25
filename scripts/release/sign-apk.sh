#!/usr/bin/env bash
# Signs a release APK with both keys:  sign-apk.sh UNSIGNED.apk SIGNED.apk [KEY_DIR]
# The workflow gives the keys as the five environment variables below. On a workstation, KEY_DIR is the folder
# in memory that with-signing-keys.sh provides. Either way no secret is an argument or reaches another program's environment.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ $# -eq 2 ] || [ $# -eq 3 ] || die 'usage: sign-apk.sh UNSIGNED.apk SIGNED.apk [KEY_DIR]'
require_file "$1"
apksigner="$(build_tool apksigner)" || exit 1

if [ $# -eq 3 ]; then
  keys="$3"
  require_memory "$keys/new.p12"
else
  secrets=(RELEASE_OLD_KEYSTORE_B64 RELEASE_OLD_KEYSTORE_PASSWORD
    RELEASE_NEW_KEYSTORE_B64 RELEASE_NEW_KEYSTORE_PASSWORD RELEASE_LINEAGE_B64)
  missing=()
  for name in "${secrets[@]}"; do
    [ -n "${!name:-}" ] || missing+=("$name")
  done
  [ "${#missing[@]}" -eq 0 ] || die "missing signing secret: ${missing[*]}"
  export -n "${secrets[@]}"

  # GitHub's machine is thrown away after the job. Anywhere else this would put the keys on a disk.
  [ -n "${RUNNER_TEMP:-}" ] || die 'these secrets are for the release workflow; on a workstation use with-signing-keys.sh'
  umask 077
  keys="$(mktemp -d "$RUNNER_TEMP/signing.XXXXXXXX")"
  cleanup() {
    rm -f "$keys/old.p12" "$keys/old.password" "$keys/new.p12" "$keys/new.password" "$keys/lineage.bin"
    rmdir "$keys"
  }
  trap cleanup EXIT
  # printf is a shell builtin, so the value never appears in a process list.
  decode() {
    printf '%s' "${!1}" | base64 -d >"$keys/$2" 2>/dev/null || die "$1 is not valid base64"
  }
  decode RELEASE_OLD_KEYSTORE_B64 old.p12
  decode RELEASE_NEW_KEYSTORE_B64 new.p12
  decode RELEASE_LINEAGE_B64 lineage.bin
  printf '%s\n' "$RELEASE_OLD_KEYSTORE_PASSWORD" >"$keys/old.password"
  printf '%s\n' "$RELEASE_NEW_KEYSTORE_PASSWORD" >"$keys/new.password"
fi
for file in old.p12 old.password new.p12 new.password lineage.bin; do require_file "$keys/$file"; done

quiet "$apksigner" sign \
  --in "$1" --out "$2" \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled true --v4-signing-enabled false \
  --debuggable-apk-permitted false \
  --rotation-min-sdk-version "$ROTATION_MIN_SDK" --lineage "$keys/lineage.bin" \
  --ks "$keys/old.p12" --ks-pass "file:$keys/old.password" \
  --next-signer --ks "$keys/new.p12" --ks-pass "file:$keys/new.password" ||
  die 'apksigner could not sign the APK'
echo "Signed $(basename "$2")"
