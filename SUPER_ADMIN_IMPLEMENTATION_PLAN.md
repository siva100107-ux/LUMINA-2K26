# LUMINA 2K26 Super Admin implementation plan

## Current state

- Preserve the landing page, route shell, Judge portal, public leaderboard,
  ceremony, Firebase Hosting configuration, Firestore rules, and public
  mirror architecture.
- Existing Cloud Functions already implement authenticated CRUD, permissions,
  scoring transactions/version conflicts, results releases and locks, audit
  logs, notifications, recycle recovery/expiry, backups, and public mirrors.
- The missing implementation is the authenticated Admin Console UI. The
  current `/admin` route only renders three statistics.
- `bootstrapSuperAdmin` is currently an unauthenticated callable and must not
  remain available in production.

## Implementation steps

1. Secure the initial Super Admin lifecycle.
   - Refactor the existing setup logic in `functions/src/accounts.js` into an
     internal server-side bootstrap service.
   - Create the synthetic Auth identity from the supplied Admin ID on the
     server (`lumina@admin.lumina2k26.app`); persist `adminId` and `loginId`
     only, never the password.
   - Add `functions/scripts/bootstrap-super-admin.js`, which requires
     `LUMINA_SUPER_ADMIN_ID` and `LUMINA_SUPER_ADMIN_PASSWORD` environment
     variables. It will retain the existing transactional setup guard,
     initial eight teams, settings, public setup state, and activity record.
   - Remove the public bootstrap callable from `functions/index.js`.
   - Invoke the script with the requested values only in the local secure
     process environment, then verify a second invocation is rejected.

2. Implement the Admin Console without duplicating data or domain logic.
   - Add `public/js/admin/console.js` as the authenticated shell controller,
     mounted by `adminDashboard()` in `public/js/routes.js`.
   - Reuse `public/js/admin/store.js` for all role-scoped realtime data,
     `public/js/ui.js` for dialogs/toasts, `public/js/reports.js` for exports,
     and `public/js/lib/scoring.js` for standings/progress.
   - Create focussed Admin view modules under `public/js/admin/views/` for:
     overview; teams; events; judges; admins; assignments; scores;
     leaderboard; final-results; reports; operations (logs, recycle, backups,
     settings); and profile/security.
   - Use the existing premium shell, table, matrix, report, and mobile CSS.
     Extend only missing styles/translations.

3. Wire every privileged action exclusively through existing callable
   Functions.
   - Use create/update/delete callables for teams/events/judges/admins and
     `assignJudge` for assignments.
   - Use `editScore` with the score `version` as `expectedVersion`, showing a
     clear conflict workflow rather than silently overwriting.
   - Use results/recycle/backup/settings/notification callables for those
     views. Surface server-side permission errors in the UI.
   - Filter the sidebar by the verified session permissions, but keep Cloud
     Functions and Firestore Rules as the authority.

4. Preserve and verify security.
   - Retain direct-client-write denial in `firestore.rules`.
   - Keep synthetic Auth e-mail mappings only in session helpers/server
     constants; no password or credential literal belongs in frontend,
     Firestore, source, or logs.
   - Keep public reads limited to `public*` mirrors and private data scoped by
     verified user role.

5. Add verification coverage.
   - Add emulator integration coverage for bootstrap idempotence, wrong-role
     rejection, assignment and scoring restrictions, score conflict handling,
     final-release/lock lifecycle, recycle recovery, and backups.
   - Add a Playwright flow for super-admin login/logout/session restoration,
     each Admin view, navigation, permission-restricted Normal Admin behavior,
     responsive layout, and public read-only routes.
   - Run the full Firebase Emulator Suite (Hosting, Functions, Auth,
     Firestore, Storage) against the demo project before claiming completion.

## Critical files

- `functions/src/accounts.js`
- `functions/index.js`
- `functions/scripts/bootstrap-super-admin.js` (new)
- `public/js/routes.js`
- `public/js/admin/console.js` (new)
- `public/js/admin/views/*.js` (new)
- `public/js/admin/store.js`
- `public/js/ui.js`, `public/js/reports.js`, `public/js/lib/scoring.js`
- `public/js/locales/en.js`, `public/js/locales/ta.js`
- `public/css/app.css`
