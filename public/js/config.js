// LUMINA 2K26 — configuration loader.
//
// Production (Firebase Hosting): `/__/firebase/init.json` is served automatically
// by Firebase Hosting with the real project configuration, so no secrets need
// to live in this repository.
//
// Local development: when the app is opened on localhost/127.0.0.1 it connects
// to the Firebase Emulator Suite (project demo-lumina-2k26).
//
// If you host the static files somewhere other than Firebase Hosting, fill in
// PROD_FALLBACK below with your Firebase web app config. (Firebase web API keys
// are public identifiers, not secrets — access is controlled by Security Rules
// and Cloud Functions.)

const PROD_FALLBACK = {
  apiKey: '',
  authDomain: 'lumina-2k26.firebaseapp.com',
  projectId: 'lumina-2k26',
  storageBucket: 'lumina-2k26.firebasestorage.app',
  messagingSenderId: '',
  appId: '',
};

const EMULATOR_PROJECT = 'demo-lumina-2k26';

function isLocalHost() {
  const h = window.location.hostname;
  return h === 'localhost' || h === '127.0.0.1' || h === '[::1]' || h === '::1';
}

export const USE_EMULATORS =
  typeof window !== 'undefined' &&
  (isLocalHost() || new URLSearchParams(window.location.search).has('emu'));

export const FUNCTIONS_REGION = 'asia-south1';

export async function loadFirebaseConfig() {
  if (typeof window !== 'undefined' && window.__LUMINA_CONFIG__) {
    return window.__LUMINA_CONFIG__;
  }
  // Firebase Hosting injects this endpoint for the connected project.
  try {
    const res = await fetch('/__/firebase/init.json', { cache: 'no-store' });
    if (res.ok) {
      const json = await res.json();
      if (json && json.projectId) {
        if (USE_EMULATORS) {
          return { ...json, projectId: EMULATOR_PROJECT };
        }
        return json;
      }
    }
  } catch (_) {
    /* not hosted on Firebase Hosting */
  }
  if (USE_EMULATORS) {
    return {
      apiKey: 'demo-api-key',
      authDomain: `${EMULATOR_PROJECT}.firebaseapp.com`,
      projectId: EMULATOR_PROJECT,
      storageBucket: `${EMULATOR_PROJECT}.appspot.com`,
      messagingSenderId: '000000000000',
      appId: '1:000000000000:web:0000000000000000000000',
    };
  }
  if (!PROD_FALLBACK.apiKey) {
    console.error(
      'LUMINA 2K26: Firebase config is missing. Deploy to Firebase Hosting (auto-config) or set PROD_FALLBACK in public/js/config.js.'
    );
  }
  return PROD_FALLBACK;
}
