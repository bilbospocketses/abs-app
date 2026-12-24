# shellcheck shell=bash
# The encrypted key backup and its password in the KDE wallet. Source it after lib.sh.
# The password only ever travels through pipes: never an argument, a file, the environment or a log.

WALLET='kdewallet'
WALLET_FOLDER='Passwords'
WALLET_ENTRY='abs-app-release-key-backup'
WALLET_APP='abs-app-release'
WALLET_PLACEHOLDER='placeholder'

# Stops unless the wallet can be used without a window opening on the screen.
# The Secret Service knows the real lock state; KWallet's isOpen only says whether a program opened it.
require_open_wallet() {
  local locked settings="${XDG_CONFIG_HOME:-$HOME/.config}/kwalletrc"
  locked="$(busctl --user --auto-start=no get-property org.freedesktop.secrets \
    "/org/freedesktop/secrets/collection/$WALLET" org.freedesktop.Secret.Collection Locked 2>/dev/null)" ||
    die "cannot reach the KDE wallet '$WALLET'; run this in the desktop session"
  [ "$locked" = 'b false' ] || die "the KDE wallet '$WALLET' is locked; unlock it, then run this again"
  if [ -f "$settings" ] && command grep -qi '^Prompt on Open=true' "$settings"; then
    die 'the KDE wallet asks before each program uses it, so this would open a window; turn that off first'
  fi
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

# Sets work to a private folder that is removed on exit; in the desktop session it is in memory, not on a disk.
make_private_work() {
  umask 077
  work="$(mktemp -d "${XDG_RUNTIME_DIR:-${TMPDIR:-/tmp}}/abs-app-backup.XXXXXX")" || die 'cannot create a private folder'
  trap remove_private_work EXIT
  mkdir "$work/gnupg"
}
remove_private_work() {
  gpgconf --homedir "$work/gnupg" --kill all >/dev/null 2>&1 || true
  find "$work" -depth -delete
}

# require_drive FILE: stops when FILE would be on the system disk, which is also what an unmounted drive's
# empty folder looks like.
require_drive() {
  local folder drive home
  [[ "$1" == /* ]] || die "give the backup's full path, not '$1'"
  folder="$(dirname "$1")"
  while [ ! -d "$folder" ]; do folder="$(dirname "$folder")"; done
  drive="$(findmnt -n -o TARGET -T "$folder")" || die "cannot tell which drive holds $1"
  home="$(findmnt -n -o TARGET -T "$HOME")" || die 'cannot tell which drive holds the home folder'
  if [ "$drive" = / ] || [ "$drive" = "$home" ]; then
    die "$1 is not on a separate drive; is the backup drive mounted?"
  fi
}
