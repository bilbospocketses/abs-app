#!/usr/bin/env bash
# Makes a stand-in Android SDK for testing emulator-update-test.sh:  fake-sdk.sh NEW_DIR SCRIPTS_DIR RUN_ID API...
# RUN_ID is a number that ends up in the command line of every stand-in that hangs, to tell this run's from others.
# Its adb follows Android's signature rules, using what apksigner says each API level sees.
# Files in NEW_DIR/state make it misbehave: stall-boot, hang-server, ignore-stop, and hang-adb, which holds the adb
# command that never returns. state/calls lists the adb commands so far, state/ports has the ports the emulator got, and
# state/adb-emu has the ADB_EMU the adb server got.
set -euo pipefail
sdk="$1" scripts="$2" run_id="$3"
shift 3
mkdir -p "$sdk/platform-tools" "$sdk/emulator" "$sdk/cmdline-tools/latest/bin" "$sdk/state"
for api in "$@"; do mkdir -p "$sdk/system-images/android-$api/google_apis/x86_64"; done

{
  printf '#!/usr/bin/env bash\nst="%s" run_id="%s"\n. "%s/lib.sh"\n' "$sdk/state" "$run_id" "$scripts"
  cat <<'STUB'
case "$*" in
  *'server nodaemon')
    echo "${ADB_EMU-not set}" >"$st/adb-emu"
    # timing: allow -- stands in for a server that never gets ready; the supervisor ends it, nothing waits for its time
    [ ! -e "$st/hang-server" ] || exec sleep "98760.$run_id"
    exec python3 -m http.server "$ANDROID_ADB_SERVER_PORT" --bind 127.0.0.1 --directory "$st" ;;
  devices) echo 'List of devices attached'; exit ;;
esac
[ "$1 $2" = '-s emulator-5640' ] || { echo "wrong device: $*" >&2; exit 9; }
shift 2
echo "$*" >>"$st/calls"
# timing: allow -- stands in for a call that never returns; the supervisor ends it, nothing waits for its time
[ ! -e "$st/hang-adb" ] || [ "$(cat "$st/hang-adb")" != "$*" ] || exec sleep "98761.$run_id"
case "$*" in
  'shell getprop sys.boot_completed') [ -e "$st/stall-boot" ] || echo 1 ;;
  'shell getprop ro.build.version.sdk') cat "$st/api" ;;
  'shell pm path android') echo package:/system ;;
  'shell pm path '*) [ ! -e "$st/apk" ] || echo package:/data/app ;;
  'shell dumpsys package '*)
    [ -e "$st/apk" ] || exit 0
    printf '    userId=10123\n    versionCode=%s minSdk=24\n    firstInstallTime=%s\n' "$(apk_field "$st/apk" versionCode)" "$(cat "$st/first")" ;;
  uninstall*) rm -f "$st/apk"; echo Success ;;
  install*)
    file="${!#}" api="$(cat "$st/api")"
    if [ -e "$st/apk" ]; then
      was="$(signer_at "$st/apk" "$api")" now="$(signer_at "$file" "$api")" chain=''
      if [ "$was" != "$now" ]; then
        [ "$api" -lt 33 ] || chain="$(quiet "$(build_tool apksigner)" lineage --in "$file" --print-certs 2>/dev/null)"
        [[ "$chain" == *"$was"* ]] || { echo 'Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures do not match]'; exit 1; }
      fi
    else
      echo "$RANDOM$RANDOM" >"$st/first"
    fi
    cp "$file" "$st/apk"
    echo Success ;;
  *) echo "unexpected: $*" >&2; exit 9 ;;
esac
STUB
} >"$sdk/platform-tools/adb"

{
  printf '#!/usr/bin/env bash\nst="%s" run_id="%s"\n' "$sdk/state" "$run_id"
  cat <<'STUB'
rm -f "$st/apk"
echo "${2#abs-}" >"$st/api"
echo "$3 $4 $ANDROID_ADB_SERVER_PORT" >"$st/ports"
echo booting
[ ! -e "$st/ignore-stop" ] || trap '' TERM
# timing: allow -- stands in for an emulator that never boots; the supervisor ends it, nothing waits for its time
[ ! -e "$st/stall-boot" ] || exec sleep "98762.$run_id"
while :; do sleep 0.2; done # like a real emulator, never quite idle
STUB
} >"$sdk/emulator/emulator"

printf '#!/usr/bin/env bash\nexit 0\n' >"$sdk/cmdline-tools/latest/bin/avdmanager"
chmod +x "$sdk/platform-tools/adb" "$sdk/emulator/emulator" "$sdk/cmdline-tools/latest/bin/avdmanager"
