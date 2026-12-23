'use strict';

// Judge Department ID rules (pure helpers — no Firebase dependency):
//   {DEPARTMENT}-{YEAR}-{SERIAL}  e.g. CS-2K27-01
// Department codes are fixed, the competition year is the NEXT calendar year
// in Asia/Kolkata, and the serial number is one global sequence per year.

const DEPARTMENT_CODES = Object.freeze(['CS', 'MATHS', 'BCOM', 'TAMIL']);
const IST_OFFSET_MS = 330 * 60 * 1000;

function normalizeDepartmentCode(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return DEPARTMENT_CODES.includes(normalized) ? normalized : null;
}

/** Competition year = next calendar year in Asia/Kolkata (UTC+05:30). */
function competitionYearFor(date = new Date()) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new TypeError('A valid date is required');
  }
  const ist = new Date(date.getTime() + IST_OFFSET_MS);
  return ist.getUTCFullYear() + 1;
}

/** Formats the competition year as 2K + its last two digits. */
function yearTokenFor(competitionYear) {
  const year = Number(competitionYear);
  if (!Number.isInteger(year) || year < 1 || year > 9999) {
    throw new RangeError('competitionYear must be a four-digit year');
  }
  return `2K${String(year % 100).padStart(2, '0')}`;
}

function formatJudgeId(departmentCode, competitionYear, serial) {
  const code = normalizeDepartmentCode(departmentCode);
  if (!code) throw new RangeError('Unsupported Department Code');
  if (!Number.isInteger(serial) || serial < 1) {
    throw new RangeError('serial must be a positive integer');
  }
  return `${code}-${yearTokenFor(competitionYear)}-${String(serial).padStart(2, '0')}`;
}

/**
 * Returns the serial number for a current-competition-year Judge ID, or null
 * when the identifier is not in the year's `DEPT-2KYY-NN` format.
 */
function parseJudgeSerial(departmentId, competitionYear) {
  if (typeof departmentId !== 'string') return null;
  const token = yearTokenFor(competitionYear);
  const match = new RegExp(`^[A-Za-z]+-${token}-(\\d+)$`).exec(departmentId.trim());
  if (!match) return null;
  const serial = Number(match[1]);
  if (!Number.isSafeInteger(serial) || serial < 1) return null;
  return serial;
}

/**
 * Inspects existing Judge records and the year's persistent counter.
 * Never mutates records. Returns a conflict description instead of guessing
 * when existing numbering is ambiguous.
 */
function analyzeJudgeState({ judges = [], counter = null, competitionYear }) {
  const token = yearTokenFor(competitionYear);
  const tokenMarker = `-${token}-`;
  const conflicts = [];
  const existingDepartmentIds = new Set();
  const serialOwners = new Map();
  let maxExistingSerial = 0;
  let lastSerial = 0;

  for (const judge of judges) {
    const identifier = judge && (judge.departmentId || judge.judgeId);
    if (typeof identifier !== 'string' || !identifier.trim()) continue;
    const trimmed = identifier.trim();
    const key = trimmed.toLowerCase();

    if (existingDepartmentIds.has(key)) {
      conflicts.push(`duplicate Department ID "${trimmed}"`);
    } else {
      existingDepartmentIds.add(key);
    }

    if (trimmed.toUpperCase().includes(tokenMarker)) {
      const serial = parseJudgeSerial(trimmed, competitionYear);
      if (serial === null) {
        conflicts.push(`unclear Judge ID "${trimmed}" for ${token}`);
        continue;
      }
      if (serialOwners.has(serial)) {
        conflicts.push(`serial ${serial} is already used by both "${serialOwners.get(serial)}" and "${trimmed}"`);
      } else {
        serialOwners.set(serial, trimmed);
      }
      if (serial > maxExistingSerial) maxExistingSerial = serial;
    }
  }

  if (counter !== null && counter !== undefined) {
    if (typeof counter !== 'object' || Array.isArray(counter)) {
      conflicts.push('Judge ID counter document is invalid');
    } else {
      if (Number(counter.year) !== Number(competitionYear)) {
        conflicts.push(`Judge ID counter year "${counter.year}" does not match ${competitionYear}`);
      }
      if (!Number.isInteger(counter.lastSerial) || counter.lastSerial < 0) {
        conflicts.push('Judge ID counter lastSerial is invalid');
      } else {
        lastSerial = counter.lastSerial;
      }
    }
  }

  const nextSerial = conflicts.length ? null : Math.max(maxExistingSerial, lastSerial) + 1;
  return {
    conflict: conflicts.length ? conflicts.join('; ') : null,
    maxExistingSerial,
    lastSerial,
    nextSerial,
    existingDepartmentIds,
  };
}

module.exports = {
  DEPARTMENT_CODES,
  normalizeDepartmentCode,
  competitionYearFor,
  yearTokenFor,
  formatJudgeId,
  parseJudgeSerial,
  analyzeJudgeState,
};
