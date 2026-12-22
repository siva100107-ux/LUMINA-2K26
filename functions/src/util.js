'use strict';

const crypto = require('crypto');
const { HttpsError } = require('firebase-functions/v2/https');
const {
  MAX_MARKS,
  MIN_MARKS,
  MAX_DECIMALS,
  PERMISSION_KEYS,
  EVENT_CATEGORIES,
  DEFAULT_EVENT_CATEGORY,
  canonicalEventCategory,
} = require('./constants');

// ---------------------------------------------------------------------------
// Errors
// ---------------------------------------------------------------------------
/**
 * Throws an HttpsError with a stable machine-readable error code in `details`
 * so the browser can show a localized, user-friendly message.
 */
function fail(httpCode, code, message, extra = {}) {
  throw new HttpsError(httpCode, message || code, { code, ...extra });
}

// ---------------------------------------------------------------------------
// Primitive validators
// ---------------------------------------------------------------------------
function requireString(value, field, { min = 1, max = 200 } = {}) {
  if (typeof value !== 'string') {
    fail('invalid-argument', 'VALIDATION', `${field} must be text`, { field });
  }
  const out = value.trim();
  if (out.length < min || out.length > max) {
    fail('invalid-argument', 'VALIDATION', `${field} must be ${min}-${max} characters`, { field });
  }
  return out;
}

function normalizeLoginId(value, field = 'loginId') {
  const raw = requireString(value, field, { min: 3, max: 24 });
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{2,23}$/.test(raw)) {
    fail('invalid-argument', 'INVALID_LOGIN_ID', `${field} may only contain letters, numbers, dot, dash and underscore (3-24 chars)`, { field });
  }
  return raw.toLowerCase();
}

/** Department ID is the human-facing Judge identifier (Name + Department ID). */
function normalizeDepartmentId(value, field = 'departmentId') {
  const out = requireString(value, field, { min: 1, max: 64 });
  if (/[\u0000-\u001f\u007f]/.test(out)) {
    fail('invalid-argument', 'VALIDATION', `${field} contains invalid characters`, { field });
  }
  return out;
}

/** Case-insensitive uniqueness key for Department ID. */
function departmentIdKey(value) {
  return String(value || '').trim().toLowerCase();
}

/** Validates an event category; omitted values fall back to the default. */
function normalizeEventCategory(value, { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return null;
    return DEFAULT_EVENT_CATEGORY;
  }
  const canonical = canonicalEventCategory(value);
  if (!canonical) {
    fail('invalid-argument', 'VALIDATION', `category must be one of: ${EVENT_CATEGORIES.join(', ')}`, { field: 'category' });
  }
  return canonical;
}

function validatePassword(value, field = 'password') {
  if (typeof value !== 'string' || value.length < 8 || value.length > 128) {
    fail('invalid-argument', 'WEAK_PASSWORD', 'Password must be 8-128 characters', { field });
  }
  if (!/[A-Za-z]/.test(value) || !/[0-9]/.test(value)) {
    fail('invalid-argument', 'WEAK_PASSWORD', 'Password must contain at least one letter and one number', { field });
  }
  return value;
}

// ---------------------------------------------------------------------------
// Judge access codes (passwordless judge selection / verification)
// ---------------------------------------------------------------------------
const ACCESS_CODE_LENGTH = 6;

/** Generates a random 6-digit numeric access code. */
function generateAccessCode() {
  return String(crypto.randomInt(0, 1000000)).padStart(ACCESS_CODE_LENGTH, '0');
}

/** Salted scrypt hash of a judge access code. The plaintext is never stored. */
function hashAccessCode(code) {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(String(code), salt, 32);
  return { accessSalt: salt.toString('hex'), accessHash: derived.toString('hex') };
}

/** Constant-time verification of a judge access code against its stored hash. */
function verifyAccessCode(code, saltHex, hashHex) {
  if (typeof code !== 'string' || typeof saltHex !== 'string' || typeof hashHex !== 'string') return false;
  try {
    const salt = Buffer.from(saltHex, 'hex');
    const expected = Buffer.from(hashHex, 'hex');
    if (!salt.length || !expected.length) return false;
    const derived = crypto.scryptSync(code, salt, expected.length);
    return derived.length === expected.length && crypto.timingSafeEqual(derived, expected);
  } catch (_) {
    return false;
  }
}

function isValidAccessCodeFormat(value) {
  return /^[0-9]{6}$/.test(String(value || '').trim());
}

function normalizeEmail(value, field = 'email', { optional = false } = {}) {
  if (value === undefined || value === null || value === '') {
    if (optional) return '';
    fail('invalid-argument', 'VALIDATION', `${field} is required`, { field });
  }
  const email = requireString(value, field, { min: 5, max: 254 }).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(email)) {
    fail('invalid-argument', 'INVALID_EMAIL', `${field} is not a valid e-mail address`, { field });
  }
  return email;
}

