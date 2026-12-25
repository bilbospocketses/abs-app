# shellcheck shell=bash
# Shared by run-tests.sh and emulator-update-test.sh. Needs lib.sh and $work.

# make_apk FILE VERSION_CODE VERSION_NAME [PACKAGE] [APPLICATION_ATTRIBUTES]: a tiny installable APK, unsigned.
# MIN_SDK sets another minSdkVersion than 24.
make_apk() {
  local aapt2 jar="${ANDROID_HOME:?}/platforms/android-35/android.jar"
  aapt2="$(build_tool aapt2)" || exit 1
  require_file "$jar"
  printf '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="%s"><application android:hasCode="false" %s/></manifest>' \
    "${4:-$PACKAGE_NAME}" "${5:-}" >"$work/AndroidManifest.xml"
  "$aapt2" link -o "$1" --manifest "$work/AndroidManifest.xml" -I "$jar" \
    --min-sdk-version "${MIN_SDK:-24}" --target-sdk-version 35 --version-code "$2" --version-name "$3" ||
    die "cannot make test APK $1"
}

# sign_plain IN OUT KEY_DIR old|new: one key, no history.
sign_plain() {
  local apksigner
  apksigner="$(build_tool apksigner)" || exit 1
  quiet "$apksigner" sign --in "$1" --out "$2" --ks "$3/$4.p12" --ks-pass "file:$3/$4.password" ||
    die "cannot make $2"
}

# load_keys KEY_DIR: gives sign-apk.sh the secrets the workflow would.
load_keys() {
  RELEASE_OLD_KEYSTORE_B64="$(base64 -w0 "$1/old.p12")"
  RELEASE_OLD_KEYSTORE_PASSWORD="$(cat "$1/old.password")"
  RELEASE_NEW_KEYSTORE_B64="$(base64 -w0 "$1/new.p12")"
  RELEASE_NEW_KEYSTORE_PASSWORD="$(cat "$1/new.password")"
  RELEASE_LINEAGE_B64="$(base64 -w0 "$1/lineage.bin")"
  export RELEASE_OLD_KEYSTORE_B64 RELEASE_OLD_KEYSTORE_PASSWORD RELEASE_NEW_KEYSTORE_B64 RELEASE_NEW_KEYSTORE_PASSWORD RELEASE_LINEAGE_B64
}

# copy_scripts FROM TO KERNEL_ROOT copies the release scripts and makes the copy read the kernel's files below
# KERNEL_ROOT. The scripts themselves have no switch for that. Exactly that one line may differ, or the tests would
# not be about the real scripts.
copy_scripts() {
  local line="KERNEL_ROOT='$3'"
  [ "$(cat "$1"/*.sh | command grep 'KERNEL_ROOT=')" = "KERNEL_ROOT=''" ] ||
    die "the scripts must set KERNEL_ROOT exactly once, to the real system"
  cp -r "$1" "$2" || die 'cannot copy the scripts'
  sed -i "s|^KERNEL_ROOT=''\$|$line|" "$2/lib.sh"
  [ "$(diff "$1/lib.sh" "$2/lib.sh" | command grep '^[<>]')" = "< KERNEL_ROOT=''"$'\n'"> $line" ] ||
    die 'the copied lib.sh differs in more or less than the KERNEL_ROOT line'
  [ "$(LC_ALL=C diff -rq "$1" "$2")" = "Files $1/lib.sh and $2/lib.sh differ" ] ||
    die 'the copy differs from the scripts in another file'
}
