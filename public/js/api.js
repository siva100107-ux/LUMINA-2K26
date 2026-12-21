// LUMINA 2K26 — Cloud Functions callable wrapper with localized error mapping.

import { httpsCallable } from '/vendor/firebase/firebase-functions.js';
import { functions } from './firebase.js';
import { t, hasKey } from './i18n.js';

const FIREBASE_FALLBACKS = {
  'functions/unauthenticated': 'UNAUTHENTICATED',
  'functions/permission-denied': 'PERMISSION_DENIED',
  'functions/not-found': 'NOT_FOUND',
  'functions/already-exists': 'ALREADY_EXISTS',
  'functions/invalid-argument': 'VALIDATION',
  'functions/failed-precondition': 'VALIDATION_FAILED',
  'functions/resource-exhausted': 'TOO_MANY_REQUESTS',
  'functions/unavailable': 'NETWORK',
  'functions/deadline-exceeded': 'NETWORK',
  'functions/internal': 'INTERNAL',
  'functions/unknown': 'INTERNAL',
  'functions/data-loss': 'INTERNAL',
  'functions/aborted': 'INTERNAL',
  'functions/out-of-range': 'VALIDATION',
  'functions/unimplemented': 'INTERNAL',
};

/** Returns a stable machine error code (matching `errors.<CODE>` locale keys). */
export function errorKey(err) {
  const details = err && typeof err === 'object' ? err.details : null;
  if (details && typeof details === 'object' && typeof details.code === 'string') {
    if (hasKey(`errors.${details.code}`)) return details.code;
  }
  const code = err && err.code;
  if (typeof code === 'string' && FIREBASE_FALLBACKS[code]) return FIREBASE_FALLBACKS[code];
  if (code === 'auth/network-request-failed') return 'NETWORK';
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return 'NETWORK';
  if (typeof code === 'string' && code.startsWith('auth/')) return 'UNAUTHENTICATED';
  if (err && /network|failed to fetch|offline/i.test(String(err.message || ''))) return 'NETWORK';
  return 'INTERNAL';
}

export function errorMessage(err) {
  return t(`errors.${errorKey(err)}`);
}

export function errorDetails(err) {
  return (err && typeof err === 'object' && err.details) || {};
}

/**
 * Calls a Cloud Function and returns its result data.
 * On failure the original error is re-thrown with `luminaKey` and `luminaMessage` attached.
 */
export async function callFunction(name, data = {}) {
  try {
    const fn = httpsCallable(functions, name);
    const result = await fn(data);
    return result.data;
  } catch (err) {
    const key = errorKey(err);
    try {
      err.luminaKey = key;
      err.luminaMessage = t(`errors.${key}`);
    } catch (_) {
      /* error may be frozen */
    }
    throw err;
  }
}
