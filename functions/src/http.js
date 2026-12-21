'use strict';

const { onCall, HttpsError } = require('firebase-functions/v2/https');
const { REGION } = require('./constants');

/**
 * Wraps every privileged callable with uniform authentication and error
 * handling. Handlers must still perform their own role/permission checks.
 */
function callable(handler, { auth = true } = {}) {
  return onCall({ region: REGION, cors: true, maxInstances: 40 }, async (request) => {
    try {
      if (auth && (!request.auth || !request.auth.uid)) {
        throw new HttpsError('unauthenticated', 'Sign in is required', { code: 'AUTH_REQUIRED' });
      }
      return await handler(request);
    } catch (err) {
      if (err instanceof HttpsError) throw err;
      console.error('Unhandled callable error:', err);
      throw new HttpsError('internal', 'Unexpected server error', { code: 'INTERNAL' });
    }
  });
}

module.exports = { callable };