/**
 * Validates the optional fields sent to create/update entities. Only known keys
 * are copied, unknown keys are ignored (prevents mass assignment).
 */
function normalizePermissions(input, base = {}) {
  if (input === undefined || input === null) return null;
  if (typeof input !== 'object' || Array.isArray(input)) {
    fail('invalid-argument', 'VALIDATION', 'permissions must be an object');
  }
  const out = {};
  for (const key of PERMISSION_KEYS) {
    const value = Object.prototype.hasOwnProperty.call(input, key) ? input[key] : base[key];
    if (value !== undefined && typeof value !== 'boolean') {
      fail('invalid-argument', 'VALIDATION', `permission ${key} must be true or false`);
    }
    out[key] = value === true;
  }
  return out;
}

function validateMarks(raw, allowDecimals) {
  let n;
  if (typeof raw === 'number') {
    n = raw;
  } else if (typeof raw === 'string' && raw.trim() !== '') {
    n = Number(raw.trim());
  } else {
    fail('invalid-argument', 'INVALID_MARKS', 'Marks must be a number');
  }
  if (!Number.isFinite(n)) {
    fail('invalid-argument', 'INVALID_MARKS', 'Marks must be a number');
  }
  if (n < MIN_MARKS || n > MAX_MARKS) {
    fail('invalid-argument', 'MARKS_OUT_OF_RANGE', `Marks must be between ${MIN_MARKS} and ${MAX_MARKS}`, { min: MIN_MARKS, max: MAX_MARKS });
  }
  if (!allowDecimals) {
    if (!Number.isInteger(n)) {
      fail('invalid-argument', 'DECIMALS_NOT_ALLOWED', 'Decimal marks are not enabled for this competition');
    }
    return n;
  }
  const factor = Math.pow(10, MAX_DECIMALS);
  const rounded = Math.round(n * factor) / factor;
  if (Math.abs(rounded - n) > 1e-9) {
    fail('invalid-argument', 'INVALID_MARKS', `At most ${MAX_DECIMALS} decimal places are allowed`);
  }
  return rounded === 0 ? 0 : rounded; // normalize -0 / 45.00 to clean numbers
}

function clampString(value, max = 300) {
  if (value === undefined || value === null) return '';
  return String(value).trim().slice(0, max);
}

function cleanColor(value) {
  if (value === undefined || value === null || value === '') return null;
  const c = String(value).trim();
  return /^#[0-9a-fA-F]{6}$/.test(c) ? c : null;
}

// ---------------------------------------------------------------------------
// Time helpers (competition timezone: Asia/Kolkata, fixed UTC+05:30)
// ---------------------------------------------------------------------------
const IST_OFFSET_MS = 330 * 60 * 1000;

function istParts(date = new Date()) {
  const d = new Date(date.getTime() + IST_OFFSET_MS);
  const p = (n) => String(n).padStart(2, '0');
  return {
    date: `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`,
    time: `${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`,
    iso: date.toISOString(),
    epochMs: date.getTime(),
  };
}

// ---------------------------------------------------------------------------
// Scoring / ranking helpers (pure — unit tested)
// ---------------------------------------------------------------------------
function compareTeamsForDisplay(a, b) {
  const orderA = Number.isFinite(a.order) ? a.order : 1e9;
  const orderB = Number.isFinite(b.order) ? b.order : 1e9;
  if (orderA !== orderB) return orderA - orderB;
  return String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' });
}

/**
 * Standard competition ranking ("1224"): teams with identical totals share the
 * same rank and the next rank is skipped. There is NO automatic tie-breaker.
 * Ties are only ordered alphabetically for stable display.
 */
function computeRanks(rows) {
  const sorted = [...rows].sort(
    (a, b) => b.total - a.total || String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' })
  );
  let previousTotal = null;
  let currentRank = 0;
  return sorted.map((row, index) => {
    if (previousTotal === null || row.total !== previousTotal) {
      currentRank = index + 1;
      previousTotal = row.total;
    }
    return { ...row, rank: currentRank };
  });
}

/**
 * Builds the immutable snapshot that is published as Final Results.
 * Pending events are never included in totals. Zero marks ARE included.
 */
