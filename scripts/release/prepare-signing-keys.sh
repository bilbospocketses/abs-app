#!/usr/bin/env bash
# Creates the release key and the signed proof that it replaces the old key.
#   prepare-signing-keys.sh --old-keystore FILE --old-password-file FILE --out NEW_DIR
#                           [--old-alias NAME] [--old-cert SHA256]
# The old keystore is only read. NEW_DIR gets everything the backup and GitHub steps need, and must be in memory.
# --old-cert is for dry runs and tests: it names a throwaway old key, whose folder may be anywhere.
# No password is printed or passed as an argument.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

old_keystore='' old_password='' old_alias='androiddebugkey' old_cert='' out=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --old-keystore) old_keystore="$2" ;;
    --old-password-file) old_password="$2" ;;
    --old-alias) old_alias="$2" ;;
    --old-cert) old_cert="$2" ;;
    --out) out="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$out" ] || die '--out is required'
require_file "$old_keystore"
require_file "$old_password"
[ ! -e "$out" ] || die "$out already exists; a release key is never overwritten"
real_cert="$(sed -n 's/^OLD_CERT_SHA256=//p' "$(dirname "${BASH_SOURCE[0]}")/certificates.env")"
is_sha256 "$real_cert" || die 'certificates.env: OLD_CERT_SHA256 is not a SHA-256 value'
[ -n "$old_cert" ] || old_cert="$real_cert"
[ "$old_cert" != "$real_cert" ] || require_memory "$out"
is_sha256 "$old_cert" || die 'the expected old certificate is not a SHA-256 value'
apksigner="$(build_tool apksigner)" || exit 1

actual="$(keystore_cert "$old_keystore" "$old_password" "$old_alias")" || exit 1
[ "$actual" = "$old_cert" ] ||
  die "the old keystore's certificate is $actual, not $old_cert, so it did not sign today's releases"
real_new="$(sed -n 's/^NEW_CERT_SHA256=//p' "$(dirname "${BASH_SOURCE[0]}")/certificates.env")"
[ "$old_cert" != "$real_cert" ] || [ -z "$real_new" ] ||
  die "a release key already exists, certificate $real_new. Users of the first could never update to a second one. If its
backup is lost: GitHub still signs releases with it, so change nothing there (docs/RELEASING.md)"

umask 077
mkdir "$out"
openssl rand -hex 32 >"$out/old.password"
openssl rand -hex 32 >"$out/new.password"

quiet keytool -importkeystore -noprompt \
  -srckeystore "$old_keystore" -srcstorepass:file "$old_password" -srcalias "$old_alias" \
  -destkeystore "$out/old.p12" -deststoretype PKCS12 -deststorepass:file "$out/old.password" \
  -destalias old </dev/null || die 'cannot copy the old key'

quiet keytool -genkeypair -keystore "$out/new.p12" -storetype PKCS12 -storepass:file "$out/new.password" \
  -alias release -keyalg RSA -keysize 4096 -sigalg SHA256withRSA -validity 18250 \
  -dname 'CN=Audiobookshelf Android TV fork release, O=bilbospocketses' </dev/null ||
  die 'cannot create the release key'

# The old key vouches for the new one. It may not take the app back (rollback).
quiet "$apksigner" rotate --out "$out/lineage.bin" \
  --old-signer --ks "$out/old.p12" --ks-pass "file:$out/old.password" \
  --set-installed-data true --set-rollback false \
  --new-signer --ks "$out/new.p12" --ks-pass "file:$out/new.password" ||
  die 'cannot create the key history'

new_cert="$(keystore_cert "$out/new.p12" "$out/new.password" release)" || exit 1
copied="$(keystore_cert "$out/old.p12" "$out/old.password" old)" || exit 1
[ "$copied" = "$old_cert" ] || die 'the copied old key has a different certificate'
printf 'OLD_CERT_SHA256=%s\nNEW_CERT_SHA256=%s\n' "$old_cert" "$new_cert" >"$out/certificates.env"

echo "Created the release key in $out"
echo "NEW_CERT_SHA256=$new_cert"
