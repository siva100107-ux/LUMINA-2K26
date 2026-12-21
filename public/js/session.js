// LUMINA 2K26 — authentication helpers for the Admin and Judge portals.
// Login IDs are mapped to synthetic Firebase Auth e-mails; Super Admin uses Gmail.

import { auth } from './firebase.js';
import { USE_EMULATORS } from './config.js';
import {
  signInWithEmailAndPassword,
  signInWithPopup,
  GoogleAuthProvider,
  signOut,
  sendPasswordResetEmail,
  EmailAuthProvider,
  reauthenticateWithCredential,
  updatePassword,
  linkWithCredential,
} from '/vendor/firebase/firebase-auth.js';
import { callFunction } from './api.js';
import { t } from './i18n.js';

export const ADMIN_EMAIL_DOMAIN = 'admin.lumina2k26.app';

export function normalizeLoginId(value) {
  return String(value || '').trim().toLowerCase();
}

export function adminEmailFor(loginId) {
  const id = normalizeLoginId(loginId);
  return id.includes('@') ? id : `${id}@${ADMIN_EMAIL_DOMAIN}`;
}


export function isValidEmail(value) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(value || '').trim());
}

export function isValidLoginId(value) {
  return /^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/.test(String(value || '').trim());
}

const CREDENTIAL_ERRORS = [
  'auth/invalid-credential',
  'auth/wrong-password',
  'auth/user-not-found',
  'auth/invalid-email',
  'auth/missing-password',
  'auth/invalid-login-credentials',
];

// Auth configuration / transport failures. These must never be presented as
// an incorrect Admin ID or password.
const AUTH_UNAVAILABLE_ERRORS = new Set([
  'auth/network-request-failed',
  'auth/timeout',
  'auth/internal-error',
  'auth/emulator-config-failed',
  'auth/app-not-authorized',
  'auth/invalid-api-key',
  'auth/api-key-not-valid.-please-pass-a-valid-api-key.',
  'auth/configuration-not-found',
  'auth/operation-not-allowed',
  'auth/operation-not-supported-in-this-environment',
  'auth/web-storage-unsupported',
  'auth/missing-app-credential',
  'auth/invalid-app-credential',
  'auth/app-deleted',
  'auth/unauthorized-domain',
]);

// Session verification failures that are caused by a temporary connectivity or
// server problem. Those must not destroy a valid persisted login: the user can
// simply refresh/retry once the backend is available again.
const TRANSIENT_SESSION_KEYS = new Set([
  'NETWORK',
  'FUNCTIONS_UNAVAILABLE',
  'INTERNAL',
  'TOO_MANY_REQUESTS',
]);

function isOffline() {
  return typeof navigator !== 'undefined' && navigator.onLine === false;
}

function authErrorKey(err, context) {
  const code = err && err.code;
  if (context === 'google') {
    if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'auth.popupClosed';
    if (code === 'auth/popup-blocked') return 'auth.popupBlocked';
    if (code === 'auth/too-many-requests') return 'auth.tooManyAttempts';
    if (code === 'auth/user-disabled') return 'auth.userDisabled';
    if (CREDENTIAL_ERRORS.includes(code)) return 'auth.invalidCredentials';
    if (AUTH_UNAVAILABLE_ERRORS.has(code) || isOffline()) {
      return isOffline() ? 'auth.networkError' : 'auth.authUnavailable';
    }
    return 'auth.googleFailed';
  }
  if (code === 'auth/user-disabled') return 'auth.userDisabled';
  if (code === 'auth/too-many-requests') return 'auth.tooManyAttempts';
  // In local emulator mode, a missing Auth user almost always means the emulator
  // was started without importing .emulator-data (or the demo account was not
  // bootstrapped). Give an actionable hint instead of a generic wrong-password
  // message. Never use this branch outside emulator mode.
  if (USE_EMULATORS && code === 'auth/user-not-found') {
    return 'auth.emulatorAccountMissing';
  }
  if (CREDENTIAL_ERRORS.includes(code)) return 'auth.invalidCredentials';
  if (AUTH_UNAVAILABLE_ERRORS.has(code)) {
    return isOffline() ? 'auth.networkError' : 'auth.authUnavailable';
  }
  if (isOffline()) return 'auth.networkError';
  // Unknown Auth failures are service/configuration failures, never a
  // wrong-password verdict.
  return 'auth.authUnavailable';
}

function authFailure(key, cause) {
  const e = new Error(key);
  e.luminaMessageKey = key;
  e.luminaMessage = t(key);
  if (cause && cause.code) e.code = cause.code;
  if (cause && cause.luminaKey) e.luminaKey = cause.luminaKey;
  return e;
}

