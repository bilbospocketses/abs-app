#!/usr/bin/env bash
# Restores the signing keys from the encrypted backup to a new folder in memory, and checks them.
#   restore-signing-keys.sh --file FILE.tar.gpg --out NEW_DIR [--certificates FILE]
# The password comes from the KDE wallet. If the wallet is locked, it stops and says so. A failure leaves no folder.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

certificates="$(dirname "${BASH_SOURCE[0]}")/certificates.env" backup_file='' out=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --certificates) certificates="$2" ;;
    --file) backup_file="$2" ;;
    --out) out="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$backup_file" ] && [ -n "$out" ] || die '--file and --out are required'
[ ! -e "$out" ] || die "$out already exists"
require_memory "$out"
require_file "$backup_file"
load_certificates "$certificates"
make_private_work
load_backup_password

mkdir "$out"
restored=''
clean_up() {
  [ -n "$restored" ] || find "$out" -depth -delete
  remove_private_work
}
trap clean_up EXIT
open_backup "$backup_file" "$out"
check_keys "$out"
mark_backed_up "$out"
restored=1
echo "Restored the signing keys to $out"
