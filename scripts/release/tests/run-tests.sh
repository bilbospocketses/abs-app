#!/usr/bin/env bash
# Tests for the release scripts, with throwaway keys and a stand-in for gh. No network, no secrets.
#   ANDROID_HOME=... [JAVA_HOME=...] run-tests.sh NEW_WORK_DIR
# The work directory is left behind, to look into a failure.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$here/lib.sh"
EXPECTED_CASES=59

work="$1"
[ -n "$work" ] || die 'usage: run-tests.sh NEW_WORK_DIR'
mkdir "$work" || exit 1
trap 'gpgconf --homedir "$work" --kill all >/dev/null 2>&1' EXIT
export TMPDIR="$work/tmp"
mkdir "$TMPDIR" "$work/bin" "$work/tools" "$work/releases"

real_tools="$(dirname "$(build_tool apksigner)")" || exit 1
real_keytool="$(command -v keytool)" || die 'keytool not found; set JAVA_HOME'
android_jar="$(find "$ANDROID_HOME/platforms" -maxdepth 2 -name android.jar | sort -V | tail -n 1)"
require_file "$android_jar"
PATH="$(dirname "$real_keytool"):$PATH"
unset JAVA_HOME GITHUB_ACTIONS

# Every argument list the scripts hand to a tool is logged, to prove no password is in one.
for tool in apksigner aapt2 zipalign keytool; do
  real="$real_tools/$tool"
  [ "$tool" != keytool ] || real="$real_keytool"
  printf '#!/usr/bin/env bash\nprintf "%%s\\n" "%s $*" >>"%s"\nexec "%s" "$@"\n' "$tool" "$work/argv.log" "$real" >"$work/tools/$tool"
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
PATH="$work/tools:$work/bin:$PATH"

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

# make_apk FILE VERSION_CODE VERSION_NAME [PACKAGE] [APPLICATION_ATTRIBUTES]
make_apk() {
  printf '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="%s"><application android:hasCode="false" %s/></manifest>' \
    "${4:-$PACKAGE_NAME}" "${5:-}" >"$work/AndroidManifest.xml"
  "$real_tools/aapt2" link -o "$1" --manifest "$work/AndroidManifest.xml" -I "$android_jar" \
    --min-sdk-version 24 --target-sdk-version 35 --version-code "$2" --version-name "$3" ||
    die "cannot make test APK $1"
}

echo '== keys'
old_cert="$("$here/throwaway-old-key.sh" "$work/old")" || die 'no throwaway key'
prepare=("$here/prepare-signing-keys.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password")
accepts 'creates the release key and history' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
cp "$work/output" "$work/prepare.output"
refuses 'never overwrites a key' 'already exists' "${prepare[@]}" --old-cert "$old_cert" --out "$work/keys"
refuses 'refuses an old key that did not sign the releases' 'did not sign' "${prepare[@]}" --out "$work/keys2"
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
load_keys() {
  RELEASE_OLD_KEYSTORE_B64="$(base64 -w0 "$1/old.p12")"
  RELEASE_OLD_KEYSTORE_PASSWORD="$(cat "$1/old.password")"
  RELEASE_NEW_KEYSTORE_B64="$(base64 -w0 "$1/new.p12")"
  RELEASE_NEW_KEYSTORE_PASSWORD="$(cat "$1/new.password")"
  RELEASE_LINEAGE_B64="$(base64 -w0 "$1/lineage.bin")"
  export RELEASE_OLD_KEYSTORE_B64 RELEASE_OLD_KEYSTORE_PASSWORD RELEASE_NEW_KEYSTORE_B64 RELEASE_NEW_KEYSTORE_PASSWORD RELEASE_LINEAGE_B64
}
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
accepts 'leaves no key files behind' test -z "$(find "$TMPDIR" -name 'signing.*')"

echo '== verifying'
verify() { "$here/verify-apk.sh" "$1" "${2:-1.0.12}" "${3:-$certs}"; }
accepts 'accepts the signed APK' verify "$work/good.apk"
sed 's/^/      /' "$work/output"
# sign_plain IN OUT KEY_DIR old|new: one key, no history.
sign_plain() {
  "$real_tools/apksigner" sign --in "$1" --out "$2" --ks "$3/$4.p12" --ks-pass "file:$3/$4.password" 2>/dev/null ||
    die "cannot make $2"
}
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
refuses 'refuses while no release key is pinned' 'NEW_CERT_SHA256 is not set' verify "$work/good.apk" 1.0.12 <(printf 'OLD_CERT_SHA256=%s\nNEW_CERT_SHA256=\n' "$old_cert")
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
: >"$FAKE_GH/tags"
refuses 'refuses an empty release list' 'found no published' previous 1.0.12
touch "$FAKE_GH/fail"
refuses 'refuses when GitHub does not answer' 'cannot list' previous 1.0.12
rm "$FAKE_GH/fail"

echo '== backup and GitHub secrets'
echo 'a throwaway passphrase' >"$work/passphrase"
echo short >"$work/short"
secrets() { "$here/set-github-secrets.sh" --dir "$work/keys" --slug o/r; }
refuses 'sets no secret before a backup exists' 'back the keys up first' secrets
refuses 'refuses a short passphrase' 'at least 16' "$here/backup-signing-keys.sh" --dir "$work/keys" --out "$work/b.gpg" --passphrase-file "$work/short"
accepts 'writes a backup' "$here/backup-signing-keys.sh" --dir "$work/keys" --out "$work/b.gpg" --passphrase-file "$work/passphrase"
mkdir "$work/restored"
restore() {
  gpg --homedir "$work" --batch --quiet --pinentry-mode loopback --passphrase-file "$work/passphrase" --decrypt "$work/b.gpg" |
    tar -x -C "$work/restored" && cmp "$work/keys/new.p12" "$work/restored/new.p12" && cmp "$work/keys/new.password" "$work/restored/new.password"
}
accepts 'the backup restores the release key' restore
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
  [ "$(wc -l <"$work/argv.log")" -gt 50 ] || return 1
  for secret in "$work"/keys/*.password "$work/passphrase"; do
    if command grep -qF -- "$(cat "$secret")" "$work/argv.log" "$work/prepare.output" "$work/seen"; then return 1; fi
  done
}
"$here/sign-apk.sh" "$work/raw.apk" "$work/again.apk" >"$work/seen" 2>&1 || die 'cannot sign again'
accepts 'no password in any argument list or output' no_password_seen

echo
echo "$passed passed, $failed failed, 0 skipped"
[ "$failed" -eq 0 ] || exit 1
[ "$passed" -eq "$EXPECTED_CASES" ] || die "expected $EXPECTED_CASES cases, ran $passed"
[ -n "$new_cert" ] || die 'no new certificate'
