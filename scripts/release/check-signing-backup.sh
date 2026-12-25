#!/usr/bin/env bash
# Proves that the key backup opens and holds the expected, working keys. Changes nothing and prints no secret.
#   check-signing-backup.sh --file FILE.tar.gpg [--certificates FILE]
# The password comes from the KDE wallet. If the wallet is locked, it stops and says so.
# backup-signing-keys.sh also uses --same-as, the folder whose keys the backup must equal.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"
no_swap_session "${BASH_SOURCE[0]}" "$@"

certificates="$(dirname "${BASH_SOURCE[0]}")/certificates.env" backup_file='' same_as=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --certificates) certificates="$2" ;;
    --file) backup_file="$2" ;;
    --same-as) same_as="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$backup_file" ] || die '--file is required'
require_file "$backup_file"
load_certificates "$certificates"
make_private_work
load_backup_password

mkdir "$work/keys"
open_backup "$backup_file" "$work/keys"
if [ -n "$same_as" ]; then
  for file in "${KEY_FILES[@]}"; do
    cmp -s "$work/keys/$file" "$same_as/$file" || die "the backup's $file differs from the original"
  done
fi
check_keys "$work/keys"
echo 'OK: the backup opens and holds both keys and their history'
