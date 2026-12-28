# Releasing the Android TV fork

GitHub builds, signs and publishes every release from a tag (`.github/workflows/release.yml`). Do not upload an APK built on a workstation: the provenance attestation says GitHub built it.

## Make a release

The keys are set up since December 2026, and v1.0.12 was the first release made this way. After a change to the signing, go through "After a change to the signing" below before you push a tag.

1. In a PR, rename `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] — date`, and put a new empty `## [Unreleased]` above it. That section becomes the release notes.

   In the same PR, bring `THIRD-PARTY-NOTICES.md` up to date. The app carries it, and it names every part by others with its version and license. The list of Android libraries comes from the newest "Build APK" run on `android-tv-dpad-navigation`, because only Gradle knows it:

   ```bash
   gh run download <run id> --repo bilbospocketses/abs-app --name release-parts --dir android/app/build/third-party
   npm ci && npm run generate
   node scripts/third-party-notices.mjs write
   ```

   If it says that a part is new or that a license changed, look the license up at the part's own source, correct `scripts/third-party-parts.json`, and run `write` again. Commit both files, then merge the PR.
2. Do a dry run: Actions, Release, Run workflow, and enter `X.Y.Z`. It builds the app, signs it with throwaway keys and publishes nothing. Its APK is only for looking at; it cannot update an installed copy.
3. Tag the merge commit and push the tag:

   ```bash
   git -c tag.gpgsign=false tag android-tv-vX.Y.Z <commit>
   git push origin android-tv-vX.Y.Z
   ```

4. When the run is green, check the release:

   ```bash
   gh release download android-tv-vX.Y.Z --repo bilbospocketses/abs-app --pattern '*.apk'
   gh attestation verify abs-android-tv-release-X.Y.Z.apk --repo bilbospocketses/abs-app
   ```

Never move a pushed tag. The repo's tag rule blocks deleting one and force-pushing it. If a run fails for a reason outside the code, rerun it. If the code has to change, release the next version number.

The workflow refuses to publish when a secret is missing, the tag is not on the default branch, the tag and `CHANGELOG.md` name different versions, `THIRD-PARTY-NOTICES.md` is not up to date or not in the APK, a certificate is not the expected one, or the version code does not rise.

## Versions

The version comes from the tag. The version code is `X * 1000000 + Y * 1000 + Z`, so 1.0.12 is 1000012 and 1.1.0 is 1001000. Upstream's own number (117 for 0.13.0, 121 for 0.14.2) does not matter: the release build replaces it. `Y` and `Z` go up to 999.

Released apps show the fork's version in the side drawer, in Android's app info and in the app's log, and in the server's session list. No code depends on its format. Local and PR builds keep upstream's version from `build.gradle` and `package.json`, need no secrets, and are signed with the machine's debug key. Because of that, a local build cannot be installed over a released one: uninstall the app first.

## The two keys

Every release carries two signatures (Android key rotation, APK Signature Scheme v3.1):

| Android | API level | Checks |
| --- | --- | --- |
| 7.0 to 12L | 24 to 32 | the old key, as before |
| 13 and later | 33 and up | the new release key, vouched for by the old one |

Both groups update normally. Android supports rotation from version 9, but its documentation advises against using it before 13, so `apksigner` switches at 13 by default and so do we.

**Every release needs both keys for as long as the app supports Android 12L or older, so both are stored on GitHub.** Losing either one means some users can no longer update.

`scripts/release/certificates.env` holds the two expected certificates. The keys are in the GitHub environment `release`, which only `android-tv-v*` tags can use.

A Dependabot PR that changes `release.yml` or `scripts/release/` never merges itself, even for a patch: the release job runs those files next to the keys, so a person reviews it.

## After a change to the signing

This is for a change to the keys, `scripts/release/` or `release.yml`. Do it in this order:

1. Do a dry run.
2. Sign its `unsigned-apk` with the real keys (`with-signing-keys.sh`, below) and run `emulator-update-test.sh` from the last release to that APK, on Android 7 to 16. This must pass before the tag.

Only a real tag shows that the secrets reach the `sign` job, that the attestation is made, and that the release is published. If the code is at fault there, that version number is lost.

The first time you use "Re-run all jobs", check that the run can upload its APK again.