async function safeSignOut() {
  try {
    await signOut(auth);
  } catch (_) {
    /* ignore */
  }
}

function isTransientSessionError(err) {
  if (!err) return false;
  if (err.luminaKey && TRANSIENT_SESSION_KEYS.has(err.luminaKey)) return true;
  const code = err.code || '';
  if (
    code === 'functions/unavailable' ||
    code === 'functions/deadline-exceeded' ||
    code === 'functions/internal' ||
    code === 'auth/network-request-failed' ||
    code === 'auth/timeout'
  ) {
    return true;
  }
  if (isOffline()) return true;
  return /network|offline|failed to fetch|load failed|fetch failed|fetcherror|timeout/i.test(String(err.message || ''));
}

// Maps a Cloud Functions / session callable failure to a distinct, user-safe
// localized message key. Never exposes backend error text or stack traces.
function sessionFailureKey(err) {
  const key = err && err.luminaKey;
  const raw = err && err.code;
  const message = String((err && err.message) || '');
  if (key === 'PROFILE_MISSING') return 'errors.PROFILE_MISSING';
  if (key === 'ACCOUNT_DISABLED') return 'errors.ACCOUNT_DISABLED';
  if (key === 'AUTH_ACCOUNT_MISSING') return 'errors.AUTH_ACCOUNT_MISSING';
  if (key === 'PERMISSION_DENIED' || key === 'FORBIDDEN') return 'auth.wrongPortal';
  if (key === 'TOO_MANY_REQUESTS' || raw === 'functions/resource-exhausted') return 'auth.tooManyAttempts';
  // Only a browser that actually reports being offline is a network error.
  // While the browser is online, a failed callable request means the Functions
  // backend could not be reached (emulator/service unavailable).
  if (isOffline()) return 'auth.networkError';
  if (
    key === 'FUNCTIONS_UNAVAILABLE' ||
    key === 'NETWORK' ||
    raw === 'functions/unavailable' ||
    raw === 'functions/deadline-exceeded' ||
    raw === 'functions/internal' ||
    /failed to fetch|load failed|fetch failed|networkerror|network request|timeout/i.test(message)
  ) {
    return 'auth.functionsUnavailable';
  }
  if (
    key === 'UNAUTHENTICATED' ||
    key === 'AUTH_REQUIRED' ||
    key === 'INTERNAL' ||
    key === 'VALIDATION' ||
    raw === 'functions/unknown' ||
    raw === 'functions/unimplemented'
  ) {
    return 'auth.sessionValidationFailed';
  }
  return 'auth.sessionValidationFailed';
}

function portalAllows(session, portal) {
  const isAdminRole = session && (session.role === 'super' || session.role === 'admin');
  return portal === 'admin' ? !!isAdminRole : !!session && session.role === 'judge';
}

/** Fire-and-forget audit event (never blocks sign-in). */
export function recordAuthEvent(payload) {
  return callFunction('recordAuthEvent', payload).catch(() => ({ ok: false }));
}

// ---------------------------------------------------------------------------
// Credential sign-in
// ---------------------------------------------------------------------------
export async function signInAdmin(loginId, password) {
  const id = normalizeLoginId(loginId);
  if (!id || !password) throw authFailure('auth.missingFields');
  if (id.includes('@')) {
    if (!isValidEmail(id)) throw authFailure('errors.INVALID_EMAIL');
  } else if (!isValidLoginId(id)) {
    throw authFailure('errors.INVALID_LOGIN_ID');
  }
  try {
    const cred = await signInWithEmailAndPassword(auth, adminEmailFor(id), password);
    return cred.user;
  } catch (err) {
    if (CREDENTIAL_ERRORS.includes(err && err.code)) {
      recordAuthEvent({ type: 'FAILED_LOGIN', loginId: id, role: 'admin' });
    }
    throw authFailure(authErrorKey(err, 'admin'), err);
  }
}

export async function signInWithGoogle() {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  try {
    const cred = await signInWithPopup(auth, provider);
    return cred.user;
  } catch (err) {
    throw authFailure(authErrorKey(err, 'google'), err);
  }
}

// ---------------------------------------------------------------------------
// Session verification (server-side role resolution)
// ---------------------------------------------------------------------------
export async function fetchSession() {
  return callFunction('session');
}

/**
 * Called right after a successful sign-in. Verifies the server-side role and
 * rejects accounts that do not belong to the requested portal.
 */
