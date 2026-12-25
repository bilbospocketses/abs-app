# shellcheck shell=bash
# The encrypted key backup and its password in the KDE wallet. Source it after lib.sh.
# The password only ever travels through pipes: never an argument, a file, the environment or a log.

WALLET='kdewallet'
WALLET_FOLDER='Passwords'
WALLET_ENTRY='abs-app-release-key-backup'
WALLET_APP='abs-app-release'
WALLET_PLACEHOLDER='placeholder'

# The home folder of the account, whatever HOME says.
account_home() {
  local home
  home="$(getent passwd "$(id -u)" | cut -d: -f6)" || home=''
  [[ "$home" == /* && "$home" != *$'\n'* && -d "$home" ]] || die 'cannot tell which home folder this account has'
  echo "$home"
}

# Stops unless the wallet can be used without a window opening on the screen.
# The Secret Service knows the real lock state; KWallet's isOpen only says whether a program opened it.
require_open_wallet() {
  local locked home settings
  locked="$(busctl --user --auto-start=no get-property org.freedesktop.secrets \
    "/org/freedesktop/secrets/collection/$WALLET" org.freedesktop.Secret.Collection Locked 2>/dev/null)" ||
    die "cannot reach the KDE wallet '$WALLET'; run this in the desktop session"
  [ "$locked" = 'b false' ] || die "the KDE wallet '$WALLET' is locked; unlock it, then run this again"
  home="$(account_home)" || exit 1
  # The wallet's own service may have been started with another XDG_CONFIG_HOME than this shell.
  for settings in "$home/.config/kwalletrc" "${XDG_CONFIG_HOME:-$home/.config}/kwalletrc"; do
    if [ -f "$settings" ] && command grep -qi '^Prompt on Open=true' "$settings"; then
      die 'the KDE wallet asks before each program uses it, so this would open a window; turn that off first'
    fi
  done
}

wallet_call() {
  busctl --user --auto-start=no call org.kde.kwalletd6 /modules/kwalletd6 org.kde.KWallet "$@" 2>/dev/null
}

# Prints the entry's value; fails when there is none. kwallet-query reports errors on stdout, hence the status check.
wallet_read() {
  local value
  value="$(kwallet-query -f "$WALLET_FOLDER" -r "$WALLET_ENTRY" "$WALLET" 2>/dev/null)" || return 1
  printf '%s\n' "$value"
}

is_backup_password() {
  [[ "$1" =~ ^[0-9a-f]{64}$ ]]
}

# Sets backup_password from the wallet.
load_backup_password() {
  require_open_wallet
  backup_password="$(wallet_read)" || die "the wallet has no entry $WALLET_FOLDER/$WALLET_ENTRY"
  is_backup_password "$backup_password" || die "the wallet entry $WALLET_ENTRY does not hold a backup password"
}

# Makes the password on the first run and keeps it ever after, so no earlier backup is locked out.
create_backup_password() {
  local current missing handle new
  require_open_wallet
  missing="$(wallet_call keyDoesNotExist sss "$WALLET" "$WALLET_FOLDER" "$WALLET_ENTRY")" ||
    die 'the KDE wallet does not answer'
  if current="$(wallet_read)"; then
    [ "$current" = "$WALLET_PLACEHOLDER" ] || return 0
  else
    # Both must say so: an unreadable entry is not a missing one.
    [ "$missing" = 'b true' ] || die "cannot read the wallet entry $WALLET_ENTRY"
    # kwallet-query can only change an entry, so a harmless value creates it first.
    handle="$(wallet_call open sxs "$WALLET" 0 "$WALLET_APP")" || die 'cannot open the KDE wallet'
    [[ "$handle" =~ ^i\ [0-9]+$ ]] || die 'cannot open the KDE wallet'
    [ "$(wallet_call writePassword issss "${handle#i }" "$WALLET_FOLDER" "$WALLET_ENTRY" "$WALLET_PLACEHOLDER" "$WALLET_APP")" = 'i 0' ] ||
      die "cannot create the wallet entry $WALLET_ENTRY"
  fi
  new="$(openssl rand -hex 32)"
  is_backup_password "$new" || die 'cannot create a password'
  printf '%s' "$new" | kwallet-query -f "$WALLET_FOLDER" -w "$WALLET_ENTRY" "$WALLET" >/dev/null 2>&1 ||
    die 'cannot save the password in the KDE wallet'
  [ "$(wallet_read)" = "$new" ] || die 'the KDE wallet did not keep the password'
  echo "Saved a new password in the KDE wallet, entry $WALLET_FOLDER/$WALLET_ENTRY"
}

# backup_gpg GPG_ARGUMENTS...: gpg with the wallet password and a private, temporary home in $work.
backup_gpg() {
  gpg --homedir "$work/gnupg" --batch --quiet --no-tty --pinentry-mode loopback --passphrase-fd 3 "$@" \
    3< <(printf '%s\n' "$backup_password")
}

# Sets work to a private folder in memory that is removed on exit. Call it before the wallet or gpg is used.
make_private_work() {
  [ -n "${XDG_RUNTIME_DIR:-}" ] || die 'XDG_RUNTIME_DIR is not set; run this in the desktop session'
  require_memory "$XDG_RUNTIME_DIR/abs-app-backup"
  umask 077
  work="$(mktemp -d "$XDG_RUNTIME_DIR/abs-app-backup.XXXXXX")" || die 'cannot create a private folder'
  trap remove_private_work EXIT
  mkdir "$work/gnupg"
}
remove_private_work() {
  gpgconf --homedir "$work/gnupg" --kill all >/dev/null 2>&1 || true
  find "$work" -depth -delete
}

# open_backup FILE EMPTY_DIR: unpacks a backup. Needs load_backup_password and make_private_work.
open_backup() {
  local file
  backup_gpg --decrypt "$1" 2>/dev/null | tar -x -C "$2" 2>/dev/null ||
    die 'the backup does not open with the password in the wallet'
  for file in "${KEY_FILES[@]}"; do require_file "$2/$file"; done
}

# check_key KEY_DIR NAME ALIAS CERTIFICATE: the right certificate, and a private key that opens and signs.
check_key() {
  local actual
  actual="$(keystore_cert "$1/$2.p12" "$1/$2.password" "$3")" || die "cannot open the $2 key"
  [ "$actual" = "$4" ] || die "the $2 key's certificate is $actual, expected $4"
  quiet keytool -certreq -keystore "$1/$2.p12" -storepass:file "$1/$2.password" -alias "$3" </dev/null >/dev/null ||
    die "the $2 private key does not work"
  echo "OK: the $2 key works, certificate $actual"
}

# check_keys KEY_DIR: both keys and their history match the certificates from load_certificates.
check_keys() {
  local chain
  check_key "$1" old old "$OLD_CERT_SHA256"
  check_key "$1" new release "$NEW_CERT_SHA256"
  chain="$(key_history "$1/lineage.bin")" || exit 1
  [ "$chain" = "$OLD_CERT_SHA256 $NEW_CERT_SHA256" ] || die 'the key history does not lead from the old key to the new one'
}

# Tells set-github-secrets.sh that these exact keys are in a backup that opens.
mark_backed_up() {
  (cd "$1" && sha256sum "${KEY_FILES[@]}" >backup-verified)
}

# physical_drives FOLDER prints the drives (/dev/sda, ...) under the folder's file system, one per line. It follows
# bind mounts, partitions, encryption and RAID, and fails when it cannot tell, as for a network folder or a disk image.
physical_drives() {
  local source kind uuid devices device member tree drives=''
  read -r source kind uuid < <(findmnt -n -r -v -o SOURCE,FSTYPE,UUID -T "$1") || return 1
  [[ "$source" == /dev/* ]] || return 1
  devices="$source"
  if [ "$kind" = btrfs ]; then
    # It can span several drives, and the kernel lists them all.
    [ -n "$uuid" ] || return 1
    devices=''
    for member in "$KERNEL_ROOT/sys/fs/btrfs/$uuid/devices"/*; do
      [ -e "$member" ] || return 1
      devices+="/dev/$(basename "$member")"$'\n'
    done
  fi
  while IFS= read -r device; do
    [ -n "$device" ] || continue
    tree="$(lsblk -s -n -l -p -o NAME,TYPE "$device")" || return 1
    # Disk images, memory and network block devices look like drives but are none.
    if command grep -qE ' loop$|^/dev/(zram|ram|nbd)[0-9]' <<<"$tree"; then return 1; fi
    device="$(awk '$2 == "disk" { print $1 }' <<<"$tree")"
    [ -n "$device" ] || return 1
    drives+="$device"$'\n'
  done <<<"$devices"
  sort -u <<<"${drives%$'\n'}"
}

# require_drive FILE: stops unless FILE would be on another physical drive than the system and the home folder.
# An unmounted drive's empty folder is on the system drive, so it is refused too.
require_drive() {
  local folder backup system home
  [[ "$1" == /* ]] || die "give the backup's full path, not '$1'"
  folder="$(existing_folder "$1")"
  backup="$(physical_drives "$folder")" || die "cannot tell which drive holds $1"
  system="$(physical_drives /)" || die 'cannot tell which drive holds the system'
  home="$(account_home)" || exit 1
  home="$(physical_drives "$home")" || die 'cannot tell which drive holds the home folder'
  if [ -n "$(comm -12 <(echo "$backup") <(printf '%s\n%s\n' "$system" "$home" | sort -u))" ]; then
    die "$1 is on the same drive as the system or the home folder; is the backup drive mounted?"
  fi
}
