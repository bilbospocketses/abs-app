#!/usr/bin/env bash
# Writes the encrypted key backup to the backup drive, then opens it again to prove it works.
#   backup-signing-keys.sh --dir KEY_DIR --out FILE.tar.gpg
# FILE.tar.gpg.certificates.env beside it names the two public certificates.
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
require_memory "$dir/new.p12"
for file in "${KEY_FILES[@]}"; do require_file "$dir/$file"; done
require_drive "$backup_file"
certificates="$backup_file.certificates.env"
for file in "$backup_file" "$certificates"; do
  [ ! -e "$file" ] || die "$file already exists; a backup is never overwritten"
done

make_private_work
create_backup_password
load_backup_password
mkdir -p "$(dirname "$backup_file")"
partial="$backup_file.partial"
rm -f "$partial"
# Whatever goes wrong before the end, no file may stay that looks like a good backup.
unproven=("$partial")
clean_up() {
  rm -f "${unproven[@]}" || echo "cannot remove ${unproven[*]}; it is not a proven backup" >&2
  remove_private_work
}
trap clean_up EXIT
# sync -d and -f report a failed write; plain sync does not on every system.
flush() {
  if sync "$1" "$2"; then return; fi
  if rm -f "${unproven[@]}"; then die 'the drive did not confirm the backup, so it was removed'; fi
  die 'the drive did not confirm the backup'
}

tar -c -C "$dir" "${KEY_FILES[@]}" |
  backup_gpg --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$partial" ||
  die 'cannot write the backup'
flush -d "$partial"
"$(dirname "${BASH_SOURCE[0]}")/check-signing-backup.sh" --file "$partial" --certificates "$dir/certificates.env" --same-as "$dir"
mv -n "$partial" "$backup_file"
[ ! -e "$partial" ] || die "cannot name the backup $backup_file"
unproven=("$backup_file" "$certificates")
cp "$dir/certificates.env" "$certificates"
flush -d "$certificates"
flush -f "$(dirname "$backup_file")"

mark_backed_up "$dir"
unproven=()
# The check may have read the file from memory; that it is on the drive is what the drive confirmed.
echo "Backup saved to the drive, and it opens with the right keys: $backup_file"
