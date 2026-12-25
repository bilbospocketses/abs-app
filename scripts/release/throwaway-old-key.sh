#!/usr/bin/env bash
# Makes a throwaway stand-in for the old key, for dry runs and tests:  throwaway-old-key.sh NEW_DIR
# Prints its certificate's SHA-256.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
[ $# -eq 1 ] || die 'usage: throwaway-old-key.sh NEW_DIR'
umask 077
mkdir "$1"
echo android >"$1/password"
quiet keytool -genkeypair -keystore "$1/debug.keystore" -storetype PKCS12 -storepass:file "$1/password" \
  -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 \
  -dname 'CN=Throwaway, O=Test' </dev/null || die 'cannot create the throwaway key'
keystore_cert "$1/debug.keystore" "$1/password" androiddebugkey