export async function completeSignIn(portal) {
  let session;
  try {
    session = await fetchSession();
  } catch (err) {
    // A new sign-in attempt cannot be trusted until the server confirms the
    // role, so clear the Firebase Auth session on every verification failure.
    await safeSignOut();
    throw authFailure(sessionFailureKey(err), err);
  }
  if (!portalAllows(session, portal)) {
    await safeSignOut();
    throw authFailure('auth.wrongPortal');
  }
  recordAuthEvent({ type: 'LOGIN' });
  return session;
}

/**
 * Restores an existing Firebase Auth session on page load. Does not record a
 * new LOGIN event. Returns null when the user is not signed in. A valid session
 * for the wrong portal is signed out and reported as unauthorized. Transient
 * verification failures keep the persisted Firebase session intact so the user
 * can retry without losing their login.
 */
export async function restoreSession(portal) {
  // Firebase restores persisted sessions asynchronously; wait for Auth to
  // finish initialising before deciding whether a session exists.
  try {
    if (auth && typeof auth.authStateReady === 'function') await auth.authStateReady();
  } catch (_) {
    /* ignore */
  }
  const user = auth.currentUser;
  if (!user) return null;
  let session;
  try {
    session = await fetchSession();
  } catch (err) {
    // Only clear the persisted login when the server actually rejected it
    // (e.g. ACCOUNT_DISABLED / AUTH_REQUIRED). A network outage or transient
    // server error during startup must keep the browser session intact.
    if (!isTransientSessionError(err)) await safeSignOut();
    throw authFailure(sessionFailureKey(err), err);
  }
  if (!portalAllows(session, portal)) {
    await safeSignOut();
    throw authFailure('auth.wrongPortal');
  }
  return session;
}

export async function signOutNow() {
  // Try to record the audit event while the Auth token is still available,
  // but never let a slow/unavailable backend block clearing the local session.
  const audit = recordAuthEvent({ type: 'LOGOUT' }).catch(() => {});
  await Promise.race([
    audit,
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ]);
  await safeSignOut();
}

// ---------------------------------------------------------------------------
// Password reset & change
// ---------------------------------------------------------------------------
export async function sendSuperResetEmail(email) {
  const value = String(email || '').trim().toLowerCase();
  if (!isValidEmail(value)) throw authFailure('auth.resetEmailInvalid');
  try {
    await sendPasswordResetEmail(auth, value);
    return true;
  } catch (err) {
    if (err && err.code === 'auth/user-not-found') return true; // do not reveal account existence
    if (err && err.code === 'auth/too-many-requests') throw authFailure('auth.tooManyAttempts');
    if (err && err.code === 'auth/network-request-failed') throw authFailure('auth.networkError');
    throw authFailure('auth.resetEmailInvalid');
  }
}

export async function changeOwnPassword(currentPassword, newPassword) {
  const user = auth.currentUser;
  if (!user) throw authFailure('auth.sessionExpired');
  const hasPassword = (user.providerData || []).some((p) => p.providerId === 'password');
  try {
    if (hasPassword) {
      if (!currentPassword) throw authFailure('pf.currentRequired');
      const cred = EmailAuthProvider.credential(user.email, currentPassword);
      await reauthenticateWithCredential(user, cred);
      await updatePassword(user, newPassword);
    } else {
      // Google-recovered Super Admin: add a password provider to the account.
      const cred = EmailAuthProvider.credential(user.email, newPassword);
      await linkWithCredential(user, cred);
    }
  } catch (err) {
    if (err && err.luminaMessage) throw err;
    const code = err && err.code;
    if (code === 'auth/wrong-password' || code === 'auth/invalid-credential' || code === 'auth/requires-recent-login') {
      throw authFailure('pf.reauthFailed');
    }
    if (code === 'auth/weak-password') throw authFailure('pf.passwordWeak');
    if (code === 'auth/too-many-requests') throw authFailure('auth.tooManyAttempts');
    if (code === 'auth/network-request-failed') throw authFailure('auth.networkError');
    if (code === 'auth/credential-already-in-use' || code === 'auth/email-already-in-use' || code === 'auth/provider-already-linked') {
      // Password provider exists after all — plain update is enough.
      try {
        await updatePassword(user, newPassword);
      } catch (e2) {
        throw authFailure(e2 && e2.code === 'auth/requires-recent-login' ? 'pf.reauthFailed' : 'pf.passwordWeak', e2);
      }
    } else {
      throw authFailure('pf.passwordWeak', err);
    }
  }
  recordAuthEvent({ type: 'PASSWORD_CHANGE' });
  return true;
}
