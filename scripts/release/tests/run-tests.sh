#!/usr/bin/env bash
# Tests for the release scripts, with throwaway keys and stand-ins for gh, the KDE wallet and the backup disk.
# No network, no secrets.
#   ANDROID_HOME=... [JAVA_HOME=...] run-tests.sh NEW_WORK_DIR
# The work directory is left behind, to look into a failure.
# shellcheck disable=SC2016 # stand-ins and test children expand these, not this script
# shellcheck disable=SC2030,SC2031 # XDG_RUNTIME_DIR is changed for one command only, on purpose
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$here/lib.sh"
. "$here/tests/common.sh"
EXPECTED_CASES=137

work="$1"
[ -n "$work" ] || die 'usage: run-tests.sh NEW_WORK_DIR'
mkdir "$work" || exit 1
trap 'gpgconf --homedir "$work" --kill all >/dev/null 2>&1' EXIT
export TMPDIR="$work/tmp"
export XDG_RUNTIME_DIR="$work/run" XDG_CONFIG_HOME="$work/config"
mkdir "$TMPDIR" "$XDG_RUNTIME_DIR" "$XDG_CONFIG_HOME" "$work/bin" "$work/tools" "$work/releases"

real_tools="$(dirname "$(build_tool apksigner)")" || exit 1
real_keytool="$(command -v keytool)" || die 'keytool not found; set JAVA_HOME'
PATH="$(dirname "$real_keytool"):$PATH"
unset JAVA_HOME GITHUB_ACTIONS RUNNER_TEMP

# Every argument list the scripts hand to a tool is logged, and on request its environment too, to prove no
# password is in either.
real_gpg="$(command -v gpg)" || die 'gpg not found'
for tool in apksigner aapt2 zipalign keytool gpg; do
  real="$real_tools/$tool"
  [ "$tool" != keytool ] || real="$real_keytool"
  [ "$tool" != gpg ] || real="$real_gpg"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s $*" >>"%s"\n[ -z "${ENV_LOG:-}" ] || env >>"$ENV_LOG"\nexec "%s" "$@"\n' "$tool" "$work/argv.log" "$real" >"$work/tools/$tool"
  chmod +x "$work/tools/$tool"
done
export ANDROID_BUILD_TOOLS="$work/tools"

# Stand-in for gh: releases come from $work/releases, secrets and rules go to $work/gh.
mkdir "$work/gh"
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
set -euo pipefail
echo "gh $*" >>"$FAKE_GH/../argv.log"
[ ! -e "$FAKE_GH/fail" ] || exit 1
case "$1 $2" in
  'api --paginate') cat "$FAKE_GH/tags" ;;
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
  'secret set') cat >"$FAKE_GH/secret-$3" ;;
  api\ *) cat "$FAKE_GH/rules" 2>/dev/null || true ;;
  *) exit 1 ;;
