#!/usr/bin/env bash
# Writes one encrypted backup of the signing keys, then opens it again to prove it works.
#   backup-signing-keys.sh --dir KEY_DIR --out FILE.tar.gpg [--passphrase-file FILE]
# Without --passphrase-file it asks for the passphrase in the terminal.
# Restore:  gpg --decrypt FILE.tar.gpg | tar -x -C NEW_DIR
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

dir='' out='' passphrase_file=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --dir) dir="$2" ;;
    --out) out="$2" ;;
    --passphrase-file) passphrase_file="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$dir" ] && [ -n "$out" ] || die '--dir and --out are required'
[ ! -e "$out" ] || die "$out already exists"
for file in "${KEY_FILES[@]}"; do require_file "$dir/$file"; done

if [ -n "$passphrase_file" ]; then
  require_file "$passphrase_file"
  passphrase="$(head -n 1 "$passphrase_file")"
else
  [ -t 0 ] || die 'no terminal to ask for the passphrase; use --passphrase-file'
  read -rsp 'Backup passphrase: ' passphrase && echo
  read -rsp 'Again: ' again && echo
  [ "$passphrase" = "$again" ] || die 'the two passphrases differ'
fi
[ "${#passphrase}" -ge 16 ] || die 'the passphrase must have at least 16 characters'

umask 077
work="$(mktemp -d "${TMPDIR:-/tmp}/backup.XXXXXX")"
mkdir "$work/gnupg" "$work/restored"
cleanup() {
  gpgconf --homedir "$work/gnupg" --kill all >/dev/null 2>&1 || true
  find "$work" -depth -delete
}
trap cleanup EXIT

run_gpg() {
  gpg --homedir "$work/gnupg" --batch --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 "$@" \
    3< <(printf '%s\n' "$passphrase")
}
manifest() {
  (cd "$1" && sha256sum "${KEY_FILES[@]}")
}

expected="$(manifest "$dir")"
tar -c -C "$dir" "${KEY_FILES[@]}" |
  run_gpg --symmetric --cipher-algo AES256 --s2k-digest-algo SHA512 --s2k-count 65011712 --output "$out" ||
  die 'cannot write the backup'
run_gpg --decrypt "$out" | tar -x -C "$work/restored" || die 'cannot open the backup again'
[ "$(manifest "$work/restored")" = "$expected" ] || die 'the backup does not match the keys'

# set-github-secrets.sh refuses keys that have no proven backup.
printf '%s\n' "$expected" >"$dir/backup-verified"
echo "Backup written and checked: $out"
