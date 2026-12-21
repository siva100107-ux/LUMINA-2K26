'use strict';

// One-time server-only setup. Supply values through the process environment;
// credentials are deliberately not present in source, public code, or Firestore.
const fs = require('fs');
const path = require('path');

const adminId = process.env.LUMINA_SUPER_ADMIN_ID;
const password = process.env.LUMINA_SUPER_ADMIN_PASSWORD;
const fullName = process.env.LUMINA_SUPER_ADMIN_NAME || 'LUMINA Super Admin';

if (!adminId || !password) throw new Error('Set LUMINA_SUPER_ADMIN_ID and LUMINA_SUPER_ADMIN_PASSWORD.');

// The demo project only exists inside the Firebase Emulator Suite. Point the
// Admin SDK at the same emulator ports the app uses (firebase.json) so the
// bootstrap account is created in the running Auth/Firestore emulators rather
// than failing against production or landing in a different instance.
const projectId = process.env.GCLOUD_PROJECT || process.env.LUMINA_PROJECT_ID || 'demo-lumina-2k26';
const ports = { auth: 9099, firestore: 8080 };
try {
  const cfg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', '..', 'firebase.json'), 'utf8'));
  if (cfg.emulators && cfg.emulators.auth && cfg.emulators.auth.port) ports.auth = cfg.emulators.auth.port;
  if (cfg.emulators && cfg.emulators.firestore && cfg.emulators.firestore.port) ports.firestore = cfg.emulators.firestore.port;
} catch (_) {
  /* fall back to default emulator ports */
}

// Real (non-demo) projects target production unless emulator hosts are set
// explicitly. Demo projects are emulator-only and must always use emulators.
const useEmulators = projectId.startsWith('demo-') || process.env.LUMINA_USE_EMULATORS === '1';
if (useEmulators) {
  if (!process.env.FIRESTORE_EMULATOR_HOST) process.env.FIRESTORE_EMULATOR_HOST = `127.0.0.1:${ports.firestore}`;
  if (!process.env.FIREBASE_AUTH_EMULATOR_HOST) process.env.FIREBASE_AUTH_EMULATOR_HOST = `127.0.0.1:${ports.auth}`;
}

const admin = require('firebase-admin');
if (!admin.apps.length) admin.initializeApp({ projectId });

const { bootstrapInitialSuperAdmin } = require('../src/accounts');

console.error(
  `[bootstrap] Target: ${useEmulators ? 'Firebase Emulators' : 'Production'} | project: ${projectId}` +
    (useEmulators
      ? ` | auth: ${process.env.FIREBASE_AUTH_EMULATOR_HOST} | firestore: ${process.env.FIRESTORE_EMULATOR_HOST}`
      : '')
);

bootstrapInitialSuperAdmin({ adminId, password, fullName })
  .then((result) => console.log(JSON.stringify({ ok: true, ...result })))
  .catch((error) => { console.error(error && error.message ? error.message : error); process.exitCode = 1; });