esac
STUB
chmod +x "$work/bin/gh"
export FAKE_GH="$work/gh"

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
# The system is on drive /dev/fakea. The backup drive is $work/disk, mounted while $work/disk/mounted exists; that
# file says which device and file system are behind it. Only $XDG_RUNTIME_DIR is in memory.
cat >"$work/bin/findmnt" <<'STUB'
#!/usr/bin/env bash
disk="$FAKE_WALLET/../disk"
[ "$1 $2 $3 $4 $5 $6" = '-n -r -v -o SOURCE,UUID -T' ] || exit 1
if [[ "$7/" == "$(realpath "$disk")"/* ]] && [ -e "$disk/mounted" ]; then cat "$disk/mounted"; else echo '/dev/fakea2 uuid-system'; fi
STUB
cat >"$work/bin/lsblk" <<'STUB'
#!/usr/bin/env bash
case "$*" in
  '-n -l -p -o NAME,UUID') printf '%s\n' '/dev/fakea' '/dev/fakea2 uuid-system' '/dev/fakea3 uuid-other' '/dev/fakea4 uuid-spanned' \
    '/dev/fakeb' '/dev/fakeb1 uuid-backup' '/dev/fakeb2 uuid-spanned' '/dev/loop9 uuid-loop' ;;
  '-s -n -l -p -o NAME,TYPE /dev/fakea'[234]) printf '%s part\n/dev/fakea disk\n' "$7" ;;
  '-s -n -l -p -o NAME,TYPE /dev/fakeb'[12]) printf '%s part\n/dev/fakeb disk\n' "$7" ;;
  '-s -n -l -p -o NAME,TYPE /dev/loop9') echo '/dev/loop9 loop' ;;
  *) exit 1 ;;
esac
STUB
printf '#!/usr/bin/env bash\nif [ "$1 $2 $3" = "-f -c %%T" ] && [[ "$4/" == "%s"/* ]]; then echo tmpfs; else exec "%s" "$@"; fi\n' \
  "$XDG_RUNTIME_DIR" "$(command -v stat)" >"$work/bin/stat"
chmod +x "$work/bin/busctl" "$work/bin/kwallet-query" "$work/bin/findmnt" "$work/bin/lsblk" "$work/bin/stat"
PATH="$work/tools:$work/bin:$PATH"
for tool in gh busctl kwallet-query findmnt lsblk stat; do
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

echo '== keys'
old_cert="$("$here/throwaway-old-key.sh" "$work/old")" || die 'no throwaway key'
prepare=("$here/prepare-signing-keys.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password")
accepts 'creates the release key and history' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
cp "$work/output" "$work/prepare.output"
refuses 'never overwrites a key' 'already exists' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
refuses 'refuses an old key that did not sign the releases' 'did not sign' "${prepare[@]}" --out "$XDG_RUNTIME_DIR/keys2"
refuses 'makes real keys only in memory' 'is not in memory' "${prepare[@]}" --out "$work/keys2"
refuses 'refuses a missing old keystore' 'missing or empty file' \
  "$here/prepare-signing-keys.sh" --old-keystore "$work/none" --old-password-file "$work/old/password" --out "$work/keys2"
accepts 'key files are private to the user' test -z "$(find "$work/keys" -perm /077)"
certs="$work/keys/certificates.env"
new_cert="$(sed -n 's/^NEW_CERT_SHA256=//p' "$certs")"
# A second, unrelated set.
other_old="$("$here/throwaway-old-key.sh" "$work/other")" || die 'no second throwaway key'
"$here/prepare-signing-keys.sh" --old-keystore "$work/other/debug.keystore" --old-password-file "$work/other/password" \
  --old-cert "$other_old" --out "$work/other-keys" >/dev/null || die 'no second key set'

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
signs_from_folder() {
  env -u RELEASE_OLD_KEYSTORE_B64 -u RELEASE_OLD_KEYSTORE_PASSWORD -u RELEASE_NEW_KEYSTORE_B64 -u RELEASE_NEW_KEYSTORE_PASSWORD \
    -u RELEASE_LINEAGE_B64 "$here/sign-apk.sh" "$work/raw.apk" "$work/folder.apk" "$work/keys" &&
    "$here/verify-apk.sh" "$work/folder.apk" 1.0.12 "$certs" && [ -s "$work/keys/old.p12" ]
}
accepts 'signs from a key folder too, and keeps the folder' signs_from_folder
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
drive_is '/dev/fakea2 uuid-system'
refuses 'refuses a folder of the system drive mounted elsewhere' 'same drive as the system' backup
drive_is '/dev/fakea3 uuid-other'
refuses 'refuses another partition of the system drive' 'same drive as the system' backup
drive_is '/dev/fakeb2 uuid-spanned'
refuses 'refuses a file system that also uses the system drive' 'same drive as the system' backup
drive_is 'nas:/share'
refuses 'refuses a network folder, whose drive it cannot see' 'cannot tell which drive' backup
drive_is '/dev/loop9 uuid-loop'
refuses 'refuses a disk image, whose drive it cannot see' 'cannot tell which drive' backup
drive_is '/dev/fakeb1 uuid-backup'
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
rm "$XDG_CONFIG_HOME/kwalletrc"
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
mkdir "$work/plain"
no_runtime() { (unset XDG_RUNTIME_DIR; without_memory "$@"); }
plain_runtime() { (export XDG_RUNTIME_DIR="$work/plain"; without_memory "$@"); }
refuses 'the backup needs a memory folder' 'XDG_RUNTIME_DIR is not set' no_runtime backup
accepts 'and stops before the wallet and gpg' untouched
refuses 'the backup refuses a memory folder that is on a disk' 'is not in memory' plain_runtime backup
accepts 'and stops before the wallet and gpg too' untouched
accepts 'none of these wrote a backup' test ! -e "$disk/local"
rm "$entry"
accepts 'makes a password and writes a backup' backup
cp "$work/output" "$work/backup.output"
cp "$entry" "$work/backup.password"
accepts 'the password is 64 random characters' command grep -qE '^[0-9a-f]{64}$' "$entry"
refuses 'never overwrites a backup' 'never overwritten' backup
accepts 'the check opens the backup and finds both keys' check
cp "$work/output" "$work/check.output"
refuses 'the check needs a memory folder' 'XDG_RUNTIME_DIR is not set' no_runtime check
accepts 'and opens nothing' untouched
refuses 'the check refuses a memory folder that is on a disk' 'is not in memory' plain_runtime check
accepts 'and opens nothing either' untouched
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
same_keys() { for name in "${KEY_FILES[@]}"; do cmp "$work/keys/$name" "$again/$name" || return 1; done; }
accepts 'and they are the same' same_keys
accepts 'restored keys are private to the user' test -z "$(find "$again" -perm /077)"
refuses 'never restores over a folder' 'already exists' restore
accepts 'GitHub can get its secrets from restored keys' "$here/set-github-secrets.sh" --dir "$again" --slug o/r
rm "$FAKE_GH/rules" "$FAKE_GH"/secret-*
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
echo x >>"$work/keys/certificates.env"
refuses 'refuses keys changed after the backup' 'changed after the backup' secrets

echo '== secrecy'
no_password_seen() {
  local secret
  cat "$work/argv.log" >>"$work/argv.log.saved"
  [ "$(wc -l <"$work/argv.log.saved")" -gt 50 ] || return 1
  [ -s "$work/backup-env.log" ] && [ -s "$work/backup.password" ] || return 1
  for secret in "$work"/keys/*.password "$work/backup.password"; do
    if command grep -qF -- "$(cat "$secret")" "$work/argv.log.saved" "$work/restore.output" "$work/prepare.output" "$work/seen" \
      "$work/backup.output" "$work/check.output" "$work/backup-env.log"; then return 1; fi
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
gone() { ! pgrep -f "sleep $1\$" >/dev/null; }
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
  RELEASE_STALL_SECONDS=1 supervise -- sleep 98763
}
refuses 'stops a child that does nothing' 'no output and no CPU use' stops_idle_child
accepts 'and it has ended' gone 98763
stops_stubborn_child() {
  # timing: allow -- the child is never healthy and ignores the request to end; load only delays both steps
  RELEASE_STALL_SECONDS=1 RELEASE_STOP_SECONDS=1 supervise -- bash -c 'trap "" TERM; exec sleep 98764'
}
accepts 'stops a child that ignores the request to end' status_is 124 stops_stubborn_child
accepts 'and it has ended too' gone 98764
# timing: allow -- the leftover never ends by itself; the supervisor ends it, nothing waits for its time
accepts 'ends what a finished child left running' supervise -- bash -c 'setsid sleep 98765 & exit 0'
accepts 'so nothing is left' gone 98765
stops_on_request() {
  local pid
  # timing: allow -- brings the forced end of a child that ignores the request forward; load only delays it
  RELEASE_STOP_SECONDS=1 "$here/tests/supervise.py" --label 'test service' --service -- \
    bash -c 'trap "" TERM; echo up; exec sleep 98766' >"$work/service.log" & # timing: allow -- ended by the supervisor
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

echo '== emulator test script, with a stand-in SDK'
"$here/tests/fake-sdk.sh" "$work/sdk" "$here" 33
run=0
update_test() {
  run=$((run + 1))
  ANDROID_HOME="$work/sdk" "$here/tests/emulator-update-test.sh" --work "$work/emulator-$run" --api 33 \
    --from "$work/old-only.apk" --to "$work/good.apk"
}
no_leftovers() { gone 98761 && gone 98762 && ! pgrep -f "$work/sdk" >/dev/null; }
accepts 'updates on the stand-in emulator' update_test
accepts 'and leaves no process' no_leftovers
touch "$work/sdk/state/stall-boot"
# Only the program that must be found stuck gets a short window; every healthy one keeps the usual window.
stuck_update_test() {
  # timing: allow -- the labeled stand-in never makes progress, so load can only delay finding it stuck
  RELEASE_STALL_LABEL="$1" RELEASE_STALL_SECONDS=1 update_test
}
refuses 'fails when the emulator stops working during boot' 'API 33 emulator: no output and no CPU use' \
  stuck_update_test 'API 33 emulator'
accepts 'and leaves no process after that' no_leftovers
rm "$work/sdk/state/stall-boot"
touch "$work/sdk/state/hang-adb"
hanging_call="adb shell pm path $PACKAGE_NAME"
refuses 'fails when an adb call never returns' "$hanging_call: no output and no CPU use" stuck_update_test "$hanging_call"
accepts 'and leaves no process after that either' no_leftovers
rm "$work/sdk/state/hang-adb"
touch "$work/sdk/state/ignore-stop"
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
