#!/usr/bin/env bash
# Proves on headless emulators that an installed copy updates across the key change.
#   ANDROID_HOME=... [JAVA_HOME=...] emulator-update-test.sh --work NEW_DIR [--api '24 28 32 33 34 36']
#                                                            [--from OLD.apk --to NEW.apk]
# Without --from and --to it makes small APKs with throwaway keys and also tries updates that must fail.
# With them it updates the first APK to the second, for example v1.0.11 to a new release.
# It starts its own emulators, one at a time, and talks to no other device.
set -uo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
. "$here/lib.sh"
. "$here/tests/common.sh"

work='' levels='24 28 32 33 34 36' from='' to=''
while [ $# -gt 0 ]; do
  [ $# -ge 2 ] || die "missing value for $1"
  case "$1" in
    --work) work="$2" ;;
    --api) levels="$2" ;;
    --from) from="$2" ;;
    --to) to="$2" ;;
    *) die "unknown option $1" ;;
  esac
  shift 2
done
[ -n "$work" ] || die '--work is required'
[ -n "$levels" ] || die '--api is empty'
[ -n "$from" ] && [ -z "$to" ] && die '--from needs --to'
[ -z "$from" ] && [ -n "$to" ] && die '--to needs --from'

sdk="${ANDROID_HOME:?}"
adb="$sdk/platform-tools/adb"
emulator="$sdk/emulator/emulator"
avdmanager="$(find "$sdk/cmdline-tools" -name avdmanager | sort | tail -n 1)"
for tool in "$adb" "$emulator" "$avdmanager"; do [ -x "$tool" ] || die "not found: ${tool:-avdmanager}"; done
port=5580
serial="emulator-$port"
if "$adb" devices | command grep -q "^$serial"; then die "$serial is already running"; fi

# Every image must be there before anything starts: a level that cannot run is a failure, not a skip.
declare -A images
missing=()
for api in $levels; do
  dir="$(find "$sdk/system-images/android-$api" -mindepth 2 -maxdepth 2 -type d -name 'x86*' 2>/dev/null | sort | head -n 1)"
  if [ -n "$dir" ]; then
    images[$api]="system-images;android-$api;$(basename "$(dirname "$dir")");$(basename "$dir")"
  else
    missing+=("system-images;android-$api;google_apis;x86_64")
  fi
done
[ "${#missing[@]}" -eq 0 ] || die "missing emulator images; install with: sdkmanager $(printf "'%s' " "${missing[@]}")"

mkdir "$work" || exit 1
export ANDROID_AVD_HOME="$work/avd"
mkdir "$ANDROID_AVD_HOME"

if [ -n "$from" ]; then
  require_file "$from"
  require_file "$to"
else
  old_cert="$("$here/throwaway-old-key.sh" "$work/old")" || die 'no throwaway key'
  "$here/prepare-signing-keys.sh" --old-keystore "$work/old/debug.keystore" --old-password-file "$work/old/password" \
    --old-cert "$old_cert" --out "$work/keys" || exit 1
  load_keys "$work/keys"
  from="$work/from.apk" to="$work/to.apk"
  make_apk "$work/raw-117.apk" 117 0.13.0-beta
  sign_plain "$work/raw-117.apk" "$from" "$work/keys" old
  make_apk "$work/raw-12.apk" 1000012 1.0.12
  "$here/sign-apk.sh" "$work/raw-12.apk" "$to" || exit 1
  "$here/verify-apk.sh" "$to" 1.0.12 "$work/keys/certificates.env" || exit 1
  make_apk "$work/raw-13.apk" 1000013 1.0.13
  "$here/sign-apk.sh" "$work/raw-13.apk" "$work/next.apk" || exit 1
  make_apk "$work/raw-14.apk" 1000014 1.0.14
  sign_plain "$work/raw-14.apk" "$work/old-only.apk" "$work/keys" old
  # The stranger is a key nobody vouched for.
  "$here/throwaway-old-key.sh" "$work/stranger" >/dev/null || die 'no stranger key'
  mkdir "$work/stranger-keys"
  cp "$work/stranger/debug.keystore" "$work/stranger-keys/old.p12"
  cp "$work/stranger/password" "$work/stranger-keys/old.password"
  sign_plain "$work/raw-14.apk" "$work/stranger.apk" "$work/stranger-keys" old
