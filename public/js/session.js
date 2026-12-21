// LUMINA 2K26 — authentication helpers for the Admin and Judge portals.
// Login IDs are mapped to synthetic Firebase Auth e-mails; Super Admin uses Gmail.

import { auth } from './firebase.js';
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
import { callFunction, errorMessage } from './api.js';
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

// Session verification failures that are caused by a temporary connectivity or
// server problem. Those must not destroy a valid persisted login: the user can
// simply refresh/retry once the backend is available again.
const TRANSIENT_SESSION_ERRORS = new Set(['NETWORK', 'INTERNAL']);

function authErrorKey(err, context) {
  const code = err && err.code;
  if (CREDENTIAL_ERRORS.includes(code)) return 'auth.invalidCredentials';
  if (code === 'auth/user-disabled') return 'auth.userDisabled';
  if (code === 'auth/too-many-requests') return 'auth.tooManyAttempts';
  // Configuration and transport failures must not be presented as a bad
  // password. This is particularly important locally: a stale or separately
  // started Auth emulator can otherwise look exactly like a credential error.
  if ([
    'auth/network-request-failed',
    'auth/timeout',
    'auth/internal-error',
    'auth/emulator-config-failed',
    'auth/app-not-authorized',
    'auth/invalid-api-key',
  ].includes(code)) return 'auth.networkError';
  if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') return 'auth.popupClosed';
  if (code === 'auth/popup-blocked') return 'auth.popupBlocked';
  if (code === 'auth/operation-not-allowed' || code === 'auth/account-exists-with-different-credential' || code === 'auth/unauthorized-domain') {
    return 'auth.googleFailed';
  }
  return context === 'google' ? 'auth.googleFailed' : 'auth.invalidCredentials';
}

function authFailure(key, cause) {
  const e = new Error(key);
  e.luminaMessage = t(key);
  e.luminaAuthKey = key;
  if (cause && cause.code) e.code = cause.code;
  return e;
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
    try {
      await signOut(auth);
    } catch (_) {}
    const e = new Error('session');
    e.luminaMessage = errorMessage(err);
    throw e;
  }
  const isAdminRole = session.role === 'super' || session.role === 'admin';
  const allowed = portal === 'admin' ? isAdminRole : session.role === 'judge';
  if (!allowed) {
    try {
      await signOut(auth);
    } catch (_) {}
    throw authFailure('auth.wrongPortal');
  }
  recordAuthEvent({ type: 'LOGIN' });
  return session;
}

/**
 * Restores an existing Firebase Auth session on page load. Does not record a
 * new LOGIN event. Returns null when the user is not signed in or fails the
 * portal role check (the local session is signed out in that case).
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
    if (!(err && TRANSIENT_SESSION_ERRORS.has(err.luminaKey))) {
      try {
        await signOut(auth);
      } catch (_) {}
    }
    const e = new Error('session');
    e.luminaMessage = errorMessage(err);
    throw e;
  }
  const isAdminRole = session.role === 'super' || session.role === 'admin';
  const allowed = portal === 'admin' ? isAdminRole : session.role === 'judge';
  if (!allowed) {
    try {
      await signOut(auth);
    } catch (_) {}
    return null;
  }
  return session;
}

export async function signOutNow() {
  try {
    await recordAuthEvent({ type: 'LOGOUT' });
  } catch (_) {}
  try {
    await signOut(auth);
  } catch (_) {}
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
