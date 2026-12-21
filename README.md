# LUMINA 2K26

65964bcfebe16766ace8efa8c6994137a28ad5d5

## Local Emulator Notes

### Start / Restart the Emulator Suite

Always use the wrapper script:

```powershell
npm run emulators
```

`scripts/start-emulators.mjs` starts the emulator suite for `demo-lumina-2k26` with:

- `--import .emulator-data` (when a saved snapshot exists)
- `--export-on-exit .emulator-data`

The snapshot contains Firebase Auth users and Firestore data, including the Super Admin profile, teams, settings, and setup marker.

Press `Ctrl+C` to perform the normal export when stopping the emulator suite.

**Important: Do not start the suite using a bare or old command such as:**

```powershell
firebase emulators:start --only hosting functions firestore auth storage --project demo-lumina-2k26
```

That command starts an empty Auth/Firestore database without importing `.emulator-data`.

As a result, the Super Admin login may fail at Firebase Authentication before reaching the session callable.

Always use the wrapper script to restore the matching Auth and Firestore snapshot.

If an imported Firestore Super Admin profile exists but its Auth user was lost, rerun the same server-only bootstrap using the original environment-supplied values. It repairs only that profile's existing UID and never creates a second Super Admin profile.

### Save a Snapshot Manually

To save a snapshot while the emulator suite is running:

```powershell
firebase emulators:export .emulator-data --project demo-lumina-2k26 --force
```

`.emulator-data/` is intentionally ignored by Git.

Keep a backup of this folder if your local Super Admin data matters.

Deleting `.emulator-data/` starts an empty database and requires the one-time server-side bootstrap again.

### Auth Behavior After an Emulator Restart

After an emulator restart, an existing browser session is returned to the login screen because the Auth emulator invalidates tokens issued by the previous instance.

Sign in again using the existing Super Admin credentials.

The account and Firestore profile are imported from `.emulator-data`, so no bootstrap is required and existing permissions are preserved.