#!/usr/bin/env bash
# Tests for the release scripts, with throwaway keys and stand-ins for gh, the KDE wallet and the backup disk.
# No network, no secrets.
#   ANDROID_HOME=... [JAVA_HOME=...] run-tests.sh NEW_WORK_DIR
# The work directory is left behind, to look into a failure. A second run on the same computer waits for the first.
# shellcheck disable=SC2016 # stand-ins and test children expand these, not this script
# shellcheck disable=SC2015 # "A && B || C" is meant: C reports when either A or B fails
# shellcheck disable=SC2329 # some functions are there for the scripts under test to find, or to ignore
# shellcheck disable=SC2030,SC2031 # XDG_RUNTIME_DIR is changed for one command only, on purpose
set -uo pipefail
scripts="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$scripts/lib.sh"
. "$scripts/tests/common.sh"
EXPECTED_CASES=325

work="$1"
[ -n "$work" ] || die 'usage: run-tests.sh NEW_WORK_DIR'
take_turn "$TURN_FILE"
mkdir "$work" || exit 1
trap 'gpgconf --homedir "$work" --kill all >/dev/null 2>&1' EXIT
export TMPDIR="$work/tmp"
export XDG_RUNTIME_DIR="$work/run" XDG_CONFIG_HOME="$work/config"
mkdir "$TMPDIR" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$work/bin" "$work/tools" "$work/releases"
export RUNNER_TEMP="$TMPDIR" # as in the workflow
# Part of the command line of every stand-in that never ends by itself, so that looking for one that was left running
# finds those of this run only, whatever else runs on this machine.
run_id="$(od -An -N8 -tu8 /dev/urandom | tr -d ' ')"
[[ "$run_id" =~ ^[0-9]+$ ]] || die 'cannot make a number for this run'
export FAKE_RUN_ID="$run_id"

real_tools="$(dirname "$(build_tool apksigner)")" || exit 1
real_keytool="$(command -v keytool)" || die 'keytool not found; set JAVA_HOME'
PATH="$(dirname "$real_keytool"):$PATH"
unset JAVA_HOME GITHUB_ACTIONS

# Every argument list the scripts hand to a tool is logged, and on request its environment too, to prove no
# password is in either.
real_gpg="$(command -v gpg)" || die 'gpg not found'
build_tools="$work/android/build-tools/$BUILD_TOOLS_VERSION"
mkdir -p "$build_tools"
ln -s "$ANDROID_HOME/platforms" "$work/android/platforms"
for tool in apksigner aapt2 zipalign keytool gpg; do
  real="$real_tools/$tool" double="$build_tools/$tool"
  case "$tool" in
    keytool) real="$real_keytool" double="$work/tools/$tool" ;;
    gpg) real="$real_gpg" double="$work/tools/$tool" ;;
  esac
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s $*" >>"%s"\n[ -z "${ENV_LOG:-}" ] || env >>"$ENV_LOG"\nexec "%s" "$@"\n' "$tool" "$work/argv.log" "$real" >"$double"
  chmod +x "$double"
done
export ANDROID_HOME="$work/android"

# Stand-in for gh: releases come from $work/releases, secrets and rules go to $work/gh.
mkdir "$work/gh"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo "gh $*" >>"$FAKE_GH/../argv.log"
echo "${GH_HOST:-the default host} $*" >>"$FAKE_GH/hosts"
[ ! -e "$FAKE_GH/fail" ] || exit 1
case "$1 $2" in
  'api --paginate')
    case "$3" in
      repos/o/r/releases\?*) cat "$FAKE_GH/tags" ;;
      repos/o/r/environments\?*) [ ! -e "$FAKE_GH/environment" ] || echo release ;;
      repos/o/r/environments/release/variables\?*) cat "$FAKE_GH/variable" 2>/dev/null || true ;;
      repos/o/r/environments/release/secrets\?*) (cd "$FAKE_GH" && find . -name 'secret-*' | sed 's|^./secret-||') ;;
      *) exit 1 ;;
    esac
    ;;
  'release download')
    while [ $# -gt 0 ]; do
      case "$1" in -p) name="$2" ;; -O) out="$2" ;; esac
      shift
    done
    cp "$FAKE_GH/../releases/$name" "$out"
    ;;
  'api -X')
    case "$3" in
      PUT) cat >"$FAKE_GH/environment" ;;
      POST) echo 'tag android-tv-v*' >>"$FAKE_GH/rules" ;;
    esac
    ;;
  'variable set')
    [ "$3 $4 $5 $8" = 'RELEASE_NEW_CERT_SHA256 --env release --body' ] || exit 1
    echo "$9" >"$FAKE_GH/variable"
    ;;
  'secret set')
    [ ! -e "$FAKE_GH/no-$3" ] || exit 1
    # timing: allow -- stands in for a request that is still running; the test ends it from outside
    [ ! -e "$FAKE_GH/hang-$3" ] || { echo "hanging" >"$FAKE_GH/hanging"; exec sleep "98768.$FAKE_RUN_ID"; }
    cat >"$FAKE_GH/secret-$3"
    ;;
  api\ *) cat "$FAKE_GH/rules" 2>/dev/null || true ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$work/bin/gh"
export FAKE_GH="$work/gh"
empty_github() { rm -f "$FAKE_GH"/secret-* "$FAKE_GH/rules" "$FAKE_GH/environment" "$FAKE_GH/variable"; }
# with_other_host COMMAND...: with a GH_HOST left over from somewhere else.
with_other_host() {
  : >"$FAKE_GH/hosts"
  GH_HOST=elsewhere.example "$@"
}
# only_github COUNT PATTERN: that many of the calls since then match PATTERN, and every call went to github.com.
only_github() {
  cat "$FAKE_GH/hosts"
  [ "$(command grep -c -- "$2" "$FAKE_GH/hosts")" -eq "$1" ] && ! command grep -qv '^github\.com ' "$FAKE_GH/hosts"
}

# Stand-ins for the KDE wallet, with the real tools' habits: kwallet-query prints errors on stdout, cannot create an
# entry, and opens a window when the wallet is locked (recorded here as "prompted"). The wallet is a folder.
export FAKE_WALLET="$work/wallet"
mkdir "$FAKE_WALLET"
cat >"$work/bin/busctl" <<'STUB'
#!/usr/bin/env bash
echo "busctl $*" >>"$FAKE_WALLET/../argv.log"
[ -z "${ENV_LOG:-}" ] || env >>"$ENV_LOG"
[ ! -e "$FAKE_WALLET/absent" ] || exit 1
case "$*" in
  '--user --auto-start=no get-property org.freedesktop.secrets /org/freedesktop/secrets/collection/kdewallet org.freedesktop.Secret.Collection Locked')
    if [ -e "$FAKE_WALLET/locked" ]; then echo 'b true'; else echo 'b false'; fi ;;
  *' keyDoesNotExist sss kdewallet Passwords abs-app-release-key-backup')
    if [ -e "$FAKE_WALLET/entry" ]; then echo 'b false'; else echo 'b true'; fi ;;
  *' open sxs kdewallet 0 abs-app-release') echo 'i 7' ;;
  *' writePassword issss 7 Passwords abs-app-release-key-backup placeholder abs-app-release')
    printf placeholder >"$FAKE_WALLET/entry"; echo 'i 0' ;;
  *) exit 1 ;;
esac
STUB
cat >"$work/bin/kwallet-query" <<'STUB'
#!/usr/bin/env bash
echo "kwallet-query $*" >>"$FAKE_WALLET/../argv.log"
[ -z "${ENV_LOG:-}" ] || env >>"$ENV_LOG"
if [ -e "$FAKE_WALLET/locked" ]; then touch "$FAKE_WALLET/prompted"; echo 'Failed to open wallet'; exit 2; fi
case "$*" in
  '-f Passwords -r abs-app-release-key-backup kdewallet')
    if [ ! -e "$FAKE_WALLET/entry" ] || [ -e "$FAKE_WALLET/unreadable" ]; then echo 'Failed to read entry'; exit 4; fi
    cat "$FAKE_WALLET/entry"; echo ;;
  '-f Passwords -w abs-app-release-key-backup kdewallet')
    if [ -e "$FAKE_WALLET/entry" ]; then cat >"$FAKE_WALLET/entry"; fi ;;
  *) exit 1 ;;
esac
STUB
# shellcheck disable=SC2016
# A made-up kernel view. By default there is a swap file, and this session may not use it.
kernel="$work/root"
groups="$kernel/sys/fs/cgroup" btrfs="$kernel/sys/fs/btrfs"
mkdir -p "$kernel/proc/self" "$groups/user.slice/session.scope" "$btrfs/uuid-system/devices" \
  "$btrfs/uuid-backup/devices" "$btrfs/uuid-spanned/devices"
echo '0::/user.slice/session.scope' >"$kernel/proc/self/cgroup"
touch "$btrfs/uuid-system/devices/fakea2" "$btrfs/uuid-backup/devices/fakeb1" "$btrfs/uuid-spanned/devices"/fake{b2,a4}
# swap_is on|off|unknown OUTER_LIMIT SESSION_LIMIT
swap_is() {
  printf 'Filename\tType\tSize\tUsed\tPriority\n' >"$kernel/proc/swaps"
  case "$1" in
    on) printf '/swapfile file 100 50 -1\n' >>"$kernel/proc/swaps" ;;
    unknown) rm "$kernel/proc/swaps" ;;
  esac
  echo "$2" >"$groups/user.slice/memory.swap.max"
  echo "$3" >"$groups/user.slice/session.scope/memory.swap.max"
}
swap_is on max 0
copy_scripts "$scripts" "$work/release" "$kernel"
here="$work/release"
# systemd-run gives its command a session that may not swap, unless told not to.
cat >"$work/bin/systemd-run" <<'STUB'
#!/usr/bin/env bash
echo "systemd-run $*" >>"$FAKE_WALLET/../argv.log"
[ "$1 $2" = '--user --scope' ] && [[ " $* " == *' -p MemorySwapMax=0 -- '* ]] || exit 1
[ ! -e "$FAKE_WALLET/../scope-fails" ] || { echo 'Failed to start transient scope unit' >&2; exit 1; }
[ -e "$FAKE_WALLET/../no-scope" ] || echo 0 >"$FAKE_WALLET/../root/sys/fs/cgroup/user.slice/session.scope/memory.swap.max"
while [ "$1" != -- ]; do shift; done
shift
exec "$@"
STUB

