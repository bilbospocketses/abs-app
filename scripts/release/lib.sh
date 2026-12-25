# shellcheck shell=bash
# Shared by the release scripts. Source it, do not run it.
# shellcheck disable=SC2034 # the constants are used by the scripts that source this

# Drop what the calling shell may have left behind: tracing would print passwords, and exported functions and these
# variables would change what the commands below do. export -n, because unsetting BASH_XTRACEFD closes that output.
set +xv
export -n SHELLOPTS BASH_XTRACEFD
while read -r _ _ name; do unset -f "$name"; done < <(declare -Fx)
unset name BASH_ENV TAR_OPTIONS CDPATH GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE JAVA_TOOL_OPTIONS _JAVA_OPTIONS JDK_JAVA_OPTIONS

PACKAGE_NAME='com.audiobookshelf.app'
# Android 13 and later see the release key; every older version sees the original key.
# This is apksigner's default, stated here because the checks depend on it.
ROTATION_MIN_SDK=33
MAX_CHECKED_SDK=36
BUILD_TOOLS_VERSION='36.0.0'

# The kernel's files are read below this folder: always the real ones. Nothing can change that from outside; the tests
# run a copy of these scripts in which this one line is different.
KERNEL_ROOT=''

# gh sends requests, and the signing keys with them, to whatever GH_HOST names. A left-over value must not count.
export GH_HOST=github.com

# A crash must not write a program's memory, and the keys in it, to a disk.
ulimit -c 0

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
  local dir="${ANDROID_HOME:-}/build-tools/$BUILD_TOOLS_VERSION"
  [ -x "$dir/$1" ] || die "$1 not found in $dir (set ANDROID_HOME)"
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

# require_memory PATH: stops unless PATH would be in memory, and that memory cannot be swapped to a disk. Unencrypted
# release keys never go on a disk: deleting them there does not undo the write, and a backup may have copied them.
require_memory() {
  local kind
  [[ "$1" == /* ]] || die "give the full path, not '$1'"
  kind="$(stat -f -c %T "$(existing_folder "$1")")" || die "cannot tell where $1 is"
  case "$kind" in
    tmpfs | ramfs) ;;
    *) die "$1 is not in memory but on $kind; use a folder in \$XDG_RUNTIME_DIR" ;;
  esac
  swapping_is_off ||
    die 'the swap file could write the keys to a disk; first start: systemd-run --user --scope -p MemorySwapMax=0 -- bash'
}

# True when there is no swap, or when this process and all it starts may not use it. That covers the files they put in
# memory and the programs themselves; a file system mounted with noswap would leave the programs out.
swapping_is_off() {
  local swaps group limit
  swaps="$(cat "$KERNEL_ROOT/proc/swaps" 2>/dev/null)" || return 1
  [[ "$swaps" == Filename* ]] || return 1
  if [ "$(wc -l <<<"$swaps")" -eq 1 ]; then return 0; fi
  group="$(sed -n 's/^0:://p' "$KERNEL_ROOT/proc/self/cgroup" 2>/dev/null)" || return 1
  while [ -n "${group#/}" ]; do
    limit="$(cat "$KERNEL_ROOT/sys/fs/cgroup$group/memory.swap.max" 2>/dev/null)" || limit=''
    if [ "$limit" = 0 ]; then return 0; fi
    group="${group%/*}" # a limit on an outer group holds for this one too
  done
  return 1
}

# no_swap_session SCRIPT ARGUMENTS...: starts SCRIPT again where nothing can be swapped, unless that is already so.
# The keys must be gone before the session ends, because their memory can be swapped again after it.
# Without such a session SCRIPT does not go on: exec never returns, and the new start checks that the limit holds.
no_swap_session() {
  if swapping_is_off; then
    unset RELEASE_NO_SWAP_SESSION
    return
  fi
  [ -z "${RELEASE_NO_SWAP_SESSION:-}" ] || die 'systemd did not turn swapping off, so the keys could reach a disk'
  command -v systemd-run >/dev/null ||
    die 'systemd-run is not installed, so nothing can keep the keys out of the swap file'
  export RELEASE_NO_SWAP_SESSION=1
  exec systemd-run --user --scope --quiet --expand-environment=no -p MemorySwapMax=0 -- "$(realpath "$1")" "${@:2}"
}

# Sets session to a private folder in memory for unencrypted keys. It is removed when the script ends, also by Ctrl-C.
make_key_session() {
  [ -n "${XDG_RUNTIME_DIR:-}" ] || die 'XDG_RUNTIME_DIR is not set; run this in the desktop session'
  require_memory "$XDG_RUNTIME_DIR/abs-app-signing"
  umask 077
  session="$(mktemp -d "$XDG_RUNTIME_DIR/abs-app-signing.XXXXXX")" || die 'cannot create a private folder'
  trap 'find "$session" -depth -delete' EXIT
  trap 'exit 129' HUP
  trap 'exit 130' INT
  trap 'exit 143' TERM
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

# require_checked_sdk APK MIN_SDK: the signer checks run up to MAX_CHECKED_SDK, and must check at least one level.
require_checked_sdk() {
  [ "$2" -le "$MAX_CHECKED_SDK" ] || die "$1 has minSdkVersion $2, but signers are only checked up to API $MAX_CHECKED_SDK"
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

# refuse_second_key CERTIFICATES OLD_CERT ADVICE: stops when the pinned file CERTIFICATES already names a release key. That
# says nothing about the throwaway keys of a dry run or a test, whose OLD_CERT is another one. An empty OLD_CERT is the
# real one. ADVICE says what to do with that key; only a caller that asked GitHub may say who still has it.
refuse_second_key() {
  local real_old real_new
  real_old="$(sed -n 's/^OLD_CERT_SHA256=//p' "$1")" || die "cannot read $1"
  real_new="$(sed -n 's/^NEW_CERT_SHA256=//p' "$1")" || die "cannot read $1"
  if [ -n "$2" ] && [ "$2" != "$real_old" ]; then return; fi
  [ -z "$real_new" ] ||
    die "a release key already exists, certificate $real_new. Users of the first could never update to a second one.
$3"
}

# What prepare-signing-keys.sh creates, and what the backup and the GitHub secrets need.
KEY_FILES=(old.p12 old.password new.p12 new.password lineage.bin certificates.env)

# stored_key SLUG prints which release key GitHub has: its certificate, "none", or "unknown" when there are secrets but
# not whose. GitHub never shows a secret, so set-github-secrets.sh first notes the public certificate in a variable.
stored_key() {
  local environments certificate secrets
  environments="$(gh api --paginate "repos/$1/environments?per_page=100" --jq '.environments[].name')" ||
    die 'cannot read the environments on GitHub'
  if ! command grep -qx release <<<"$environments"; then
    echo none
    return
  fi
  certificate="$(gh api --paginate "repos/$1/environments/release/variables?per_page=30" \
    --jq '.variables[] | select(.name == "RELEASE_NEW_CERT_SHA256") | .value')" || die 'cannot read the variables on GitHub'
  secrets="$(gh api --paginate "repos/$1/environments/release/secrets?per_page=100" \
    --jq '.secrets[] | select(.name | startswith("RELEASE_")) | .name')" || die 'cannot read the names of the secrets on GitHub'
  if [ -n "$certificate" ]; then
    echo "$certificate"
  elif [ -n "$secrets" ]; then
    echo unknown
  else
    echo none
  fi
}
