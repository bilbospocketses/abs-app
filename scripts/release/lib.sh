# shellcheck shell=bash
# Shared by the release scripts. Source it, do not run it.
# shellcheck disable=SC2034 # the constants are used by the scripts that source this

PACKAGE_NAME='com.audiobookshelf.app'
# Android 13 and later see the release key; every older version sees the original key.
# This is apksigner's default, stated here because the checks depend on it.
ROTATION_MIN_SDK=33
MAX_CHECKED_SDK=36
BUILD_TOOLS_VERSION='36.0.0'

die() {
  if [ -n "${GITHUB_ACTIONS:-}" ]; then
    echo "::error::$*" >&2
  else
    echo "ERROR: $*" >&2
  fi
  exit 1
}

if [ -n "${JAVA_HOME:-}" ]; then
  PATH="$JAVA_HOME/bin:$PATH"
fi

# Prints the full path of a build tool.
build_tool() {
  local dir="${ANDROID_BUILD_TOOLS:-${ANDROID_HOME:-}/build-tools/$BUILD_TOOLS_VERSION}"
  [ -x "$dir/$1" ] || die "$1 not found in $dir (set ANDROID_HOME or ANDROID_BUILD_TOOLS)"
  echo "$dir/$1"
}

# The build tools' Java prints native-access warnings on stderr; keep them out unless a command fails.
quiet() {
  local log status=0
  log="$(mktemp)"
  "$@" 2>"$log" || status=$?
  [ "$status" -eq 0 ] || cat "$log" >&2
  rm -f "$log"
  return "$status"
}

require_file() {
  [ -s "$1" ] || die "missing or empty file: $1"
}

# existing_folder PATH prints the nearest folder above PATH that exists.
existing_folder() {
  local folder
  folder="$(dirname "$1")"
  while [ ! -d "$folder" ]; do folder="$(dirname "$folder")"; done
  echo "$folder"
}

# require_memory PATH: stops unless PATH would be in memory. Unencrypted release keys never go on a disk: deleting
# them there does not undo the write, and a nightly backup may have copied them.
require_memory() {
  local kind
  [[ "$1" == /* ]] || die "give the full path, not '$1'"
  kind="$(stat -f -c %T "$(existing_folder "$1")")" || die "cannot tell where $1 is"
  case "$kind" in
    tmpfs | ramfs) ;;
    *) die "$1 is not in memory but on $kind; use a folder in \$XDG_RUNTIME_DIR" ;;
  esac
}

is_sha256() {
  [[ "$1" =~ ^[0-9a-f]{64}$ ]]
}

# 1.0.12 -> 1000012. Upstream counts 117, 118, ... so this scheme stays above it for good.
version_code_for() {
  local major minor patch
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || die "version '$1' is not X.Y.Z"
  major="${BASH_REMATCH[1]}" minor="${BASH_REMATCH[2]}" patch="${BASH_REMATCH[3]}"
  if [ "${#major}" -gt 4 ] || [ "$major" -lt 1 ] || [ "$major" -gt 2099 ]; then
    die "version '$1': the first number must be 1 to 2099"
  fi
  if [ "${#minor}" -gt 3 ] || [ "${#patch}" -gt 3 ]; then
    die "version '$1': the second and third numbers must be 999 or less"
  fi
  echo $((major * 1000000 + minor * 1000 + patch))
}

# apk_field APK FIELD, where FIELD is name, versionCode or versionName.
apk_field() {
  local aapt2 badging value
  aapt2="$(build_tool aapt2)" || exit 1
  badging="$("$aapt2" dump badging "$1")" || die "aapt2 cannot read $1"
  value="$(sed -n "s/^package:.* $2='\([^']*\)'.*/\1/p" <<<"$badging")"
  [ -n "$value" ] || die "$1 has no $2"
  echo "$value"
}

apk_min_sdk() {
  local aapt2 badging value
  aapt2="$(build_tool aapt2)" || exit 1
  badging="$("$aapt2" dump badging "$1")" || die "aapt2 cannot read $1"
  value="$(sed -nE "s/^(minSdkVersion|sdkVersion):'([0-9]+)'.*/\2/p" <<<"$badging")"
  [[ "$value" =~ ^[0-9]+$ ]] || die "$1 has no minSdkVersion"
  echo "$value"
}

# signer_at APK API_LEVEL prints the SHA-256 of the one certificate that API level sees.
# When the keys differ by Android version, apksigner lists each signer with its range:
#   Signer (minSdkVersion=33, maxSdkVersion=2147483647) certificate SHA-256 digest: ...
signer_at() {
  local apksigner out line digests=''
  local ranged='^Signer \(minSdkVersion=([0-9]+), maxSdkVersion=([0-9]+)\) certificate SHA-256 digest: ([0-9a-f]{64})$'
  local plain='^Signer #[0-9]+ certificate SHA-256 digest: ([0-9a-f]{64})$'
  apksigner="$(build_tool apksigner)" || exit 1
  out="$(quiet "$apksigner" verify --print-certs --min-sdk-version "$2" --max-sdk-version "$2" "$1")" ||
    die "$1 does not verify on API level $2"
  while IFS= read -r line; do
    if [[ "$line" =~ $ranged ]]; then
      if [ "$2" -ge "${BASH_REMATCH[1]}" ] && [ "$2" -le "${BASH_REMATCH[2]}" ]; then
        digests+="${BASH_REMATCH[3]}"
      fi
    elif [[ "$line" =~ $plain ]]; then
      digests+="${BASH_REMATCH[1]}"
    fi
  done <<<"$out"
  is_sha256 "$digests" || die "$1 does not have exactly one signer on API level $2"
  echo "$digests"
}

# key_history FILE prints the certificates in an APK's or lineage file's key history, oldest first.
key_history() {
  local apksigner out
  apksigner="$(build_tool apksigner)" || exit 1
  out="$(quiet "$apksigner" lineage --in "$1" --print-certs)" || die "$1 carries no key history"
  sed -nE 's/^.*certificate SHA-256 digest: ([0-9a-f]{64})$/\1/p' <<<"$out" | paste -sd ' '
}

# keystore_cert KEYSTORE PASSWORD_FILE ALIAS prints the certificate's SHA-256.
keystore_cert() {
  local digest
  digest="$(quiet keytool -exportcert -keystore "$1" -storepass:file "$2" -alias "$3" </dev/null | sha256sum)" ||
    die "cannot read alias '$3' from $1"
  echo "${digest%% *}"
}

# Reads OLD_CERT_SHA256 and NEW_CERT_SHA256 from the pinned file without executing it.
load_certificates() {
  local file="$1"
  require_file "$file"
  OLD_CERT_SHA256="$(sed -n 's/^OLD_CERT_SHA256=//p' "$file")"
  NEW_CERT_SHA256="$(sed -n 's/^NEW_CERT_SHA256=//p' "$file")"
  is_sha256 "$OLD_CERT_SHA256" || die "$file: OLD_CERT_SHA256 is not a SHA-256 value"
  is_sha256 "$NEW_CERT_SHA256" || die "$file: NEW_CERT_SHA256 is not set; create the release key first (docs/RELEASING.md)"
  [ "$OLD_CERT_SHA256" != "$NEW_CERT_SHA256" ] || die "$file: the old and new certificates are the same"
}

# What prepare-signing-keys.sh creates, and what the backup and the GitHub secrets need.
KEY_FILES=(old.p12 old.password new.p12 new.password lineage.bin certificates.env)