# The system is on drive /dev/fakea. The backup drive is $work/disk, mounted while $work/disk/mounted exists; that
# file says which device, kind and file system are behind it. Only $XDG_RUNTIME_DIR and $work/keys are in memory.
cat >"$work/bin/findmnt" <<'STUB'
#!/usr/bin/env bash
disk="$FAKE_WALLET/../disk"
[ "$1 $2 $3 $4 $5 $6" = '-n -r -v -o SOURCE,FSTYPE,UUID -T' ] || exit 1
if [ "$7" = "$(realpath "$disk/../home")" ] && [ -e "$disk/../home-drive" ]; then cat "$disk/../home-drive"
elif [[ "$7/" == "$(realpath "$disk")"/* ]] && [ -e "$disk/mounted" ]; then cat "$disk/mounted"; else echo '/dev/fakea2 btrfs uuid-system'; fi
STUB
cat >"$work/bin/lsblk" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  '-s -n -l -p -o NAME,TYPE /dev/fakea'[234]) printf '%s part\n/dev/fakea disk\n' "$7" ;;
  '-s -n -l -p -o NAME,TYPE /dev/fakeb'[12]) printf '%s part\n/dev/fakeb disk\n' "$7" ;;
  '-s -n -l -p -o NAME,TYPE /dev/loop9') echo '/dev/loop9 loop' ;;
  '-s -n -l -p -o NAME,TYPE /dev/'@(zram1|ram1|nbd1)) echo "$7 disk" ;;
  '-s -n -l -p -o NAME,TYPE /dev/mapper/vault') printf '/dev/mapper/vault crypt\n/dev/nbd1p1 part\n/dev/nbd1 disk\n' ;;
  *) exit 1 ;;
esac
STUB
sed -i '2i shopt -s extglob' "$work/bin/lsblk"
printf '#!/usr/bin/env bash\nif [ "$1 $2 $3" = "-f -c %%T" ] && [[ "$4/" == "%s"/* || "$4/" == "%s"/@(keys|other-keys)/* ]]; then echo tmpfs; else exec "%s" "$@"; fi\n' \
  "$XDG_RUNTIME_DIR" "$work" "$(command -v stat)" >"$work/bin/stat"
# sync fails for the files and folders named in $work/sync-fails; while $work/sync-protects exists, such a folder is
# read-only from then on, as on a drive that gives up.
cat >"$work/bin/sync" <<'STUB'
#!/usr/bin/env bash
echo "sync $*" >>"$FAKE_WALLET/../argv.log"
[ $# -eq 2 ] && { [ "$1" = -d ] || [ "$1" = -f ]; } && [ -e "$2" ] || exit 1
if [ -e "$FAKE_WALLET/../sync-fails" ] && [[ "$2" == $(cat "$FAKE_WALLET/../sync-fails") ]]; then
  [ ! -e "$FAKE_WALLET/../sync-protects" ] || chmod a-w "$2"
  echo "error syncing '$2': Input/output error" >&2
  exit 1
fi
STUB
chmod +x "$work/bin/sync"
# The account's home folder is $work/home, whatever HOME says.
mkdir -p "$work/home/.config"
cat >"$work/bin/getent" <<'STUB'
#!/usr/bin/env bash
[ "$*" = "passwd $(id -u)" ] || exit 1
work="$FAKE_WALLET/.."
if [ ! -e "$work/account-home" ]; then echo "user:x:1:1::$(realpath "$work/home"):/bin/bash"; exit; fi
while IFS= read -r home; do echo "user:x:1:1::$home:/bin/bash"; done <"$work/account-home"
STUB
chmod +x "$work/bin/getent" "$work/bin/busctl" "$work/bin/kwallet-query" "$work/bin/findmnt" "$work/bin/lsblk" "$work/bin/stat" "$work/bin/systemd-run"
PATH="$work/tools:$work/bin:$PATH"
for tool in gh busctl kwallet-query findmnt getent lsblk stat sync systemd-run; do
  [ "$(command -v "$tool")" = "$work/bin/$tool" ] || die "the tests would use the real $tool"
done

passed=0 failed=0
ok() {
  passed=$((passed + 1))
  echo "ok    $1"
}
bad() {
  failed=$((failed + 1))
  echo "FAIL  $1"
  sed 's/^/      /' "$work/output"
}
# accepts NAME COMMAND...: the command must succeed.
accepts() {
  local name="$1"
  shift
  if "$@" >"$work/output" 2>&1; then ok "$name"; else bad "$name"; fi
}
# refuses NAME MESSAGE COMMAND...: the command must fail, and say why.
refuses() {
  local name="$1" message="$2"
  shift 2
  if "$@" >"$work/output" 2>&1; then
    echo '(it succeeded)' >>"$work/output"
    bad "$name"
  elif command grep -qF -- "$message" "$work/output"; then
    ok "$name"
  else
    echo "(expected: $message)" >>"$work/output"
    bad "$name"
  fi
}

# none_running PATTERN: no process has a command line that matches. It shows the ones that do.
none_running() {
  pgrep -af -- "$1"
  [ $? -eq 1 ] # 0 means it found one; anything above 1 means it could not look
}
# gone NUMBER: this run's stand-in with that number is not running.
gone() { none_running "sleep $1\.$run_id\$"; }

echo '== the copy these tests run'
accepts 'the scripts take nothing that only tests set' test -z "$(command grep -nE 'TEST|FAKE|ANDROID_BUILD_TOOLS' "$scripts"/*.sh)"
for change in "s/^KERNEL_ROOT=''\$/KERNEL_ROOT=\"\${SOMETHING:-}\"/" "/^KERNEL_ROOT=''\$/d" "s/^KERNEL_ROOT=''\$/&\n&/"; do
  cp -r "$scripts" "$work/changed"
  sed -i "$change" "$work/changed/lib.sh"
  try_copy() { (copy_scripts "$work/changed" "$work/changed-copy" "$kernel"); }
  refuses "no copy when the scripts have: $change" 'exactly once' try_copy
  find "$work/changed" -delete
done
occupied_copy() { (mkdir "$work/occupied" && copy_scripts "$scripts" "$work/occupied" "$kernel"); }
refuses 'no copy into a folder that is already there' 'the copied lib.sh differs' occupied_copy
double_copy() {
  (
    cp() { command cp "$@" && echo '# changed on the way' >>"$work/double/verify-apk.sh"; }
    copy_scripts "$scripts" "$work/double" "$kernel"
  )
}
refuses 'no copy that differs elsewhere' 'the copy differs from the scripts in another file' double_copy

workflow="$scripts/../../.github/workflows/release.yml"
accepts 'a waiting release run is never dropped for a newer run' test "$(sed -n '/^concurrency:/,/^$/p' "$workflow" | command grep -c '^  queue: max$')" -eq 1
publish_compares() {
  sed -n '/^  publish:/,/^  dry-run-sign:/p' "$workflow" |
    command grep -oE 'release/check-previous-release\.sh|--certificates scripts/release/certificates\.env|gh release create' | paste -sd ' ' >"$work/publish-steps"
  cat "$work/publish-steps"
  [ "$(cat "$work/publish-steps")" = 'release/check-previous-release.sh --certificates scripts/release/certificates.env gh release create' ]
}
accepts 'publish compares with the last release again, before it publishes' publish_compares

echo '== what the calling shell left behind'
own_function() { bash -c 'mine() { echo kept; }; . "$0/lib.sh"; mine' "$here"; }
accepts 'a function a script made before lib.sh stays' own_function
clean_child() {
  local flags
  flags="$(env SHELLOPTS=xtrace:verbose bash -c 'set -euo pipefail; . "$0/lib.sh"; bash -c "echo \$-"' "$here")"
  echo "a child's options: $flags, normally: $(bash -c 'echo $-')"
  [ "$flags" = "$(bash -c 'echo $-')" ]
}
accepts 'other programs get neither the tracing nor our own strict options' clean_child
errors_still_show() { env BASH_XTRACEFD=2 bash -c '. "$0/lib.sh"; die "still here"' "$here"; }
refuses 'errors still show when tracing went to stderr' 'still here' errors_still_show
relative_call() { (cd "$work/release/.." && CDPATH="$work/release/.." release/with-signing-keys.sh); }
refuses 'starts by a relative path with CDPATH set' 'usage: with-signing-keys.sh' relative_call

echo '== keys'
old_cert="$("$here/throwaway-old-key.sh" "$work/old")" || die 'no throwaway key'
prepare=("$here/prepare-signing-keys.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password")
accepts 'creates the release key and history' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
cp "$work/output" "$work/prepare.output"
refuses 'never overwrites a key' 'already exists' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
refuses 'refuses an old key that did not sign the releases' 'did not sign' "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
refuses 'makes real keys only in memory' 'is not in memory' "${prepare[@]}" --out "$work/keys2"
real_cert="$(sed -n 's/^OLD_CERT_SHA256=//p' "$here/certificates.env")"
refuses 'also when the real certificate is named' 'is not in memory' "${prepare[@]}" --old-cert "$real_cert" --out "$work/keys2"
wrong_stat() {
  (
    stat() { echo tmpfs; }
    export -f stat
    "${prepare[@]}" --out "$work/keys2"
  )
}
refuses 'does not use an exported function in place of stat' 'is not in memory' wrong_stat
cp -r "$here" "$work/no-certificate"
sed -i 's/^OLD_CERT_SHA256=.*/OLD_CERT_SHA256=/' "$work/no-certificate/certificates.env"
refuses 'makes no key while the real certificate is not known' 'certificates.env: OLD_CERT_SHA256 is not' \
  "$work/no-certificate/prepare-signing-keys.sh" "${prepare[@]:1}" --old-cert "$old_cert" --out "$work/keys2"
refuses 'refuses a missing old keystore' 'missing or empty file' \
  "$here/prepare-signing-keys.sh" --old-keystore "$work/none" --old-password-file "$work/old/password" --out "$work/keys2"
accepts 'key files are private to the user' test -z "$(find "$work/keys" -perm /077)"
certs="$work/keys/certificates.env"
new_cert="$(sed -n 's/^NEW_CERT_SHA256=//p' "$certs")"
# A second, unrelated set.
other_old="$("$here/throwaway-old-key.sh" "$work/other")" || die 'no second throwaway key'
"$here/prepare-signing-keys.sh" --old-keystore "$work/other/debug.keystore" --old-password-file "$work/other/password" \
  --old-cert "$other_old" --out "$work/other-keys" >/dev/null || die 'no second key set'

swap_is on max max
unswapped='systemd-run --user --scope -p MemorySwapMax=0 -- bash'
refuses 'makes no real key while memory can be swapped to disk' "$unswapped" "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
swap_is unknown max max
refuses 'nor when it cannot tell' "$unswapped" "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
swap_is off max max
refuses 'without a swap file it goes on' 'did not sign' "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
swap_is on 0 max
refuses 'and with a limit on an outer group too' 'did not sign' "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
swap_is on max 0

echo '== version'
repo="$work/repo"
export GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_SYSTEM=/dev/null
git init -q -b main "$repo"
printf '# Changelog\n\n## [Unreleased]\n\n- later\n\n## [1.0.12] - 2026-12-30\n\n- twelve\n\n## [1.0.11]\n\n- eleven\n\n## [1.0.10]\n\n' >"$repo/CHANGELOG.md"
git -C "$repo" add CHANGELOG.md
git -C "$repo" -c user.name=t -c user.email=t@example.com commit -qm one
git -C "$repo" branch elsewhere
resolve() { "$here/resolve-version.sh" "$@" --repo "$repo" --branch main; }
accepts 'accepts a matching tag' resolve --tag android-tv-v1.0.12
accepts 'prints version, code and tag' test "$(paste -sd ' ' "$work/output")" = 'version=1.0.12 version_code=1000012 tag=android-tv-v1.0.12'
other_git_dir() { GIT_DIR="$work/none" GIT_WORK_TREE="$work" resolve --tag android-tv-v1.0.12; }
accepts 'judges the named repo, whatever GIT_DIR says' other_git_dir
refuses 'refuses a tag the changelog does not name' "newest version is '1.0.12'" resolve --tag android-tv-v1.0.13
for tag in v1.0.12 android-tv-v1.0 android-tv-v1.0.7-firetv-debug android-tv-v1.0.012 'android-tv-v1.0.12;id' android-tv-v; do
  refuses "refuses the tag '$tag'" 'is not' resolve --tag "$tag"
done
refuses 'refuses a third number over 999' '999 or less' resolve --tag android-tv-v1.0.1000
refuses 'refuses a first number over 2099' '1 to 2099' resolve --tag android-tv-v2100.0.0
refuses 'refuses a first number of 0' '1 to 2099' resolve --tag android-tv-v0.14.2
resolved_code() { "$here/resolve-version.sh" --dry-run "$1" --repo "$repo" | sed -n 's/^version_code=//p'; }
accepts '1.0.12 is above upstream 0.13.0 (117), and 1.1.0 above both it and upstream 0.14.2 (121)' \
  test "$(resolved_code 1.0.12) $(resolved_code 1.1.0)" = '1000012 1001000'
accepts 'a dry run needs no changelog entry' "$here/resolve-version.sh" --dry-run 1.0.13 --repo "$repo"
git -C "$repo" -c user.name=t -c user.email=t@example.com commit -q --allow-empty -m two
refuses 'refuses a commit that is not on the release branch' 'not on elsewhere' \
  "$here/resolve-version.sh" --tag android-tv-v1.0.12 --repo "$repo" --branch elsewhere

echo '== release notes'
accepts 'prints one section' "$here/release-notes.sh" "$repo/CHANGELOG.md" 1.0.12
accepts 'and nothing from its neighbors' test "$(tr -d '\n' <"$work/output")" = '- twelve'
refuses 'refuses an empty section' 'no text' "$here/release-notes.sh" "$repo/CHANGELOG.md" 1.0.10
refuses 'refuses a missing section' 'no text' "$here/release-notes.sh" "$repo/CHANGELOG.md" 9.9.9

echo '== signing'
make_apk "$work/raw.apk" 1000012 1.0.12
load_keys "$work/keys"
for name in RELEASE_OLD_KEYSTORE_B64 RELEASE_OLD_KEYSTORE_PASSWORD RELEASE_NEW_KEYSTORE_B64 RELEASE_NEW_KEYSTORE_PASSWORD RELEASE_LINEAGE_B64; do
  refuses "refuses without $name" "missing signing secret: $name" env "$name=" "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk"
done
refuses 'takes the secrets only on GitHub, not on a workstation' 'on a workstation use' \
  env -u RUNNER_TEMP "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk"
refuses 'refuses a damaged secret' 'not valid base64' env 'RELEASE_LINEAGE_B64=%%%' "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk"
refuses 'refuses a wrong password' 'could not sign' env RELEASE_NEW_KEYSTORE_PASSWORD=wrong-password "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk"
refuses 'refuses a history from other keys' 'could not sign' \
  env "RELEASE_LINEAGE_B64=$(base64 -w0 "$work/other-keys/lineage.bin")" "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk"
make_apk "$work/debuggable.apk" 1000012 1.0.12 "$PACKAGE_NAME" 'android:debuggable="true"'
refuses 'refuses to sign a debuggable APK' 'could not sign' "$here/sign-apk.sh" "$work/debuggable.apk" "$work/no.apk"
accepts 'signs with both keys' "$here/sign-apk.sh" "$work/raw.apk" "$work/good.apk"
signs_quietly() {
  ENV_LOG="$work/sign-env.log" "$here/sign-apk.sh" "$work/raw.apk" "$work/quiet.apk" && [ -s "$work/sign-env.log" ] &&
    ! command grep -q RELEASE_ "$work/sign-env.log"
}
accepts 'the signing tool does not inherit the secrets' signs_quietly
# absent PATTERN FILE...: true only when every file has content, was read, and does not hold PATTERN.
absent() {
  local pattern="$1" file status
  shift
  [ -n "$pattern" ] && [ $# -gt 0 ] || { echo 'nothing to compare'; return 1; }
  for file in "$@"; do
    [ -s "$file" ] || { echo "missing or empty: $file"; return 1; }
    status=0
    command grep -qF -- "$pattern" "$file" || status=$?
    case "$status" in
      1) ;; # read, and not there
      0) echo "found in $file"; return 1 ;;
      *) echo "cannot read $file"; return 1 ;;
    esac
  done
}
# no_secret_in FILE...: no password, and no piece of a key in base64.
no_secret_in() {
  local name secret
  for name in old.password new.password; do
    secret="$(cat "$work/keys/$name")" && absent "$secret" "$@" || { echo "checked for: $name"; return 1; }
  done
  for name in old.p12 new.p12; do
    secret="$(base64 -w0 "$work/keys/$name" | cut -c 200-260)" && absent "$secret" "$@" || { echo "checked for: $name"; return 1; }
  done
}
# traced_without_secret TRACE...: the first one shows that tracing was on at the start, and none holds a secret.
traced_without_secret() {
  command grep -qF 'set -euo pipefail' "$1" || { echo "no trace in $1"; return 1; }
  no_secret_in "$@"
}
echo 'nothing special' >"$work/clean"
: >"$work/empty"
cat "$work/clean" "$work/keys/new.password" >"$work/planted-password"
{ cat "$work/clean"; base64 -w0 "$work/keys/new.p12"; } >"$work/planted-key"
mkdir -p "$work/blank/keys"
touch "$work/blank/keys"/{old,new}.{p12,password}
secrets_from() { (work="$1"; no_secret_in "$2"); }
accepts 'the secrecy check accepts a file without secrets' no_secret_in "$work/clean"
refuses 'and refuses one with a password' 'checked for: new.password' no_secret_in "$work/clean" "$work/planted-password"
refuses 'and one with a piece of a key' 'checked for: new.p12' no_secret_in "$work/clean" "$work/planted-key"
refuses 'and a missing file' 'missing or empty' no_secret_in "$work/clean" "$work/none"
refuses 'and an empty file' 'missing or empty' no_secret_in "$work/clean" "$work/empty"
refuses 'and one it cannot read, here a folder' 'cannot read' no_secret_in "$work/clean" "$work/blank"
refuses 'and no file at all' 'nothing to compare' no_secret_in
refuses 'and stops when it cannot read the secrets' 'checked for: old.password' secrets_from "$work/none" "$work/clean"
refuses 'or when they are empty' 'nothing to compare' secrets_from "$work/blank" "$work/clean"
traced_sign() { env SHELLOPTS=xtrace "$here/sign-apk.sh" "$work/raw.apk" "$work/traced.apk"; }
accepts 'signs while the calling shell exports its tracing' traced_sign
cp "$work/output" "$work/trace-1" || die 'cannot keep the trace'
accepts 'and prints no password and no key' traced_without_secret "$work/trace-1"
accepts 'signs under bash -x' bash -x "$here/sign-apk.sh" "$work/raw.apk" "$work/traced.apk"
cp "$work/output" "$work/trace-2" || die 'cannot keep the trace'
accepts 'and prints no password and no key then' traced_without_secret "$work/trace-2"
java_options() {
  JAVA_TOOL_OPTIONS=-Dleft=over ENV_LOG="$work/java-env.log" "$here/sign-apk.sh" "$work/raw.apk" "$work/traced.apk" &&
    [ -s "$work/java-env.log" ] && ! command grep -q 'left=over' "$work/java-env.log"
}
accepts 'left-over Java options do not reach the signing tool' java_options
signs_from_folder() {
  env -u RELEASE_OLD_KEYSTORE_B64 -u RELEASE_OLD_KEYSTORE_PASSWORD -u RELEASE_NEW_KEYSTORE_B64 -u RELEASE_NEW_KEYSTORE_PASSWORD \
    -u RELEASE_LINEAGE_B64 "$here/sign-apk.sh" "$work/raw.apk" "$work/folder.apk" "$work/keys" &&
    "$here/verify-apk.sh" "$work/folder.apk" 1.0.12 "$certs" && [ -s "$work/keys/old.p12" ]
}
accepts 'signs from a key folder too, and keeps the folder' signs_from_folder
swap_is on max max
refuses 'does not sign from a key folder that can be swapped to disk' "$unswapped" "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk" "$work/keys"
swap_is on max 0
mkdir "$work/plain"
cp "$work/keys"/* "$work/plain/"
refuses 'nor from one on a disk' 'is not in memory' "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk" "$work/plain"
rm "$work/plain"/*
accepts 'leaves no key files behind' test -z "$(find "$TMPDIR" -name 'signing.*')"

echo '== verifying'
printf 'OLD_CERT_SHA256=%s\nNEW_CERT_SHA256=\n' "$old_cert" >"$work/unpinned.env"
verify() { "$here/verify-apk.sh" "$1" "${2:-1.0.12}" "${3:-$certs}"; }
accepts 'accepts the signed APK' verify "$work/good.apk"
command grep 'signer on' "$work/output"
sign_plain "$work/raw.apk" "$work/old-only.apk" "$work/keys" old
refuses 'refuses an APK signed with only the old key' 'API level 33 (new key)' verify "$work/old-only.apk"
sign_plain "$work/raw.apk" "$work/new-only.apk" "$work/keys" new
refuses 'refuses an APK signed with only the new key' 'API level 24 (old key)' verify "$work/new-only.apk"
"$real_tools/apksigner" sign --in "$work/raw.apk" --out "$work/early.apk" --lineage "$work/keys/lineage.bin" --rotation-min-sdk-version 28 \
  --ks "$work/keys/old.p12" --ks-pass "file:$work/keys/old.password" \
  --next-signer --ks "$work/keys/new.p12" --ks-pass "file:$work/keys/new.password" 2>/dev/null || die 'cannot make early.apk'
refuses 'refuses the new key on Android 9 to 12L' 'API level 28 (old key)' verify "$work/early.apk"
"$real_tools/apksigner" lineage --in "$work/keys/lineage.bin" --out "$work/rollback.bin" \
  --signer --ks "$work/keys/old.p12" --ks-pass "file:$work/keys/old.password" --set-rollback true 2>/dev/null || die 'cannot make rollback.bin'
RELEASE_LINEAGE_B64="$(base64 -w0 "$work/rollback.bin")" "$here/sign-apk.sh" "$work/raw.apk" "$work/rollback.apk" >/dev/null || die 'cannot make rollback.apk'
refuses 'refuses a history that lets the old key return' 'lets the old key replace' verify "$work/rollback.apk"
refuses 'refuses an unsigned APK' 'does not verify' verify "$work/raw.apk"
refuses 'refuses another version' "expected '1.0.13'" verify "$work/good.apk" 1.0.13
refuses 'refuses other certificates' 'API level 24 (old key)' verify "$work/good.apk" 1.0.12 "$work/other-keys/certificates.env"
refuses 'refuses while no release key is pinned' 'NEW_CERT_SHA256 is not set' verify "$work/good.apk" 1.0.12 "$work/unpinned.env"
for min in 33 37; do
  MIN_SDK=$min make_apk "$work/min-$min.apk" 1000012 1.0.12
  "$real_tools/apksigner" sign --in "$work/min-$min.apk" --out "$work/min-$min-signed.apk" --v2-signing-enabled false \
    --lineage "$work/keys/lineage.bin" --ks "$work/keys/old.p12" --ks-pass "file:$work/keys/old.password" \
    --next-signer --ks "$work/keys/new.p12" --ks-pass "file:$work/keys/new.password" 2>/dev/null || die "cannot sign min-$min.apk"
  refuses "refuses an APK for API $min and up, where the old key would go unchecked" "minSdkVersion $min" verify "$work/min-$min-signed.apk"
done
make_apk "$work/other-package.apk" 1000012 1.0.12 com.example.other
"$here/sign-apk.sh" "$work/other-package.apk" "$work/other-package-signed.apk" >/dev/null || die 'cannot sign other-package'
refuses 'refuses another package name' 'package name' verify "$work/other-package-signed.apk"

echo '== previous release'
# publish VERSION VERSION_CODE KEY_DIR: the release list and an APK signed with that set's old key.
publish() {
  make_apk "$work/previous.apk" "$2" 0.13.0-beta
  sign_plain "$work/previous.apk" "$work/releases/abs-android-tv-release-$1.apk" "$3" old
  printf 'android-tv-v1.0.7-firetv-debug\nandroid-tv-v1.0.9\nandroid-tv-v%s\nandroid-tv-v1.0\n' "$1" >"$FAKE_GH/tags"
}
previous() { "$here/check-previous-release.sh" --slug o/r --work "$work/dl" --version "$1" --certificates "$certs"; }
publish 1.0.11 117 "$work/keys"
accepts 'accepts a higher version' previous 1.0.12
accepts 'also with another GH_HOST left over' with_other_host previous 1.0.12
accepts 'but it asks github.com for the list and the APK' only_github 2 ' \(api --paginate\|release download\) '
refuses 'refuses a published version' 'already published' previous 1.0.11
refuses 'refuses a lower version, though its versionCode is higher' 'lower than the last release' previous 1.0.10
publish 1.0.11 1000012 "$work/keys"
refuses 'refuses a versionCode that does not rise' 'is not higher than' previous 1.0.12
publish 1.0.11 117 "$work/other-keys"
refuses 'refuses when the last release has an unknown signer' 'not a pinned certificate' previous 1.0.12
cp "$work/good.apk" "$work/releases/abs-android-tv-release-1.0.12.apk"
echo android-tv-v1.0.12 >"$FAKE_GH/tags"
accepts 'accepts a last release that already has both keys' previous 1.0.13
accepts 'accepts 1.1.0 after 1.0.12' previous 1.1.0
MIN_SDK=37 publish 1.0.11 117 "$work/other-keys"
refuses 'refuses a last release whose signers it cannot check' 'minSdkVersion 37' previous 1.0.12
: >"$FAKE_GH/tags"
refuses 'refuses an empty release list' 'found no published' previous 1.0.12
touch "$FAKE_GH/fail"
refuses 'refuses when GitHub does not answer' 'cannot list' previous 1.0.12
rm "$FAKE_GH/fail"

echo '== backup and GitHub secrets'
# Drop what the signing tests exported, so the environment check below sees only what the scripts do.
unset "${!RELEASE_@}"
secrets() { "$here/set-github-secrets.sh" --dir "$work/keys" --slug o/r; }
disk="$work/disk" entry="$FAKE_WALLET/entry"
file="$disk/local/abs-app-signing/release-keys.tar.gpg"
mkdir "$disk"
backup() { ENV_LOG="$work/backup-env.log" "$here/backup-signing-keys.sh" --dir "$work/keys" --out "${1:-$file}"; }
check() { ENV_LOG="$work/backup-env.log" "$here/check-signing-backup.sh" --file "$file" --certificates "${1:-$certs}"; }
refuses 'sets no secret before a backup exists' 'back the keys up first' secrets
refuses 'refuses when the backup drive is not mounted' 'same drive as the system' backup
drive_is() { echo "$1" >"$disk/mounted"; }
drive_is '/dev/fakea2 btrfs uuid-system'
refuses 'refuses a folder of the system drive mounted elsewhere' 'same drive as the system' backup
drive_is '/dev/fakea3 ext4 uuid-other'
refuses 'refuses another partition of the system drive' 'same drive as the system' backup
drive_is '/dev/fakeb2 btrfs uuid-spanned'
refuses 'refuses a file system that also uses the system drive' 'same drive as the system' backup
drive_is 'nas:/share nfs4'
refuses 'refuses a network folder, whose drive it cannot see' 'cannot tell which drive' backup
drive_is '/dev/loop9 ext4 uuid-loop'
refuses 'refuses a disk image, whose drive it cannot see' 'cannot tell which drive' backup
drive_is '/dev/fakeb1 btrfs'
refuses 'refuses btrfs without an ID, which may use more drives' 'cannot tell which drive' backup
drive_is '/dev/fakeb1 btrfs uuid-unlisted'
refuses 'refuses btrfs whose drives the kernel does not list' 'cannot tell which drive' backup
for device in zram1 ram1 nbd1 mapper/vault; do
  drive_is "/dev/$device ext4 uuid-virtual"
  refuses "refuses /dev/$device, which is no physical drive" 'cannot tell which drive' backup
done
drive_is '/dev/fakeb1 btrfs uuid-backup'
touch "$work/a-file"
for wrong in '' "$work/no-such-folder" "$work/a-file" "$work/home"$'\n'"$work/home"; do
  printf '%s\n' "$wrong" >"$work/account-home"
  refuses "stops when the account's home folder is '${wrong//$'\n'/ and }'" 'cannot tell which home folder' backup "$disk/wrong-home.tar.gpg"
  rm -f "$disk/wrong-home.tar.gpg" "$entry"
done
rm "$work/account-home"
echo '/dev/fakeb1 btrfs uuid-backup' >"$work/home-drive"
wrong_home() { HOME=/ backup; }
refuses 'refuses the drive of the home folder, whatever HOME says' 'same drive as the system' wrong_home
rm "$work/home-drive"
refuses 'refuses a backup on the system disk' 'same drive as the system' backup "$work/keys.tar.gpg"
refuses 'refuses a relative path' 'full path' backup keys.tar.gpg
refuses 'needs to be told where the backup goes' '--out are required' "$here/backup-signing-keys.sh" --dir "$work/keys"
touch "$FAKE_WALLET/locked"
refuses 'stops when the wallet is locked' 'is locked' backup
rm "$FAKE_WALLET/locked"
touch "$FAKE_WALLET/absent"
refuses 'stops when there is no wallet service' 'cannot reach the KDE wallet' backup
rm "$FAKE_WALLET/absent"
printf '[Wallet]\nPrompt on Open=true\n' >"$XDG_CONFIG_HOME/kwalletrc"
refuses 'stops when the wallet would ask on the screen' 'would open a window' backup
mv "$XDG_CONFIG_HOME/kwalletrc" "$work/home/.config/kwalletrc"
refuses 'also when only the account has that setting, not this shell' 'would open a window' backup
rm "$work/home/.config/kwalletrc"
echo 'something else' >"$entry"
refuses 'leaves a foreign wallet entry alone' 'does not hold a backup password' backup
accepts 'and does not change it' test "$(cat "$entry")" = 'something else'
touch "$FAKE_WALLET/unreadable"
refuses 'does not replace an entry it cannot read' 'cannot read the wallet entry' backup
rm "$FAKE_WALLET/unreadable"
# without_memory COMMAND...: refused before the wallet or gpg is used at all.
: >"$work/argv.log.saved"
without_memory() {
  cat "$work/argv.log" >>"$work/argv.log.saved"
  : >"$work/argv.log"
  "$@"
}
untouched() { ! command grep -qE '^(gpg|kwallet-query|busctl)' "$work/argv.log"; }
no_runtime() { (unset XDG_RUNTIME_DIR; without_memory "$@"); }
plain_runtime() { (export XDG_RUNTIME_DIR="$work/plain"; without_memory "$@"); }
refuses 'the backup needs a memory folder' 'XDG_RUNTIME_DIR is not set' no_runtime backup
accepts 'and stops before the wallet and gpg' untouched
can_swap() { swap_is on max max; without_memory "$@"; }
refuses 'the backup stops while memory can be swapped to disk' "$unswapped" can_swap backup
accepts 'and stops before the wallet and gpg then' untouched
swap_is on max 0
refuses 'the backup refuses a memory folder that is on a disk' 'is not in memory' plain_runtime backup
accepts 'and stops before the wallet and gpg too' untouched
accepts 'none of these wrote a backup' test ! -e "$disk/local"
rm "$entry"
nothing_kept() { test -z "$(find "$disk" -name '*.gpg*')" && [ ! -e "$work/keys/backup-verified" ]; }
for lost in '*.partial' '*.certificates.env' "$disk/local/abs-app-signing"; do
  echo "$lost" >"$work/sync-fails"
  refuses "refuses when the drive does not confirm ${lost##*/}" 'the drive did not confirm the backup' backup
  accepts 'and keeps nothing that looks like a backup' nothing_kept
  find "$disk/local" -delete
  rm -f "$work/keys/backup-verified" "$entry"
