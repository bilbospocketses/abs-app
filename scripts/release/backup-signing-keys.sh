#!/usr/bin/env bash
# Writes the encrypted key backup to the backup drive, then opens it again to prove it works.
#   backup-signing-keys.sh --dir KEY_DIR --out FILE.tar.gpg
# The password is made here and kept in the KDE wallet, entry Passwords/abs-app-release-key-backup.
# If the wallet is locked or the drive is not mounted, it stops and says so.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
. "$(dirname "${BASH_SOURCE[0]}")/backup-lib.sh"

dir='' backup_file=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --dir) dir="$2" ;;
    --out) backup_file="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$dir" ] && [ -n "$backup_file" ] || die '--dir and --out are required'
for file in "${KEY_FILES[@]}"; do require_file "$dir/$file"; done
require_drive "$backup_file"
[ ! -e "$backup_file" ] || die "$backup_file already exists; a backup is never overwritten"

create_backup_password
load_backup_password
make_private_work
mkdir -p "$(dirname "$backup_file")"
partial="$backup_file.partial"
rm -f "$partial"
tar -c -C "$dir" "${KEY_FILES[@]}" |
  backup_gpg --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$partial" ||
  die 'cannot write the backup'
"$(dirname "${BASH_SOURCE[0]}")/check-signing-backup.sh" --file "$partial" --certificates "$dir/certificates.env" --same-as "$dir"
mv -n "$partial" "$backup_file"
[ ! -e "$partial" ] || die "cannot name the backup $backup_file"

# set-github-secrets.sh refuses keys that have no proven backup.
(cd "$dir" && sha256sum "${KEY_FILES[@]}" >backup-verified)
echo "Backup written and checked: $backup_file"
