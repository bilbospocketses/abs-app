#!/usr/bin/env bash
# Proves on headless emulators that an installed copy updates across the key change.
#   ANDROID_HOME=... [JAVA_HOME=...] emulator-update-test.sh --work NEW_DIR [--api '24 28 32 33 34 36']
#                                                            [--from OLD.apk --to NEW.apk]
# Without --from and --to it makes small APKs with throwaway keys and also tries updates that must fail.
# With them it updates the first APK to the second, for example v1.0.11 to a new release.
# It starts its own adb server and emulators, one at a time, and talks to no other device. Each program runs under
# supervise.py, which ends it when it makes no progress and proves that it ended.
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
# Every adb server on this machine takes over emulators it finds on ports 5554 to 5585. The emulator accepts up to 5682,
# and above 5585 only the server that ANDROID_ADB_SERVER_PORT names finds it, because the emulator reports to that one.
port=5640
serial="emulator-$port"
port_is_open() { (: <"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }
# An emulator has its port and the next one. The test's adb server would not find one that is there already.
for taken in "$port" $((port + 1)); do
  if port_is_open "$taken"; then die "port $taken is in use, perhaps by another emulator; this test needs it"; fi
done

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
  export RUNNER_TEMP="$work" # like the workflow: these keys are throwaway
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
  check_stuck
  if [ "$1" -eq 0 ]; then
    passed=$((passed + 1))
    echo "ok    API $api: $2"
  else
    failed=$((failed + 1))
    echo "FAIL  API $api: $2"
    sed 's/^/      /' "$work/output"
  fi
}
stuck="$work/stuck.log"
# Not a function: started in the background, $! must be supervise.py itself, not a shell around it.
supervise=("$here/tests/supervise.py" --record "$stuck" --label)
device() { "${supervise[@]}" "adb $*" -- "$adb" -s "$serial" "$@" </dev/null; }
# A stuck program is reported from inside pipes and conditions too, so its record is checked after each step.
check_stuck() { [ ! -s "$stuck" ] || die "$(cat "$stuck")"; }
is_running() { [[ " $(jobs -pr | tr '\n' ' ')" == *" $1 "* ]]; }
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

# stop PID: ends a background supervise.py and what it holds, by force if needed. Its status 125 means no proof.
stop() {
  local status=0
  kill -TERM "$1" 2>/dev/null
  wait "$1" || status=$?
  [ "$status" -ne 125 ]
}
emulator_pid='' server_pid=''
stop_everything() {
  local status=$? pid
  trap - EXIT
  for pid in $emulator_pid $server_pid; do
    if ! stop "$pid"; then
      cat "$stuck" >&2
      status=1
    fi
  done
  exit "$status"
}
trap stop_everything EXIT
trap 'exit 130' INT TERM

# An adb server of its own, held like every other program: adb would otherwise leave one running in the background.
# It ignores USB devices and does not look for devices on the network. With ADB_EMU=0 it does not look for emulators on
# ports 5555 to 5585 either, where it would find those of others. The test's own emulator reports to it.
export ADB_MDNS_AUTO_CONNECT=0 ADB_EMU=0
ANDROID_ADB_SERVER_PORT=5038
while port_is_open "$ANDROID_ADB_SERVER_PORT"; do ANDROID_ADB_SERVER_PORT=$((ANDROID_ADB_SERVER_PORT + 1)); done
export ANDROID_ADB_SERVER_PORT
"${supervise[@]}" 'adb server' --service-port "$ANDROID_ADB_SERVER_PORT" -- "$adb" --one-device "$serial" server nodaemon >"$work/adb-server.log" 2>&1 </dev/null &
server_pid=$!
until port_is_open "$ANDROID_ADB_SERVER_PORT"; do
  check_stuck
  is_running "$server_pid" || die "the adb server did not start: $(tail -n 5 "$work/adb-server.log")"
  sleep 0.2
done

start_emulator() {
  local waited=0 version
  echo no | "${supervise[@]}" 'avdmanager' -- "$avdmanager" create avd -n "abs-$api" -k "${images[$api]}" >"$work/avd-$api.log" 2>&1 ||
    die "cannot create the API $api emulator: $(tail -n 3 "$work/avd-$api.log")"
  "${supervise[@]}" "API $api emulator" -- "$emulator" -avd "abs-$api" -port "$port" -no-window -no-audio -no-boot-anim -no-snapshot -gpu swiftshader_indirect \
    >"$work/emulator-$api.log" 2>&1 </dev/null &
  emulator_pid=$!
  # Ends when Android is up or the emulator has ended, stuck or not; a slow boot is reported, never cut off.
  until [ "$(device shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = 1 ] &&
    device shell pm path android >/dev/null 2>&1; do
    check_stuck
    is_running "$emulator_pid" || die "the API $api emulator exited: $(tail -n 5 "$work/emulator-$api.log")"
    sleep 2
    waited=$((waited + 2))
    [ $((waited % 60)) -ne 0 ] || echo "      API $api: still booting after $waited s"
  done
  version="$(device shell getprop ro.build.version.sdk | tr -d '\r')"
  check_stuck
  [ "$version" = "$api" ] || die "the emulator is not API $api"
}

expected=0
for api in $levels; do
  start_emulator
  installed="$(device shell pm path "$package")"
  check_stuck
  [[ "$installed" != *package:* ]] || die "$package is already on the API $api emulator"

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
  check_stuck
  install "$to" && version_is "$to_code"
  result $? 'installs the two-key APK on a clean device'
  stop "$emulator_pid" || die "$(cat "$stuck")"
  emulator_pid=''
done

echo
echo "$passed passed, $failed failed, 0 skipped"
[ "$failed" -eq 0 ] || exit 1
[ "$expected" -gt 0 ] && [ "$passed" -eq "$expected" ] || die "expected $expected checks, ran $passed"
