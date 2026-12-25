#!/usr/bin/env bash
# Puts the signing keys into the GitHub environment "release", which only release tags can use.
#   set-github-secrets.sh --dir KEY_DIR --slug OWNER/REPO
# Every value goes to gh on standard input, never as an argument. Safe to run again.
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
base64 -w0 "$dir/old.p12" | put RELEASE_OLD_KEYSTORE_B64
tr -d '\n' <"$dir/old.password" | put RELEASE_OLD_KEYSTORE_PASSWORD
base64 -w0 "$dir/new.p12" | put RELEASE_NEW_KEYSTORE_B64
tr -d '\n' <"$dir/new.password" | put RELEASE_NEW_KEYSTORE_PASSWORD
base64 -w0 "$dir/lineage.bin" | put RELEASE_LINEAGE_B64
echo "Done: the environment $environment has five secrets, for tags $tag_rule only"