done
rm "$work/sync-fails"
accepts 'makes a password and writes a backup' backup
cp "$work/output" "$work/backup.output"
flushed_first() {
  command grep -nE '^(sync|gpg .*--decrypt)' "$work/argv.log" | tail -n 4 | cut -d ' ' -f 1-3 | sed 's/^[0-9]*://' >"$work/order"
  cat "$work/order"
  [ "$(sed -n 1p "$work/order")" = "sync -d $file.partial" ] && command grep -q '^gpg ' <(sed -n 2p "$work/order") &&
    [ "$(sed -n 3p "$work/order")" = "sync -d $file.certificates.env" ] && [ "$(sed -n 4p "$work/order")" = "sync -f $(dirname "$file")" ]
}
accepts 'flushes the file, opens it again, then flushes its folder' flushed_first
accepts 'and keeps the certificates beside it' cmp "$certs" "$file.certificates.env"
cp "$entry" "$work/backup.password"
traced_backup() {
  env SHELLOPTS=xtrace BASH_XTRACEFD=9 "$here/backup-signing-keys.sh" --dir "$work/keys" --out "$disk/local/traced.tar.gpg" 9>"$work/trace-file"
}
accepts 'backs up while the calling shell exports its tracing' traced_backup
cp "$work/output" "$work/trace-3" || die 'cannot keep the trace'
# Here the backup's password counts too, so the wallet must have one.
no_backup_secret_in() {
  local secret
  secret="$(cat "$entry")" && absent "$secret" "$@" || { echo 'checked for: the backup password'; return 1; }
  traced_without_secret "$@"
}
accepts 'and prints no password and no key, nor into the trace file' no_backup_secret_in "$work/trace-file" "$work/trace-3"
cat "$work/trace-file" "$entry" >"$work/planted-entry"
refuses 'and the check would find the backup password' 'checked for: the backup password' no_backup_secret_in "$work/planted-entry"
accepts 'checks a backup under bash -x' bash -x "$here/check-signing-backup.sh" --file "$file" --certificates "$certs"
cp "$work/output" "$work/trace-4" || die 'cannot keep the trace'
accepts 'and prints no password and no key even then' no_backup_secret_in "$work/trace-4"
tar_options() { TAR_OPTIONS="-f $work/leak.tar" backup "$disk/local/tar.tar.gpg"; }
accepts 'backs up with TAR_OPTIONS left over' tar_options
accepts 'and tar writes no unencrypted file' test ! -e "$work/leak.tar"
echo "echo started >>'$work/started'" >"$work/startup"
startup_file() { BASH_ENV="$work/startup" backup "$disk/local/startup.tar.gpg"; }
accepts 'backs up with BASH_ENV left over' startup_file
accepts 'and passes it on to no other program' test "$(wc -l <"$work/started")" -eq 1
accepts 'the password is 64 random characters' command grep -qE '^[0-9a-f]{64}$' "$entry"
refuses 'never overwrites a backup' 'never overwritten' backup
accepts 'the check opens the backup and finds both keys' check
cp "$work/output" "$work/check.output"
refuses 'the check needs a memory folder' 'XDG_RUNTIME_DIR is not set' no_runtime check
accepts 'and opens nothing' untouched
refuses 'the check refuses a memory folder that is on a disk' 'is not in memory' plain_runtime check
accepts 'and opens nothing either' untouched
accepts 'the check starts its own session when memory can be swapped' can_swap check
accepts 'with swapping turned off' command grep -q '^systemd-run --user --scope .*-p MemorySwapMax=0 -- .*check-signing-backup.sh' "$work/argv.log"
touch "$work/no-scope"
refuses 'and stops when that does not help' 'did not turn swapping off' can_swap check
accepts 'without opening anything' untouched
rm "$work/no-scope"
swap_is on max 0
touch "$FAKE_WALLET/locked"
refuses 'the check stops when the wallet is locked' 'is locked' check
rm "$FAKE_WALLET/locked"
refuses 'the check refuses other certificates' "the old key's certificate is" check "$work/other-keys/certificates.env"
refuses 'the check needs a pinned release key' 'NEW_CERT_SHA256 is not set' check "$work/unpinned.env"
tr '0-9a-f' '1-9a-f0' <"$work/backup.password" >"$entry"
refuses 'the check refuses a wrong password' 'does not open' check
cp "$work/backup.password" "$entry"
cp "$file" "$work/good.gpg"
head -c 3000 "$work/good.gpg" >"$file"
refuses 'the check refuses a damaged backup' 'does not open' check
cp "$work/good.gpg" "$file"
printf placeholder >"$entry"
accepts 'finishes a password that was interrupted' backup "$disk/second.tar.gpg"
cp "$work/backup.password" "$entry"
accepts 'a later backup' backup "$disk/third.tar.gpg"
accepts 'keeps the same password' cmp "$entry" "$work/backup.password"
again="$XDG_RUNTIME_DIR/again"
restore() { ENV_LOG="$work/backup-env.log" "$here/restore-signing-keys.sh" --file "$file" --out "${1:-$again}" --certificates "$certs"; }
touch "$FAKE_WALLET/locked"
refuses 'restoring stops when the wallet is locked' 'is locked' restore
rm "$FAKE_WALLET/locked"
touch "$FAKE_WALLET/absent"
refuses 'restoring stops when there is no wallet service' 'cannot reach the KDE wallet' restore
rm "$FAKE_WALLET/absent"
refuses 'restores only to memory' 'is not in memory' without_memory restore "$work/again"
accepts 'and opens nothing for it' untouched
head -c 3000 "$work/good.gpg" >"$file"
refuses 'does not restore a damaged backup' 'does not open' restore
cp "$work/good.gpg" "$file"
accepts 'a failed restore leaves nothing' test ! -e "$again" -a ! -e "$work/again"
accepts 'restores the keys' restore
cp "$work/output" "$work/restore.output"
same_keys() { local name; for name in "${KEY_FILES[@]}"; do cmp "$work/keys/$name" "$again/$name" || return 1; done; }
accepts 'and they are the same' same_keys
accepts 'restored keys are private to the user' test -z "$(find "$again" -perm /077)"
refuses 'never restores over a folder' 'already exists' restore
refuses 'restores nothing while memory can be swapped to disk' "$unswapped" can_swap restore "$XDG_RUNTIME_DIR/again2"
accepts 'and opens nothing then' untouched
refuses 'reads no key for GitHub then either' "$unswapped" "$here/set-github-secrets.sh" --dir "$again" --slug o/r
swap_is on max 0
accepts 'GitHub can get its secrets from restored keys' "$here/set-github-secrets.sh" --dir "$again" --slug o/r
empty_github
find "$again" -depth -delete

