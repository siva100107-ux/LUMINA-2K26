# LUMINA 2K26 — Local Emulator Notes

## Start / restart the emulator suite

Always use the wrapper script:

```powershell
npm run emulators
```

`scripts/start-emulators.mjs` starts the suite for `demo-lumina-2k26` with:

- `--import .emulator-data` (when a saved snapshot exists)
- `--export-on-exit .emulator-data`

That snapshot contains the Firebase Auth users and Firestore data, including the
Super Admin profile, teams, settings, and setup marker. `Ctrl+C` performs the
normal export on exit.

**Do not start the suite with a bare or old command such as:**

```powershell
firebase emulators:start --only hosting functions firestore auth storage --project demo-lumina-2k26
```

That starts an empty Auth/Firestore database without importing `.emulator-data`.
The Super Admin login then fails at Firebase Auth before the session callable.
Use the wrapper to restore the matching Auth and Firestore snapshot. If an
imported Firestore Super Admin profile is present but its Auth user was lost,
rerun the same server-only bootstrap with the original environment-supplied
values: it repairs only that profile's existing UID and never creates a second
Super Admin profile.

To save a snapshot explicitly while the suite is running:

```powershell
firebase emulators:export .emulator-data --project demo-lumina-2k26 --force
```

`.emulator-data/` is intentionally ignored by git; keep a backup of it if the
local Super Admin data matters. Deleting it starts an empty database and
requires the one-time server-side bootstrap again.

## Auth behavior after an emulator restart

After an emulator restart, an existing browser session is returned to the login
screen because the Auth emulator invalidates tokens issued by the previous
instance. Sign in again with the existing Super Admin credentials; the account
and Firestore profile are imported from `.emulator-data`, so no bootstrap is
required and permissions are preserved.
