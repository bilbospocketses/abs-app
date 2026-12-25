#!/usr/bin/env bash
# Checks a signed release APK before anything is published. Needs no secrets.
#   verify-apk.sh SIGNED.apk X.Y.Z CERTIFICATES_FILE
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ $# -eq 3 ] || die 'usage: verify-apk.sh SIGNED.apk X.Y.Z CERTIFICATES_FILE'
apk="$1" version="$2"
require_file "$apk"
load_certificates "$3"
version_code="$(version_code_for "$version")" || exit 1

expect() {
  [ "$2" = "$3" ] || die "$1 is '$2', expected '$3'"
  echo "OK: $1 is $2"
}
name="$(apk_field "$apk" name)" || exit 1
expect 'package name' "$name" "$PACKAGE_NAME"
actual="$(apk_field "$apk" versionName)" || exit 1
expect 'versionName' "$actual" "$version"
actual="$(apk_field "$apk" versionCode)" || exit 1
expect 'versionCode' "$actual" "$version_code"

aapt2="$(build_tool aapt2)" || exit 1
badging="$("$aapt2" dump badging "$apk")" || die "aapt2 cannot read $apk"
if command grep -q '^application-debuggable' <<<"$badging"; then
  die 'the APK is debuggable'
fi

zipalign="$(build_tool zipalign)" || exit 1
"$zipalign" -c 4 "$apk" >/dev/null || die 'the APK is not aligned'

min_sdk="$(apk_min_sdk "$apk")" || exit 1
require_checked_sdk "$apk" "$min_sdk"
[ "$min_sdk" -lt "$ROTATION_MIN_SDK" ] ||
  die "$apk has minSdkVersion $min_sdk, so no supported version checks the old key; review the two-key rules first"
for ((api = min_sdk; api <= MAX_CHECKED_SDK; api++)); do
  signer="$(signer_at "$apk" "$api")" || exit 1
  if [ "$api" -lt "$ROTATION_MIN_SDK" ]; then
    expect "signer on API level $api (old key)" "$signer" "$OLD_CERT_SHA256"
  else
    expect "signer on API level $api (new key)" "$signer" "$NEW_CERT_SHA256"
  fi
done

# Without the old key's proof inside the APK, Android 13 and later would refuse the update.
apksigner="$(build_tool apksigner)" || exit 1
chain="$(key_history "$apk")" || exit 1
expect 'key history' "$chain" "$OLD_CERT_SHA256 $NEW_CERT_SHA256"
lineage="$(quiet "$apksigner" lineage --in "$apk" --print-certs)" || die 'cannot read the key history'
old_block="$(sed '/^Signer #2/,$d' <<<"$lineage")"
command grep -qi 'installed data.*true' <<<"$old_block" || die 'the key history does not let installed copies update'
command grep -qi 'rollback.*false' <<<"$old_block" || die 'the key history lets the old key replace the new one'
echo "OK: $(basename "$apk") is ready"