nothing_left() { test -z "$(find "$XDG_RUNTIME_DIR" -mindepth 1)"; }
with_keys() { "$here/with-signing-keys.sh" --file "$file" --certificates "$certs" -- "$@"; }
accepts 'one command restores the keys, signs, and removes them' can_swap with_keys "$here/sign-apk.sh" "$work/raw.apk" "$work/with.apk"
accepts 'in a session that cannot swap' command grep -q '^systemd-run .*with-signing-keys.sh' "$work/argv.log"
accepts 'the APK is good' "$here/verify-apk.sh" "$work/with.apk" 1.0.12 "$certs"
accepts 'and no key is left' nothing_left
accepts 'its command may not dump its memory to disk' with_keys bash -c '[ "$(ulimit -Hc)" = 0 ] && [ -s "$0/new.p12" ]'
status_seven() { with_keys bash -c 'exit 7'; [ $? -eq 7 ]; }
accepts 'it passes a failure on' status_seven
accepts 'and leaves no key then either' nothing_left
ended_from_outside() {
  local pid
  # timing: allow -- never ends by itself; the test ends it from outside, nothing waits for its time
  setsid "$here/with-signing-keys.sh" --file "$file" --certificates "$certs" -- bash -c "echo up; exec sleep 98767.$run_id" >"$work/ended.log" 2>&1 &
  pid=$!
  until command grep -q up "$work/ended.log"; do
    kill -0 "$pid" 2>/dev/null || return 1
    sleep 0.1
  done
  kill -TERM -- "-$pid"
  wait "$pid"
  [ $? -eq 143 ]
}
accepts 'it can be ended from outside' ended_from_outside
accepts 'and leaves no key even so' nothing_left
accepts 'nor its command' gone 98767