function buildResultsSnapshot({ competitionName, teams, events, scores, generatedAt = new Date() }) {
  // Only active events take part in an official release. Inactive events keep
  // their stored scores but are excluded from the snapshot until re-activated.
  const sortedEvents = [...events]
    .filter((ev) => ev.active !== false)
    .sort(compareTeamsForDisplay)
    .map((ev) => ({
      id: ev.id,
      name: ev.name,
      category: canonicalEventCategory(ev.category) || DEFAULT_EVENT_CATEGORY,
      active: true,
      maxMarks: Number.isFinite(ev.maxMarks) ? ev.maxMarks : MAX_MARKS,
      minMarks: Number.isFinite(ev.minMarks) ? ev.minMarks : MIN_MARKS,
      order: Number.isFinite(ev.order) ? ev.order : 0,
    }));

  const markIndex = new Map();
  for (const score of scores) {
    markIndex.set(`${score.teamId}::${score.eventId}`, score.marks);
  }

  const rows = [...teams]
    .sort(compareTeamsForDisplay)
    .map((team) => {
      const marks = {};
      let total = 0;
      let pendingEvents = 0;
      let completedEvents = 0;
      for (const ev of sortedEvents) {
        const m = markIndex.get(`${team.id}::${ev.id}`);
        if (typeof m === 'number' && Number.isFinite(m)) {
          marks[ev.id] = m;
          total += m;
          completedEvents += 1;
        } else {
          marks[ev.id] = null;
          pendingEvents += 1;
        }
      }
      return {
        id: team.id,
        name: team.name,
        marks,
        total: Math.round(total * 100) / 100,
        pendingEvents,
        completedEvents,
        totalEvents: sortedEvents.length,
      };
    });

  const ranked = computeRanks(rows).map((row) => ({
    ...row,
    // A team with pending events has no official rank yet.
    rank: row.pendingEvents > 0 ? null : row.rank,
  }));

  // Standings sorted by rank (unranked / pending teams last, stable name order).
  ranked.sort((a, b) => {
    if (a.rank === null && b.rank === null) return compareTeamsForDisplay(
      rows.find((r) => r.id === a.id),
      rows.find((r) => r.id === b.id)
    );
    if (a.rank === null) return 1;
    if (b.rank === null) return -1;
    return a.rank - b.rank || String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' });
  });

  return {
    competitionName,
    generatedAt: generatedAt.toISOString(),
    events: sortedEvents,
    teams: ranked,
    teamCount: ranked.length,
    eventCount: sortedEvents.length,
    complete: ranked.length > 0 && sortedEvents.length > 0 && ranked.every((t) => t.pendingEvents === 0),
  };
}

/**
 * Computes per-event standings from scores (used by Judge completion view and
 * event-wise reports). Pending teams are listed last without a rank.
 */
function computeEventStandings(teams, scores) {
  const markByTeam = new Map();
  for (const score of scores) markByTeam.set(score.teamId, score.marks);
  const rows = teams.map((team) => {
    const marks = markByTeam.has(team.id) ? markByTeam.get(team.id) : null;
    return { teamId: team.id, name: team.name, marks, pending: marks === null, total: marks === null ? 0 : marks };
  });
  const scored = computeRanks(rows.filter((r) => !r.pending));
  const pendingRows = rows.filter((r) => r.pending).map((r) => ({ ...r, rank: null }));
  return [...scored, ...pendingRows];
}

// ---------------------------------------------------------------------------
// Safe public projections
// ---------------------------------------------------------------------------
function publicAdmin(uid, data) {
  return {
    uid,
    adminId: data.adminId || '',
    loginId: data.loginId || data.adminId || '',
    fullName: data.fullName || data.name || '',
    role: data.role === 'super' ? 'super' : 'admin',
    email: data.email || '',
    recoveryEmail: data.recoveryEmail || '',
    permissions: normalizePermissions(data.permissions, {}) || {},
    active: data.active !== false,
    createdAt: data.createdAt || null,
  };
}

function publicJudge(uid, data) {
  return {
    uid,
    judgeId: data.judgeId || '',
    loginId: data.loginId || data.judgeId || '',
    name: data.name || '',
    departmentId: data.departmentId || '',
    contactEmail: data.contactEmail || '',
    email: data.email || '',
    active: data.active !== false,
    createdAt: data.createdAt || null,
  };
}

function publicSafeSettings(settings = {}) {
  return {
    competitionName: settings.competitionName || 'LUMINA 2K26',
    allowDecimals: settings.allowDecimals === true,
    judgingOpen: settings.judgingOpen === true,
    leaderboardVisible: settings.leaderboardVisible !== false,
    backupEnabled: settings.backupEnabled !== false,
    timezone: settings.timezone || 'Asia/Kolkata',
  };
}

module.exports = {
  fail,
  requireString,
  normalizeLoginId,
  normalizeDepartmentId,
  departmentIdKey,
  validatePassword,
  generateAccessCode,
  hashAccessCode,
  verifyAccessCode,
  isValidAccessCodeFormat,
  ACCESS_CODE_LENGTH,
  normalizeEmail,
  normalizePermissions,
  normalizeEventCategory,
  validateMarks,
  clampString,
  cleanColor,
  istParts,
  compareTeamsForDisplay,
  computeRanks,
  buildResultsSnapshot,
  computeEventStandings,
  publicAdmin,
  publicJudge,
  publicSafeSettings,
};
