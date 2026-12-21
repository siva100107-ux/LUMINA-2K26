'use strict';

const admin = require('firebase-admin');
// Read FieldValue/Timestamp from the dedicated subpath rather than
// admin.firestore.*: the Functions Emulator proxies the root firebase-admin
// module, and bound namespace functions lose their static properties there.
const { FieldValue, Timestamp } = require('firebase-admin/firestore');

if (!admin.apps.length) {
  admin.initializeApp();
}

const db = admin.firestore();
// ignoreUndefinedProperties is safe for optional fields like descriptions.
try {
  db.settings({ ignoreUndefinedProperties: true });
} catch (_) {
  // Settings can only be applied once per process.
}

const auth = admin.auth();

module.exports = { admin, db, auth, FieldValue, Timestamp };
