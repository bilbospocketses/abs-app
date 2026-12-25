#!/usr/bin/env bash
# Compares the new version with the newest published release, by reading that release's own APK.
#   check-previous-release.sh --slug OWNER/REPO --version X.Y.Z --work DIR [--certificates FILE]
# With --certificates it also checks that the published APK's users can update to the pinned keys.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"

slug='' version='' work='' certificates=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --slug) slug="$2" ;;
    --version) version="$2" ;;
    --work) work="$2" ;;
    --certificates) certificates="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$slug" ] && [ -n "$version" ] && [ -n "$work" ] || die '--slug, --version and --work are required'
version_code="$(version_code_for "$version")" || exit 1
[ -z "$certificates" ] || load_certificates "$certificates"

tags="$(gh api --paginate "repos/$slug/releases?per_page=100" --jq '.[] | select(.draft | not) | .tag_name')" ||
  die 'cannot list the published releases'
last="$(sed -nE 's/^android-tv-v([0-9]+\.[0-9]+\.[0-9]+)$/\1/p' <<<"$tags" | sort -V | tail -n 1)"
[ -n "$last" ] || die 'found no published android-tv-vX.Y.Z release to compare with'
[ "$last" != "$version" ] || die "version $version is already published"
[ "$(printf '%s\n%s\n' "$last" "$version" | sort -V | tail -n 1)" = "$version" ] ||
  die "version $version is lower than the last release, $last"

apk="$work/abs-android-tv-release-$last.apk"
mkdir -p "$work"
gh release download "android-tv-v$last" -R "$slug" -p "abs-android-tv-release-$last.apk" -O "$apk" --clobber ||
  die "cannot download the APK of release $last"
require_file "$apk"

name="$(apk_field "$apk" name)" || exit 1
[ "$name" = "$PACKAGE_NAME" ] || die "release $last has package name $name, not $PACKAGE_NAME"
last_code="$(apk_field "$apk" versionCode)" || exit 1
[[ "$last_code" =~ ^[0-9]+$ ]] || die "release $last has versionCode '$last_code'"
[ "$version_code" -gt "$last_code" ] ||
  die "versionCode $version_code is not higher than release $last's $last_code"

if [ -n "$certificates" ]; then
  min_sdk="$(apk_min_sdk "$apk")" || exit 1
  require_checked_sdk "$apk" "$min_sdk"
  for ((api = min_sdk; api <= MAX_CHECKED_SDK; api++)); do
    signer="$(signer_at "$apk" "$api")" || exit 1
    if [ "$signer" = "$OLD_CERT_SHA256" ]; then continue; fi
    if [ "$api" -ge "$ROTATION_MIN_SDK" ] && [ "$signer" = "$NEW_CERT_SHA256" ]; then continue; fi
    die "release $last is signed by $signer on API level $api, which is not a pinned certificate"
  done
fi
echo "OK: $version ($version_code) follows release $last ($last_code)"