setup() {
  "$here/setup-signing.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password" \
    --old-cert "$old_cert" --backup "$1" --slug o/r
}
# same_backup NAME REASON FILE COMMAND...: a setup that is given the path of an existing backup. That file may be the only
# readable copy of the release key, so no refusal may speak of deleting it, and it stays as it is.
same_backup() {
  local name="$1" reason="$2" existing="$3" before
  shift 3
  before="$(sha256sum "$existing" "$existing.certificates.env")" || die "no backup $existing"
  refuses "$name" "$reason" "$@"
  cp "$work/output" "$work/refused.output"
  accepts 'it does not speak of deleting the backup' speaks_of_no_deletion
  accepts 'and leaves the backup as it was' test "$(sha256sum "$existing" "$existing.certificates.env")" = "$before"
}
speaks_of_no_deletion() { [ -s "$work/refused.output" ] && ! command grep -iE 'delet|remov' "$work/refused.output"; }
# The drive fails at the last moment, and the backup cannot even be removed.
stuck="$disk/local/stuck/release-keys.tar.gpg"
echo "$disk/local/stuck" >"$work/sync-fails"
touch "$work/sync-protects"
refuses 'a setup stops when the drive does not confirm the backup' 'the drive did not confirm the backup' setup "$stuck"
rm "$work/sync-fails" "$work/sync-protects"
cp "$work/output" "$work/stuck.output"
accepts 'and the backup really could not be removed' test -s "$stuck"
says_so() { command grep -F 'it is not a proven backup' "$work/stuck.output" && ! command grep -F 'was removed' "$work/stuck.output"; }
accepts 'it says that, and not that it was removed' says_so
no_claim() { ! command grep -F -e 'The keys are in the backup' -e 'with-signing-keys.sh' "$work/stuck.output"; }
accepts 'it does not call the keys backed up, nor say how to finish' no_claim
accepts 'and leaves no key and no private folder' nothing_left
accepts 'nor anything on GitHub' test -z "$(find "$FAKE_GH" -name 'secret-*' -o -name variable)"
same_backup 'a second setup then says to give the backup another name' \
  'If it said the backup is not proven, run the setup again with another name for --backup' "$stuck" setup "$stuck"
