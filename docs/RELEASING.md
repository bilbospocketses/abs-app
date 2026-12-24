# Releasing the Android TV fork

GitHub builds, signs and publishes every release from a tag (`.github/workflows/release.yml`). Do not upload an APK built on a workstation: the provenance attestation says GitHub built it.

## Make a release

1. In a PR, rename `## [Unreleased]` in `CHANGELOG.md` to `## [X.Y.Z] — date`, and put a new empty `## [Unreleased]` above it. That section becomes the release notes. Merge the PR.
2. Do a dry run: Actions, Release, Run workflow, and enter `X.Y.Z`. It builds the app, signs it with throwaway keys and publishes nothing. Its APK is only for looking at; it cannot update an installed copy.
3. Tag the merge commit and push the tag:

   ```bash
   git -c tag.gpgsign=false tag android-tv-vX.Y.Z <commit>
   git push origin android-tv-vX.Y.Z
   ```

4. When the run is green, check the release: `gh attestation verify abs-android-tv-release-X.Y.Z.apk --repo bilbospocketses/abs-app`

A pushed tag cannot be moved or deleted. If a run fails for a reason outside the code, rerun it. If the code has to change, release the next version number.

The workflow refuses to publish when a secret is missing, the tag is not on the default branch, the tag and `CHANGELOG.md` name different versions, a certificate is not the expected one, or the version code does not rise.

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

## Set up the keys (once)

These commands never print a password. `KEYS` must be a new folder. It must be in memory, as below, so that no disk or nightly backup holds the unencrypted keys; the scripts refuse anything else. It is gone after a logout or restart, and the encrypted backup brings it back.

`BACKUP` is a file on the backup drive, in a folder that is not uploaded anywhere.

```bash
export ANDROID_HOME=~/Android/Sdk JAVA_HOME=/path/to/jdk
KEYS="$XDG_RUNTIME_DIR/abs-app-signing"
BACKUP=<backup drive>/<folder>/release-keys.tar.gpg

# 1. Create the release key and the old key's proof for it.
scripts/release/prepare-signing-keys.sh --old-keystore <old keystore> --old-password-file <file> --out "$KEYS"

# 2. Back everything up to the backup drive. The backup is opened again as a check.
scripts/release/backup-signing-keys.sh --dir "$KEYS" --out "$BACKUP"

# 3. Create the GitHub environment and its five secrets.
scripts/release/set-github-secrets.sh --dir "$KEYS" --slug bilbospocketses/abs-app
```

Then commit the `NEW_CERT_SHA256` line that step 1 printed to `scripts/release/certificates.env`. Until that is merged, the workflow refuses every release tag.

GitHub never gives a secret back, so the backup is the only copy once `KEYS` is deleted.

## The backup

Step 2 refuses a file on the same physical drive as the system or the home folder. It makes the password and keeps it in the KDE wallet, entry `Passwords/abs-app-release-key-backup`. The backup is useless without that entry.

The scripts never open a window. If the wallet is locked, they stop and say so: unlock it and run them again.

Check at any time that the backup opens and holds the expected, working keys (once `NEW_CERT_SHA256` is committed):

```bash
scripts/release/check-signing-backup.sh --file "$BACKUP"
```

To restore the keys to a new folder in memory:

```bash
scripts/release/restore-signing-keys.sh --file "$BACKUP" --out "$KEYS"
```

## Tests

- `scripts/release/tests/run-tests.sh NEW_DIR` tests the scripts with throwaway keys. Every release run starts with it.
- `scripts/release/tests/emulator-update-test.sh --work NEW_DIR` installs and updates on emulators from API 24 to 36. Add `--from OLD.apk --to NEW.apk` to test real APKs. A program that makes no progress for five minutes is ended and fails the test; slow ones are left alone. Run it before the first release with the new key, and after any change to the signing.

To test a real update before the first tag, download `unsigned-apk` from a dry run and sign it on the workstation. Nothing is published:

```bash
scripts/release/sign-apk.sh unsigned.apk signed.apk "$KEYS"
```
