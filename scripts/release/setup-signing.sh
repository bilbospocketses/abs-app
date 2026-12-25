#!/usr/bin/env bash
# The whole one-time key setup: creates the release key, backs it up, and stores both keys on GitHub.
#   setup-signing.sh --old-keystore FILE --old-password-file FILE --backup FILE.tar.gpg --slug OWNER/REPO
#                    [--old-alias NAME] [--old-cert SHA256]
# The unencrypted keys exist only in memory that cannot be swapped to a disk, and are removed when this ends, whether
# it worked or not. Afterward the encrypted backup is the only copy that can be read.
set -euo pipefail
here="$(CDPATH='' cd -- "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
. "$here/lib.sh"
no_swap_session "${BASH_SOURCE[0]}" "$@"

backup='' slug='' old_cert='' prepare=()
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --old-keystore | --old-password-file | --old-alias) prepare+=("$1" "$2") ;;
    --old-cert) old_cert="$2" prepare+=("$1" "$2") ;;
    --backup) backup="$2" ;;
    --slug) slug="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$backup" ] && [ -n "$slug" ] || die '--backup and --slug are required'
gh api "repos/$slug" >/dev/null || die "GitHub does not let you read $slug; check: gh auth status"
stored="$(stored_key "$slug")" || exit 1
[ "$stored" = none ] || die 'GitHub already has a signing key, perhaps its last copy, and a new setup would replace it.
If a setup stopped before its end, finish that one from its backup (docs/RELEASING.md)'
refuse_second_key "$here/certificates.env" "$old_cert" "GitHub has no signing key for $slug,
so the backup is the only copy of that key: keep it. GitHub gets the key again from it (docs/RELEASING.md)"
# Last, because while a key is in use, its backup may be the only copy that can be read: then only the reasons above count.
[ ! -e "$backup" ] || die "$backup already exists; a backup is never overwritten.
If a setup stopped later, at GitHub, finish that one from this backup (docs/RELEASING.md).
If it said the backup is not proven, run the setup again with another name for --backup, and leave this file and its
.certificates.env where they are until the new setup has said it is done."

make_key_session
# Once the backup is confirmed, say how to finish, however this ends: an error, Ctrl-C or a closed terminal.
finish="$(printf '%q ' "$here/with-signing-keys.sh" --file "$backup" --certificates "$backup.certificates.env" -- \
  "$here/set-github-secrets.sh" --slug "$slug" --dir)"
backed_up='' finished=''
end_setup() {
  find "$session" -depth -delete
  if [ -n "$backed_up" ] && [ -z "$finished" ]; then
    printf '%s\n' 'The keys are in the backup, but not all on GitHub. Do not run the setup again; finish with:' "$finish" >&2
  fi
}
trap end_setup EXIT

"$here/prepare-signing-keys.sh" "${prepare[@]}" --out "$session/keys"
new_cert="$(command grep '^NEW_CERT_SHA256=' "$session/keys/certificates.env")"
"$here/backup-signing-keys.sh" --dir "$session/keys" --out "$backup"
backed_up=1
"$here/set-github-secrets.sh" --dir "$session/keys" --slug "$slug"
finished=1

echo 'The setup is done. Commit this line to scripts/release/certificates.env:'
echo "$new_cert"