chmod u+w "$disk/local/stuck"
accepts 'and with another name the setup works' setup "$disk/local/stuck/second.tar.gpg"
empty_github
find "$disk/local/stuck" "$XDG_RUNTIME_DIR" -mindepth 1 -delete

whole="$disk/local/whole/release-keys.tar.gpg"
accepts 'one command does the whole setup' can_swap setup "$whole"
cp "$work/output" "$work/setup.output"
accepts 'in a session that cannot swap to disk' command grep -q '^systemd-run .*setup-signing.sh' "$work/argv.log"
accepts 'it leaves no key behind' nothing_left
sed -n "s/^NEW_CERT_SHA256=/OLD_CERT_SHA256=$old_cert\n&/p" "$work/setup.output" | tail -n 2 >"$work/setup.env"
accepts 'it prints the new certificate, and the backup holds that key' \
  "$here/check-signing-backup.sh" --file "$whole" --certificates "$work/setup.env"
github_has_new_key() {
  base64 -d "$FAKE_GH/secret-RELEASE_NEW_KEYSTORE_B64" >"$work/github.p12"
  tr -d '\n' <"$FAKE_GH/secret-RELEASE_NEW_KEYSTORE_PASSWORD" >"$work/github.password"
  [ "$(keystore_cert "$work/github.p12" "$work/github.password" release)" = "$(sed -n 's/^NEW_CERT_SHA256=//p' "$work/setup.env")" ]
}
accepts 'GitHub has that key too' github_has_new_key
refuses 'a second setup is refused once GitHub has a key' 'GitHub already has a signing key' setup "$disk/local/second.tar.gpg"
accepts 'and makes no other key or backup' test ! -e "$disk/local/second.tar.gpg"
same_backup 'with the path of the first backup it is refused for the same reason' 'GitHub already has a signing key' "$whole" setup "$whole"
empty_github
accepts 'the setup works with another GH_HOST left over' with_other_host can_swap setup "$disk/local/host.tar.gpg"
accepts 'but sends the keys, and everything else, to github.com' only_github 5 ' secret set RELEASE_'
empty_github
echo 'branch *' >"$FAKE_GH/rules"
refuses 'a setup that fails at GitHub says how to finish' 'with-signing-keys.sh --file' setup "$disk/local/late.tar.gpg"
accepts 'and leaves its keys only in the backup' nothing_left
accepts 'which is there' test -s "$disk/local/late.tar.gpg"

# A setup that breaks off between two secrets is finished from its backup, and only from that one.
empty_github
touch "$FAKE_GH/no-RELEASE_NEW_KEYSTORE_B64"
refuses 'a setup that breaks off between two secrets says how to finish' 'with-signing-keys.sh --file' setup "$disk/local/broken.tar.gpg"
command grep 'with-signing-keys.sh --file' "$work/output" >"$work/finish.sh"
rm "$FAKE_GH/no-RELEASE_NEW_KEYSTORE_B64"
accepts 'GitHub then has some of the secrets' test "$(find "$FAKE_GH" -name 'secret-*' | wc -l)" -eq 2
refuses 'a new setup is refused then' 'GitHub already has a signing key' setup "$disk/local/another.tar.gpg"
same_backup 'and with the path of the first backup too' 'GitHub already has a signing key' "$disk/local/broken.tar.gpg" \
  setup "$disk/local/broken.tar.gpg"
refuses 'and so is another key' 'GitHub already has the key with certificate' "$here/set-github-secrets.sh" --dir "$work/keys" --slug o/r
accepts 'the command it printed finishes the job' bash "$work/finish.sh"
broken_key_is_there() {
  base64 -d "$FAKE_GH/secret-RELEASE_NEW_KEYSTORE_B64" >"$work/github.p12"
  tr -d '\n' <"$FAKE_GH/secret-RELEASE_NEW_KEYSTORE_PASSWORD" >"$work/github.password"
  [ "$(find "$FAKE_GH" -name 'secret-*' | wc -l)" -eq 5 ] &&
    command grep -qx "NEW_CERT_SHA256=$(keystore_cert "$work/github.p12" "$work/github.password" release)" "$disk/local/broken.tar.gpg.certificates.env"
}
accepts 'with the same key' broken_key_is_there
accepts 'and leaves none in memory' nothing_left
rm "$FAKE_GH/variable"
refuses 'does not replace secrets of a key it cannot name' 'does not say which key' "$here/set-github-secrets.sh" --dir "$work/keys" --slug o/r
empty_github

