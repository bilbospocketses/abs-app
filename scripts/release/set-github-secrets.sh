#!/usr/bin/env bash
# Puts the signing keys into the GitHub environment "release", which only release tags can use.
#   set-github-secrets.sh --dir KEY_DIR --slug OWNER/REPO
# Every secret goes to gh on standard input, never as an argument. Safe to run again with the same key. Another key is
# refused, because GitHub may hold the last copy of the one it would replace.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

dir='' slug=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --dir) dir="$2" ;;
    --slug) slug="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$dir" ] && [ -n "$slug" ] || die '--dir and --slug are required'
require_memory "$dir/new.p12"
for file in "${KEY_FILES[@]}"; do require_file "$dir/$file"; done
[ -f "$dir/backup-verified" ] || die 'back the keys up first (backup-signing-keys.sh): GitHub never gives a secret back'
(cd "$dir" && sha256sum --status -c backup-verified) || die 'the keys changed after the backup; back them up again'

certificate="$(keystore_cert "$dir/new.p12" "$dir/new.password" release)" || exit 1
pinned="$(sed -n 's/^NEW_CERT_SHA256=//p' "$(dirname "${BASH_SOURCE[0]}")/certificates.env")"
if [ -n "$pinned" ]; then
  [ "$certificate" = "$pinned" ] ||
    die "this key has certificate $certificate, but certificates.env names $pinned. Nothing was changed on GitHub"
else
  stored="$(stored_key "$slug")" || exit 1
  case "$stored" in
    none | "$certificate") ;;
    unknown) die "GitHub already has signing secrets but does not say which key they are, so nothing was changed. If they are
from this key, put NEW_CERT_SHA256=$certificate in scripts/release/certificates.env and run this again" ;;
    *) die "GitHub already has the key with certificate $stored, not this one ($certificate). Nothing was changed.
Use the backup of that key" ;;
  esac
fi

environment='release'
tag_rule='android-tv-v*'
rules="repos/$slug/environments/$environment/deployment-branch-policies"
read_rules() {
  gh api "$rules" --jq '.branch_policies[] | .type + " " + .name' || die 'cannot read the environment rules'
}

printf '%s' '{"deployment_branch_policy": {"protected_branches": false, "custom_branch_policies": true}}' |
  gh api -X PUT "repos/$slug/environments/$environment" --input - >/dev/null ||
  die "cannot create the environment $environment"
existing="$(read_rules)" || exit 1
if [ -z "$existing" ]; then
  gh api -X POST "$rules" -f name="$tag_rule" -f type=tag >/dev/null ||
    die 'cannot limit the environment to release tags'
  existing="$(read_rules)" || exit 1
fi
[ "$existing" = "tag $tag_rule" ] || die "the environment $environment allows more than release tags: $existing"

put() {
  gh secret set "$1" --env "$environment" -R "$slug" >/dev/null || die "cannot set $1"
  echo "Set $1"
}
# First whose key it is, so that a run that breaks off here can be told from another key.
gh variable set RELEASE_NEW_CERT_SHA256 --env "$environment" -R "$slug" --body "$certificate" >/dev/null ||
  die 'cannot note the certificate on GitHub'
base64 -w0 "$dir/old.p12" | put RELEASE_OLD_KEYSTORE_B64
tr -d '\n' <"$dir/old.password" | put RELEASE_OLD_KEYSTORE_PASSWORD
base64 -w0 "$dir/new.p12" | put RELEASE_NEW_KEYSTORE_B64
tr -d '\n' <"$dir/new.password" | put RELEASE_NEW_KEYSTORE_PASSWORD
base64 -w0 "$dir/lineage.bin" | put RELEASE_LINEAGE_B64
echo "Done: the environment $environment has five secrets, for tags $tag_rule only"
