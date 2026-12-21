// LUMINA 2K26 — Firebase bootstrap (modular SDK, vendored locally for speed and reliability).

import { initializeApp } from '/vendor/firebase/firebase-app.js';
import {
  getAuth,
  connectAuthEmulator,
  setPersistence,
  browserLocalPersistence,
} from '/vendor/firebase/firebase-auth.js';
import {
  initializeFirestore,
  connectFirestoreEmulator,
  persistentLocalCache,
  persistentMultipleTabManager,
} from '/vendor/firebase/firebase-firestore.js';
import { getFunctions, connectFunctionsEmulator } from '/vendor/firebase/firebase-functions.js';
import { loadFirebaseConfig, USE_EMULATORS, FUNCTIONS_REGION } from './config.js';

const config = await loadFirebaseConfig();
export const firebaseConfig = config;
export const app = initializeApp(config);
export const auth = getAuth(app);

// Connect the Auth emulator BEFORE awaiting persistence or triggering any Auth
// operation. On reload Firebase restores the persisted user immediately; if the
// emulator host is not attached yet it refreshes the token against production
// and the restored session is lost.
if (USE_EMULATORS) {
  const authHost = window.location.hostname === 'localhost' ? 'localhost' : '127.0.0.1';
  try {
    connectAuthEmulator(auth, `http://${authHost}:9099`, { disableWarnings: true });
  } catch (_) {}
}

try {
  // Session survives reloads/tabs until explicit sign-out.
  await setPersistence(auth, browserLocalPersistence);
} catch (_) {
  /* ignore */
}

function createFirestore() {
  try {
    // Offline-capable multi-tab cache: reads keep working during network drops.
    return initializeFirestore(app, {
      localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }),
      experimentalAutoDetectLongPolling: true,
    });
  } catch (_) {
    try {
      return initializeFirestore(app, { experimentalAutoDetectLongPolling: true });
    } catch (_e) {
      return initializeFirestore(app, {});
    }
  }
}

export const db = createFirestore();
export const functions = getFunctions(app, FUNCTIONS_REGION);

if (USE_EMULATORS) {
  const host = window.location.hostname === 'localhost' ? 'localhost' : '127.0.0.1';
  try {
    connectFirestoreEmulator(db, host, 8080);
  } catch (_) {}
  try {
    connectFunctionsEmulator(functions, host, 5001);
  } catch (_) {}
  console.info('[LUMINA] Connected to Firebase Emulator Suite on', host);
}
