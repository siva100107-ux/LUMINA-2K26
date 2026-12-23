import test from 'node:test';
import assert from 'node:assert/strict';
import judgeIds from '../src/judgeId.js';

const {
  DEPARTMENT_CODES,
  normalizeDepartmentCode,
  competitionYearFor,
  yearTokenFor,
  formatJudgeId,
  parseJudgeSerial,
  analyzeJudgeState,
} = judgeIds;

test('department code normalization accepts only the four supported codes', () => {
  assert.deepEqual(DEPARTMENT_CODES, ['CS', 'MATHS', 'BCOM', 'TAMIL']);
  assert.equal(normalizeDepartmentCode('cs'), 'CS');
  assert.equal(normalizeDepartmentCode('  maths '), 'MATHS');
  assert.equal(normalizeDepartmentCode('\tBCom\n'), 'BCOM');
  assert.equal(normalizeDepartmentCode('TAMIL'), 'TAMIL');
  assert.equal(normalizeDepartmentCode('CSE'), null);
  assert.equal(normalizeDepartmentCode(''), null);
  assert.equal(normalizeDepartmentCode('   '), null);
  assert.equal(normalizeDepartmentCode(null), null);
  assert.equal(normalizeDepartmentCode(123), null);
});

test('competition year uses the next calendar year in Asia/Kolkata', () => {
  assert.equal(competitionYearFor(new Date('2026-12-23T10:00:00Z')), 2027);
  assert.equal(competitionYearFor(new Date('2027-06-15T10:00:00Z')), 2028);
  assert.equal(competitionYearFor(new Date('2028-01-01T00:00:00Z')), 2029);
  // 2026-12-31 18:29:59 UTC = 2026-12-31 23:59:59 IST -> competition year 2027
  assert.equal(competitionYearFor(new Date('2026-12-31T18:29:59Z')), 2027);
  // 2026-12-31 18:30:00 UTC = 2027-01-01 00:00:00 IST -> competition year 2028
  assert.equal(competitionYearFor(new Date('2026-12-31T18:30:00Z')), 2028);
});

test('year token and Judge ID formatting', () => {
  assert.equal(yearTokenFor(2027), '2K27');
  assert.equal(yearTokenFor(2028), '2K28');
  assert.equal(yearTokenFor(2029), '2K29');
  assert.equal(yearTokenFor(2099), '2K99');
  assert.equal(yearTokenFor(2100), '2K00');
  assert.equal(formatJudgeId('CS', 2027, 1), 'CS-2K27-01');
  assert.equal(formatJudgeId('MATHS', 2027, 3), 'MATHS-2K27-03');
  assert.equal(formatJudgeId('BCOM', 2028, 12), 'BCOM-2K28-12');
  assert.equal(formatJudgeId('TAMIL', 2027, 100), 'TAMIL-2K27-100');
  assert.throws(() => formatJudgeId('CSE', 2027, 1), /Unsupported/);
  assert.throws(() => formatJudgeId('CS', 2027, 0), /positive/);
});

test('global sequence example A', () => {
  const departments = ['CS', 'CS', 'MATHS', 'BCOM', 'TAMIL', 'CS'];
  const ids = departments.map((code, index) => formatJudgeId(code, 2027, index + 1));
  assert.deepEqual(ids, [
    'CS-2K27-01',
    'CS-2K27-02',
    'MATHS-2K27-03',
    'BCOM-2K27-04',
    'TAMIL-2K27-05',
    'CS-2K27-06',
  ]);
  assert.equal(parseJudgeSerial('CS-2K27-01', 2027), 1);
  assert.equal(parseJudgeSerial('MATHS-2K27-06', 2027), 6);
  assert.equal(parseJudgeSerial('CS-2K28-01', 2027), null);
  assert.equal(parseJudgeSerial('CSE-101', 2027), null);
});

test('counter initialization from existing Judges and rollover isolation', () => {
  const existing = [
    { departmentId: 'CS-2K27-01' },
    { departmentId: 'CSE-101' },
    { departmentId: 'CS-2K26-14' },
  ];
  const initialized = analyzeJudgeState({ judges: existing, counter: null, competitionYear: 2027 });
  assert.equal(initialized.conflict, null);
  assert.equal(initialized.maxExistingSerial, 1);
  assert.equal(initialized.nextSerial, 2);

  const continued = analyzeJudgeState({
    judges: existing,
    counter: { year: 2027, lastSerial: 6 },
    competitionYear: 2027,
  });
  assert.equal(continued.conflict, null);
  assert.equal(continued.nextSerial, 7);

  // A new year's run ignores prior-year serials and starts at 01.
  const rolled = analyzeJudgeState({
    judges: existing,
    counter: null,
    competitionYear: 2028,
  });
  assert.equal(rolled.conflict, null);
  assert.equal(rolled.maxExistingSerial, 0);
  assert.equal(rolled.nextSerial, 1);
});

test('never decreases counter and never reuses serials after deletion', () => {
  // Existing live Judges stop at 2, but the counter remembers deleted 6.
  const state = analyzeJudgeState({
    judges: [{ departmentId: 'CS-2K27-01' }, { departmentId: 'MATHS-2K27-02' }],
    counter: { year: 2027, lastSerial: 6 },
    competitionYear: 2027,
  });
  assert.equal(state.conflict, null);
  assert.equal(state.nextSerial, 7);

  // Existing Judge serial above a stale counter still wins (no duplicates).
  const stale = analyzeJudgeState({
    judges: [{ departmentId: 'TAMIL-2K27-10' }],
    counter: { year: 2027, lastSerial: 3 },
    competitionYear: 2027,
  });
  assert.equal(stale.conflict, null);
  assert.equal(stale.nextSerial, 11);
});

test('conflicting or unclear existing data is reported, not silently changed', () => {
  const duplicateDept = analyzeJudgeState({
    judges: [{ departmentId: 'CS-2K27-01' }, { departmentId: 'cs-2k27-01' }],
    competitionYear: 2027,
  });
  assert.match(duplicateDept.conflict, /duplicate Department ID/);
  assert.equal(duplicateDept.nextSerial, null);

  const duplicateSerial = analyzeJudgeState({
    judges: [{ departmentId: 'CS-2K27-03' }, { departmentId: 'MATHS-2K27-03' }],
    competitionYear: 2027,
  });
  assert.match(duplicateSerial.conflict, /serial 3 is already used/);

  const unclear = analyzeJudgeState({
    judges: [{ departmentId: 'CS-2K27-ABC' }],
    competitionYear: 2027,
  });
  assert.match(unclear.conflict, /unclear Judge ID/);

  const badCounter = analyzeJudgeState({
    judges: [],
    counter: { year: 2028, lastSerial: -1 },
    competitionYear: 2027,
  });
  assert.match(badCounter.conflict, /does not match/);
  assert.match(badCounter.conflict, /lastSerial is invalid/);
});
