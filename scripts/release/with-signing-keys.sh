#!/usr/bin/env bash
# Runs one command with the signing keys from the encrypted backup, then removes them.
#   with-signing-keys.sh --file FILE.tar.gpg [--certificates FILE] -- COMMAND...
# COMMAND gets the key folder as its last argument, for example:  sign-apk.sh unsigned.apk signed.apk
# The keys exist only in memory that cannot be swapped to a disk. The exit status is COMMAND's.
set -euo pipefail
here="$(CDPATH='' cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/lib.sh"
no_swap_session "${BASH_SOURCE[0]}" "$@"

restore=()
while [ $# -gt 0 ] && [ "$1" != -- ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --file | --certificates) restore+=("$1" "$2") ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ $# -ge 2 ] || die 'usage: with-signing-keys.sh --file FILE.tar.gpg [--certificates FILE] -- COMMAND...'
shift

make_key_session
"$here/restore-signing-keys.sh" "${restore[@]}" --out "$session/keys"
status=0
"$@" "$session/keys" || status=$?
exit "$status"
