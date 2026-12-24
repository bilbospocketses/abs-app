#!/usr/bin/env bash
# Proves that the key backup opens and holds the expected, working keys. Changes nothing and prints no secret.
#   check-signing-backup.sh [--certificates FILE] [--disk DIR]
# The password comes from the KDE wallet. If the wallet is locked, it stops and says so.
# backup-signing-keys.sh also uses --file (a backup elsewhere) and --same-as (the keys it must equal).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

certificates="$(dirname "${BASH_SOURCE[0]}")/certificates.env" disk='/mnt/backups' backup_file='' same_as=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --certificates) certificates="$2" ;;
    --disk) disk="$2" ;;
    --file) backup_file="$2" ;;
    --same-as) same_as="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$backup_file" ] || locate_backup "$disk"
require_file "$backup_file"
load_certificates "$certificates"
load_backup_password
make_private_work

mkdir "$work/keys"
backup_gpg --decrypt "$backup_file" 2>/dev/null | tar -x -C "$work/keys" 2>/dev/null ||
  die 'the backup does not open with the password in the wallet'
for file in "${KEY_FILES[@]}"; do require_file "$work/keys/$file"; done
if [ -n "$same_as" ]; then
  for file in "${KEY_FILES[@]}"; do
    cmp -s "$work/keys/$file" "$same_as/$file" || die "the backup's $file differs from the original"
  done
fi

# check_key NAME ALIAS CERTIFICATE: the right certificate, and a private key that opens and signs.
check_key() {
  local actual
  actual="$(keystore_cert "$work/keys/$1.p12" "$work/keys/$1.password" "$2")" || die "cannot open the $1 key"
  [ "$actual" = "$3" ] || die "the $1 key's certificate is $actual, expected $3"
  quiet keytool -certreq -keystore "$work/keys/$1.p12" -storepass:file "$work/keys/$1.password" -alias "$2" \
    </dev/null >/dev/null || die "the $1 private key does not work"
  echo "OK: the $1 key works, certificate $actual"
}
check_key old old "$OLD_CERT_SHA256"
check_key new release "$NEW_CERT_SHA256"
chain="$(key_history "$work/keys/lineage.bin")" || exit 1
[ "$chain" = "$OLD_CERT_SHA256 $NEW_CERT_SHA256" ] || die 'the key history does not lead from the old key to the new one'
echo 'OK: the backup opens and holds both keys and their history'