closed_terminal() {
  local pid
  touch "$FAKE_GH/hang-RELEASE_OLD_KEYSTORE_B64"
  setsid "$here/setup-signing.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password" \
    --old-cert "$old_cert" --backup "$disk/local/closed.tar.gpg" --slug o/r >"$work/closed.log" 2>&1 &
  pid=$!
  until [ -e "$FAKE_GH/hanging" ]; do
    kill -0 "$pid" 2>/dev/null || return 1
    sleep 0.1
  done
  kill -HUP -- "-$pid"
  wait "$pid"
  [ $? -eq 129 ]
}
accepts 'the setup can be ended while it talks to GitHub' closed_terminal
accepts 'it names the command that finishes the job' command grep -q "with-signing-keys.sh --file $disk/local/closed.tar.gpg --certificates" "$work/closed.log"
accepts 'and leaves no key in memory even so' nothing_left
accepts 'nor its request' gone 98768
rm "$FAKE_GH/hang-RELEASE_OLD_KEYSTORE_B64" "$FAKE_GH/hanging"
empty_github

# Once certificates.env names a release key, there must never be a second one.
cp -r "$here" "$work/pinned"
printf 'OLD_CERT_SHA256=%s\nNEW_CERT_SHA256=%s\n' "$old_cert" "$new_cert" >"$work/pinned/certificates.env"
pinned_setup() {
  "$work/pinned/setup-signing.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password" \
    --backup "${1:-$disk/local/pinned.tar.gpg}" --slug o/r
}
refuses 'a setup is refused once a release key is pinned, and names the only copy of that key' \
  'so the backup is the only copy of that key: keep it. GitHub gets the key again from it' without_memory pinned_setup
no_second_key() {
  ! command grep -qE '(-genkeypair|gh secret set|gh api -X|gh variable set)' "$work/argv.log" && nothing_left && [ ! -e "$disk/local/pinned.tar.gpg" ]
}
accepts 'it makes no key and changes nothing on GitHub' no_second_key
same_backup 'and with the path of an existing backup too' 'a release key already exists' "$whole" pinned_setup "$whole"
pinned_secrets() { "$work/pinned/set-github-secrets.sh" --dir "$1" --slug o/r; }
accepts 'the pinned key itself can be stored' pinned_secrets "$work/keys"
(cd "$work/other-keys" && sha256sum "${KEY_FILES[@]}" >backup-verified)
refuses 'another key is not' 'certificates.env names' without_memory pinned_secrets "$work/other-keys"
accepts 'and nothing on GitHub changes' no_second_key
empty_github
pinned_prepare() {
  "$work/pinned/prepare-signing-keys.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password" \
    --out "$XDG_RUNTIME_DIR/pinned-keys"
}
refuses 'no key is made without the setup either' 'a release key already exists' pinned_prepare
cp "$work/output" "$work/refused.output"
says_nothing_of_github() { [ -s "$work/refused.output" ] && ! command grep -i -e github -e 'only copy' "$work/refused.output"; }
accepts 'and as that did not ask GitHub, it does not say who has the key' says_nothing_of_github

# These tests must go on working once the repo names the real release key, or no release tag would get past them.
pinned_repo="$work/pinned-repo" made_up="$(printf 'f%.0s' {1..64})"
copy_of_pinned_repo() {
  (
    cp -r "$scripts" "$pinned_repo"
    sed -i "s/^NEW_CERT_SHA256=.*/NEW_CERT_SHA256=$made_up/" "$pinned_repo/certificates.env"
    command grep -qx "NEW_CERT_SHA256=$made_up" "$pinned_repo/certificates.env" || die 'the made-up certificate is not there'
    copy_scripts "$pinned_repo" "$work/pinned-copy" "$kernel"
    [ "$(command grep '_CERT_SHA256=' "$work/pinned-copy/certificates.env")" = "OLD_CERT_SHA256=$real_cert"$'\n''NEW_CERT_SHA256=' ]
  )
}
accepts 'when the repo names a release key, the copy these tests run does not' copy_of_pinned_repo
accepts 'and takes the throwaway keys' "$work/pinned-copy/set-github-secrets.sh" --dir "$work/keys" --slug o/r
empty_github