## Set up the keys (once)

This is done. Do not run it again for this app: a new key would lock out every user on Android 13 and later. It stays here for a fork with its own keys.

One command creates the release key, backs up both keys, checks the backup, and stores the keys on GitHub. It never prints a password. Run it in the desktop session with the KDE wallet unlocked:

```bash
export ANDROID_HOME=~/Android/Sdk JAVA_HOME=/path/to/jdk
BACKUP=<backup drive>/<folder>/release-keys.tar.gpg

scripts/release/setup-signing.sh --old-keystore <old keystore> --old-password-file <file> \
  --backup "$BACKUP" --slug bilbospocketses/abs-app
```

`BACKUP` must be on another physical drive than the system and the home folder, in a folder that is not uploaded anywhere.

Then commit the `NEW_CERT_SHA256` line it prints to `scripts/release/certificates.env`. Until that is merged, the workflow refuses every release tag.

If it stops before the backup is written, nothing is lost: run it again. If it said the backup is not proven, run it again with another name for `--backup`, set `BACKUP` to that name for the command below, and leave the old file and its `.certificates.env` where they are until the new setup has said it is done. If a power cut left a backup without its `.certificates.env`, nothing was lost either: run the setup with another backup name, and set `BACKUP` to it. If it stops later, at GitHub, do not run it again. Finish from the backup, as often as needed; this also holds when you pressed Ctrl-C or closed the terminal:

```bash
scripts/release/with-signing-keys.sh --file "$BACKUP" --certificates "$BACKUP.certificates.env" -- \
  scripts/release/set-github-secrets.sh --slug bilbospocketses/abs-app --dir
```

If GitHub ever loses the keys, the backup is the only copy: keep it, and give GitHub the keys again with the same command.

`$BACKUP.certificates.env` also holds the `NEW_CERT_SHA256` line. GitHub shows the same value as the variable `RELEASE_NEW_CERT_SHA256` of the environment `release`; the scripts use it to refuse any other key.

## The backup

GitHub never gives a secret back, so the backup is the only copy of the keys that you can read. Its password is in the KDE wallet, entry `Passwords/abs-app-release-key-backup`, and the backup is useless without it.

If the backup is lost, do not run the setup again: GitHub still has the keys and signs releases with them, and a new key would lock out every user on Android 13 and later.

The scripts never open a window. If the wallet is locked, they stop and say so: unlock it and run them again.

Check at any time that the backup opens and holds the expected, working keys (once `NEW_CERT_SHA256` is committed):

```bash
scripts/release/check-signing-backup.sh --file "$BACKUP"
```

To use the keys on the workstation, let one command have them. It gets the key folder as its last argument. This signs an APK without publishing anything, for example the `unsigned-apk` of a dry run:

```bash
scripts/release/with-signing-keys.sh --file "$BACKUP" -- scripts/release/sign-apk.sh unsigned.apk signed.apk
```

## Where the unencrypted keys can go

`setup-signing.sh`, `with-signing-keys.sh` and `check-signing-backup.sh` keep the keys in memory, in a systemd session that may not use the swap file and writes no core dumps, and remove them before that session ends. The scripts they call refuse to work on unencrypted keys anywhere else.

That does not cover:

- the old keystore and its password file, which stay where they are
- the wallet's own programs, which hold the backup's password outside the session
- anything you copy to the clipboard
- hibernation, which writes all memory to the disk, and a crash report of Java itself
- a script ended with `kill -9`, which leaves the keys in memory that can be swapped, until you delete the folder `$XDG_RUNTIME_DIR/abs-app-signing.*` or log out
- programs that run as you or as root during the session, which can read the keys

The scripts guard against accidents on your own machine, not against someone who controls it or its shell settings.

## Tests

- `scripts/release/tests/run-tests.sh NEW_DIR` tests the scripts with throwaway keys. Every release run starts with it.
- `scripts/release/tests/emulator-update-test.sh --work NEW_DIR` installs and updates on emulators from API 24 to 36. Add `--from OLD.apk --to NEW.apk` to test real APKs, for example the last release and a dry run's APK signed as shown above. A program that makes no progress for five minutes is ended and fails the test; slow ones are left alone. Run it after any change to the signing.