fi
package="$(apk_field "$from" name)" || exit 1
from_code="$(apk_field "$from" versionCode)" || exit 1
to_code="$(apk_field "$to" versionCode)" || exit 1

passed=0 failed=0
result() {
  if [ "$1" -eq 0 ]; then
    passed=$((passed + 1))
    echo "ok    API $api: $2"
  else
    failed=$((failed + 1))
    echo "FAIL  API $api: $2"
    sed 's/^/      /' "$work/output"
  fi
}
device() { "$adb" -s "$serial" "$@" </dev/null; }
install() { device install "$@" >"$work/output" 2>&1 && command grep -q Success "$work/output"; }
refused_for_signature() {
  if device install -r "$1" >"$work/output" 2>&1 && command grep -q Success "$work/output"; then return 1; fi
  command grep -qE 'UPDATE_INCOMPATIBLE|signatures do not match' "$work/output"
}
# "app id, first install time" stays the same through an update and changes on a reinstall.
identity() {
  device shell dumpsys package "$package" | sed -nE 's/^ *(userId|appId)=([0-9]+).*/\2/p; s/^ *(firstInstallTime=.*)$/\1/p' | sort -u | paste -sd ' '
}
version_is() {
  device shell dumpsys package "$package" >"$work/output" 2>&1
  [ "$(sed -nE 's/^ *versionCode=([0-9]+).*/\1/p' "$work/output" | head -n 1)" = "$1" ]
}

emulator_pid=''
stop_emulator() {
  [ -n "$emulator_pid" ] || return 0
  device emu kill >/dev/null 2>&1 || kill "$emulator_pid" 2>/dev/null
  wait "$emulator_pid" 2>/dev/null
  emulator_pid=''
}
trap stop_emulator EXIT

start_emulator() {
  local waited=0
  echo no | "$avdmanager" create avd -n "abs-$api" -k "${images[$api]}" >"$work/avd-$api.log" 2>&1 ||
    die "cannot create the API $api emulator: $(tail -n 3 "$work/avd-$api.log")"
  "$emulator" -avd "abs-$api" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
    >"$work/emulator-$api.log" 2>&1 </dev/null &
  emulator_pid=$!
  # Ends when Android is up or the emulator has exited; a slow boot is reported, never cut off.
  until [ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] &&
    device shell pm path android >/dev/null 2>&1; do
    kill -0 "$emulator_pid" 2>/dev/null || die "the API $api emulator exited: $(tail -n 5 "$work/emulator-$api.log")"
    sleep 2
    waited=$((waited + 2))
    [ $((waited % 60)) -ne 0 ] || echo "      API $api: still booting after $waited s"
  done
  [ "$(device shell getprop ro.build.version.sdk | tr -d '\r')" = "$api" ] || die "the emulator is not API $api"
}

expected=0
for api in $levels; do
  start_emulator
  if device shell pm path "$package" | command grep -q package:; then die "$package is already on the API $api emulator"; fi

  install "$from" && version_is "$from_code"
  result $? "installs the old-key APK ($from_code)"
  before="$(identity)"
  install -r "$to" && version_is "$to_code"
  result $? "updates to the two-key APK ($to_code)"
  echo "before: $before, after: $(identity)" >"$work/output"
  [ -n "$before" ] && [ "$(identity)" = "$before" ]
  result $? 'the update kept the installed app and its data'
  expected=$((expected + 4))

  if [ -f "$work/next.apk" ]; then
    install -r "$work/next.apk" && version_is 1000013
    result $? 'updates again to the next two-key APK'
    refused_for_signature "$work/stranger.apk"
    result $? 'refuses an update from an unknown key'
    if [ "$api" -ge "$ROTATION_MIN_SDK" ]; then
      refused_for_signature "$work/old-only.apk"
      result $? 'refuses to go back to the old key alone'
    else
      install -r "$work/old-only.apk" && version_is 1000014
      result $? 'still accepts the old key alone, as Android 12L and older only know that one'
    fi
    expected=$((expected + 3))
  fi

  device uninstall "$package" >"$work/output" 2>&1
  install "$to" && version_is "$to_code"
  result $? 'installs the two-key APK on a clean device'
  stop_emulator
done

echo
echo "$passed passed, $failed failed, 0 skipped"
[ "$failed" -eq 0 ] || exit 1
[ "$expected" -gt 0 ] && [ "$passed" -eq "$expected" ] || die "expected $expected checks, ran $passed"