# Without a session that really cannot swap, the setup stops before it makes any key.
no_key_made() {
  ! command grep -qE '^(keytool|apksigner|gpg|kwallet-query|busctl) ' "$work/argv.log" && nothing_left && [ ! -e "$disk/local/none.tar.gpg" ]
}
mkdir "$work/bare" "$work/bare-usr"
cp "$work/bin"/* "$work/bare/"
ln -s /usr/bin/* "$work/bare-usr/"
rm -f "$work/bare/systemd-run" "$work/bare-usr/systemd-run"
without_systemd_run() {
  (
    PATH="$work/tools:$work/bare:$work/bare-usr"
    if command -v systemd-run; then exit 0; fi # the test itself would be wrong
    can_swap setup "$disk/local/none.tar.gpg"
  )
}
refuses 'the setup stops when systemd-run is missing' 'systemd-run is not installed' without_systemd_run
accepts 'before it makes any key' no_key_made
touch "$work/scope-fails"
refuses 'and when systemd cannot start the session' 'Failed to start transient scope unit' can_swap setup "$disk/local/none.tar.gpg"
accepts 'before it makes any key then' no_key_made
rm "$work/scope-fails"
touch "$work/no-scope"
refuses 'and when the limit does not take hold' 'did not turn swapping off' can_swap setup "$disk/local/none.tar.gpg"
accepts 'before it makes any key then too' no_key_made

# A variable left over from somewhere must not make the scripts look at another kernel view.
mkdir -p "$work/decoy/proc/self" "$work/decoy/sys/fs/cgroup"
printf 'Filename\tType\tSize\tUsed\tPriority\n' >"$work/decoy/proc/swaps"
echo '0::/' >"$work/decoy/proc/self/cgroup"
misled() { SIGNING_TEST_ROOT="$work/decoy" KERNEL_ROOT="$work/decoy" can_swap "$@"; }
unmoved() {
  refuses "a left-over variable does not mislead it: $1" "$2" misled "${@:3}"
  accepts 'and no key, wallet or decryption call was made' no_key_made
}
unmoved 'creating keys' "$unswapped" "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys3"
unmoved 'backup' "$unswapped" backup "$disk/local/none.tar.gpg"
unmoved 'check' 'did not turn swapping off' check
unmoved 'restore' "$unswapped" restore "$XDG_RUNTIME_DIR/keys3"
unmoved 'signing' "$unswapped" "$here/sign-apk.sh" "$work/raw.apk" "$work/no.apk" "$work/keys"
unmoved 'GitHub' "$unswapped" secrets
unmoved 'lending' 'did not turn swapping off' with_keys true
unmoved 'setup' 'did not turn swapping off' setup "$disk/local/none.tar.gpg"
rm "$work/no-scope"
swap_is on max 0
empty_github
accepts 'no window was opened' test ! -e "$FAKE_WALLET/prompted"
accepts 'no decrypted key is left behind' test -z "$(find "$XDG_RUNTIME_DIR" "$disk" "$work/plain" -name 'abs-app-backup.*' -o -name '*.partial')"
echo 'branch *' >"$FAKE_GH/rules"
refuses 'refuses an environment open to branches' 'allows more than release tags' secrets
rm "$FAKE_GH/rules"
accepts 'sets the secrets' secrets
stored() {
  [ "$(find "$FAKE_GH" -name 'secret-*' | wc -l)" -eq 5 ] &&
    base64 -d "$FAKE_GH/secret-RELEASE_NEW_KEYSTORE_B64" | cmp - "$work/keys/new.p12" &&
    base64 -d "$FAKE_GH/secret-RELEASE_LINEAGE_B64" | cmp - "$work/keys/lineage.bin" &&
    [ "$(cat "$FAKE_GH/secret-RELEASE_OLD_KEYSTORE_PASSWORD")" = "$(cat "$work/keys/old.password")" ]
}
accepts 'all five arrive intact' stored
wrong_gh() {
  (
    gh() { touch "$FAKE_GH/../wrong-gh"; }
    export -f gh
    : >"$FAKE_GH/hosts"
    secrets
  )
}
accepts 'sets them while the calling shell exports a function named gh' wrong_gh
accepts 'with the real gh' only_github 5 ' secret set RELEASE_'
accepts 'and never that function' test ! -e "$work/wrong-gh"
accepts 'sets them with another GH_HOST left over' with_other_host secrets
accepts 'but all five go to github.com, like every other call' only_github 5 ' secret set RELEASE_'
echo x >>"$work/keys/certificates.env"
refuses 'refuses keys changed after the backup' 'changed after the backup' secrets

echo '== secrecy'
no_password_seen() {
  local file secret
  cat "$work/argv.log" >>"$work/argv.log.saved"
  [ "$(wc -l <"$work/argv.log.saved")" -gt 50 ] || return 1
  for file in "$work/keys/old.password" "$work/keys/new.password" "$work/backup.password"; do
    secret="$(cat "$file")" && absent "$secret" "$work/argv.log.saved" "$work/restore.output" "$work/setup.output" "$work/ended.log" \
      "$work/prepare.output" "$work/seen" "$work/backup.output" "$work/check.output" "$work/backup-env.log" ||
      { echo "checked for: $file"; return 1; }
  done
}
load_keys "$work/keys"
"$here/sign-apk.sh" "$work/raw.apk" "$work/again.apk" >"$work/seen" 2>&1 || die 'cannot sign again'
accepts 'no password in any argument list, output or backup environment' no_password_seen

echo '== no-progress supervision'
# What counts as progress is decided on a made-up clock.
supervise_cases="$(python3 "$here/tests/test_supervise.py" --list)" || die 'cannot list the supervision cases'
for name in $supervise_cases; do
  accepts "supervision: ${name//_/ }" python3 "$here/tests/test_supervise.py" "$name"
done
# How programs end is tried on real ones. They never end by themselves, and the short windows below only bring
# forward what must happen to them anyway: a slow machine makes that later, never different.
supervise() { "$here/tests/supervise.py" --label 'test child' "$@"; }
status_is() {
  local want="$1" got=0
  shift
  "$@" || got=$?
  [ "$got" -eq "$want" ]
}
accepts 'passes the exit status on' status_is 7 supervise -- bash -c 'echo hello; exit 7'
cp "$work/output" "$work/hello.output"
accepts 'and the output' command grep -qx hello "$work/hello.output"
stops_idle_child() {
  # timing: allow -- the child never makes progress, so load can only delay the moment it is found stuck
  RELEASE_STALL_SECONDS=1 supervise -- sleep "98763.$run_id"
}
refuses 'stops a child that does nothing' 'no output and no CPU use' stops_idle_child
accepts 'and it has ended' gone 98763
stops_stubborn_child() {
  # timing: allow -- the child is never healthy and ignores the request to end; load only delays both steps
  RELEASE_STALL_SECONDS=1 RELEASE_STOP_SECONDS=1 supervise -- bash -c "trap '' TERM; exec sleep 98764.$run_id"
}
accepts 'stops a child that ignores the request to end' status_is 124 stops_stubborn_child
accepts 'and it has ended too' gone 98764
# timing: allow -- the leftover never ends by itself; the supervisor ends it, nothing waits for its time
accepts 'ends what a finished child left running' supervise -- bash -c "setsid sleep 98765.$run_id & exit 0"
accepts 'so nothing is left' gone 98765
stops_on_request() {
  local pid
  # timing: allow -- brings the forced end of a child that ignores the request forward; load only delays it
  RELEASE_STOP_SECONDS=1 "$here/tests/supervise.py" --label 'test service' --service -- \
    bash -c "trap '' TERM; echo up; exec sleep 98766.$run_id" >"$work/service.log" & # timing: allow -- ended by the supervisor
  pid=$!
  until command grep -q up "$work/service.log" && ! gone 98766; do
    kill -0 "$pid" 2>/dev/null || return 1
    sleep 0.1
  done
  kill -TERM "$pid"
  wait "$pid"
}
accepts 'a service ends on request' stops_on_request
accepts 'and is gone' gone 98766

echo '== one run at a time'
# This run has the turn, so another one says that it waits, and starts nothing.
second_run_waits() {
  local pid status=0
  "$scripts/tests/run-tests.sh" "$work/second-run" >"$work/second-run.log" 2>&1 &
  pid=$!
  until command grep -q 'This one waits' "$work/second-run.log"; do
    if ! kill -0 "$pid" 2>/dev/null || [ -e "$work/second-run" ]; then
      echo 'it did not wait'
      status=1
      break
    fi
    sleep 0.1
  done
  kill "$pid"
  wait "$pid"
  cat "$work/second-run.log"
  [ "$status" -eq 0 ] && [ ! -e "$work/second-run" ]
}
accepts 'a second run waits for this one, says so and starts nothing' second_run_waits
turn_passes_on() {
  local first second turns="$work/turns"
  mkdir "$turns" || return 1
  # timing: allow -- the program that is left running never ends by itself; the test ends it, nothing waits for its time
  bash -c '. "$0/lib.sh"; . "$0/tests/common.sh"; take_turn "$1"; sleep "98769.$2" & echo up; wait "$!"' \
    "$here" "$turns/lock" "$run_id" >"$turns/first" 2>&1 &
  first=$!
  until command grep -q up "$turns/first"; do
    kill -0 "$first" 2>/dev/null || { cat "$turns/first"; return 1; }
    sleep 0.1
  done
  supervise -- bash -c '. "$0/lib.sh"; . "$0/tests/common.sh"; take_turn "$1"; echo "my turn"' "$here" "$turns/lock" >"$turns/second" 2>&1 &
  second=$!
  until command grep -q 'This one waits' "$turns/second"; do
    kill -0 "$second" 2>/dev/null || { cat "$turns/second"; return 1; }
    sleep 0.1
  done
  ! command grep 'my turn' "$turns/second" || return 1
  kill -KILL "$first"
  wait "$first"
  wait "$second" || { cat "$turns/second"; return 1; }
  command grep 'my turn' "$turns/second" && ! gone 98769
}
accepts 'a run that is killed lets the next one go, whatever it left running' turn_passes_on
pkill -KILL -f -- "sleep 98769\.$run_id\$"

echo '== emulator test script, with a stand-in SDK'
sdk="$work/sdk-$run_id"
"$here/tests/fake-sdk.sh" "$sdk" "$here" "$run_id" 33
ln -s "$work/android/build-tools" "$sdk/build-tools"
run=0
update_test() {
  run=$((run + 1))
  # Without an ADB_EMU from outside, or the case about it could not fail.
  env -u ADB_EMU ANDROID_HOME="$sdk" "$here/tests/emulator-update-test.sh" --work "$work/emulator-$run" --api 33 \
    --from "$work/old-only.apk" --to "$work/good.apk"
}
no_leftovers() { gone 98760 && gone 98761 && gone 98762 && none_running "/sdk-$run_id/"; }
accepts 'updates on the stand-in emulator' update_test
accepts 'and leaves no process' no_leftovers
# Every adb server looks for emulators on ports 5554 to 5585, and the emulator accepts even ports up to 5682. Above 5585
# only the server it is told about finds it, and that must be the test's own, not the usual one on 5037.
own_ports() {
  local option port server
  read -r option port server <"$sdk/state/ports"
  echo "$option $port, adb server $server"
  [ "$option" = -port ] && [ "$port" -gt 5585 ] && [ "$port" -le 5682 ] && [ $((port % 2)) -eq 0 ] && [ "$server" -ne 5037 ]
}
accepts 'where no other adb server looks for emulators' own_ports
looks_for_none() {
  echo "ADB_EMU of the adb server: $(cat "$sdk/state/adb-emu")"
  [ "$(cat "$sdk/state/adb-emu")" = 0 ]
}
accepts 'and its own adb server does not look for any' looks_for_none
# An emulator has its port and the next one. Whoever has one of them already, the test stops before it starts anything.
is_open() { (: <"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
stops_for_taken_ports() {
  local port taken pid status
  read -r _ port _ <"$sdk/state/ports"
  mkdir "$work/nothing" || return 1
  for taken in "$port" $((port + 1)); do
    ! is_open "$taken" || { echo "something else has port $taken"; return 1; }
    python3 -m http.server "$taken" --bind 127.0.0.1 --directory "$work/nothing" >"$work/taken.log" 2>&1 &
    pid=$!
    until is_open "$taken"; do
      kill -0 "$pid" 2>/dev/null || { cat "$work/taken.log"; return 1; }
      sleep 0.1
    done
    update_test >"$work/taken.output" 2>&1
    status=$?
    kill "$pid"
    wait "$pid"
    cat "$work/taken.output"
    [ "$status" -ne 0 ] && command grep -qF "port $taken is in use" "$work/taken.output" && [ ! -e "$work/emulator-$run" ] || return 1
  done
}
accepts 'stops at once when either of its emulator ports is taken' stops_for_taken_ports
touch "$sdk/state/stall-boot"
# Only the program that must be found stuck gets a short window; every healthy one keeps the usual window.
stuck_update_test() {
  # timing: allow -- the labeled stand-in never makes progress, so load can only delay finding it stuck
  RELEASE_STALL_LABEL="$1" RELEASE_STALL_SECONDS=1 update_test
}
refuses 'fails when the emulator stops working during boot' 'API 33 emulator: no output and no CPU use' \
  stuck_update_test 'API 33 emulator'
accepts 'and leaves no process after that' no_leftovers
rm "$sdk/state/stall-boot"
for hanging in 'shell getprop ro.build.version.sdk' "shell pm path $PACKAGE_NAME" "uninstall $PACKAGE_NAME"; do
  echo "$hanging" >"$sdk/state/hang-adb"
  refuses "fails when 'adb $hanging' never returns" "adb $hanging: no output and no CPU use" stuck_update_test "adb $hanging"
  accepts 'and makes no further call' test "$(tail -n 1 "$sdk/state/calls")" = "$hanging"
  accepts 'and leaves no process after that either' no_leftovers
done
rm "$sdk/state/hang-adb"
touch "$sdk/state/hang-server"
refuses 'fails when the adb server never gets ready' 'adb server: no output and no CPU use' stuck_update_test 'adb server'
accepts 'and leaves no process after that server' no_leftovers
rm "$sdk/state/hang-server"
touch "$sdk/state/ignore-stop"
stubborn_update_test() {
  # timing: allow -- brings the forced end of a stand-in that ignores the request forward; load only delays it
  RELEASE_STOP_SECONDS=1 update_test
}
accepts 'ends an emulator that ignores the request to stop' stubborn_update_test
accepts 'and leaves no process then' no_leftovers

echo
echo "$passed passed, $failed failed, 0 skipped"
[ "$failed" -eq 0 ] || exit 1
[ "$passed" -eq "$EXPECTED_CASES" ] || die "expected $EXPECTED_CASES cases, ran $passed"
[ -n "$new_cert" ] || die 'no new certificate'
