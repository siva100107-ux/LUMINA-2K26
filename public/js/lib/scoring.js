// LUMINA 2K26 — pure scoring helpers shared by the admin console, judge console
// and public pages. Mirrors the server-side ranking rules exactly.

export const MIN_MARKS = 0;
export const MAX_MARKS = 50;
export const MAX_DECIMALS = 2;

export function scoreId(eventId, teamId) {
  return `${eventId}__${teamId}`;
}

export function round2(n) {
  return Math.round(Number(n) * 100) / 100;
}

/** Stable display ordering for teams (order, then name). */
export function compareTeams(a, b) {
  const oa = Number.isFinite(a.order) ? a.order : 1e9;
  const ob = Number.isFinite(b.order) ? b.order : 1e9;
  if (oa !== ob) return oa - ob;
  return String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' });
}

export function sortTeams(teams) {
  return [...teams].sort(compareTeams);
}

/**
 * Standard competition ranking ("1224"): equal totals share the same rank and
 * the next rank is skipped. NO tie-breaker. Ties are ordered alphabetically for
 * stable display only.
 */
export function computeRanks(rows) {
  const sorted = [...rows].sort(
    (a, b) =>
      round2(b.total) - round2(a.total) ||
      String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' })
  );
  let previousTotal = null;
  let currentRank = 0;
  return sorted.map((row, index) => {
    const total = round2(row.total);
    if (previousTotal === null || total !== previousTotal) {
      currentRank = index + 1;
      previousTotal = total;
    }
    return { ...row, rank: currentRank };
  });
}

/**
 * Real-time leaderboard standings (pending events excluded from totals, zero
 * counts as a real score, ties share rank).
 * @param {{teams: Array, events: Array, scores: Array}} input
 */
export function buildLiveStandings({ teams = [], events = [], scores = [] }) {
  const sortedTeams = sortTeams(teams);
  // Inactive events keep their stored scores but are excluded from live
  // standings (and therefore the public leaderboard) until re-activated.
  const sortedEvents = [...events].filter((e) => e.active !== false).sort(compareTeams);
  const teamIds = new Set(sortedTeams.map((t) => t.id));
  const eventIds = new Set(sortedEvents.map((e) => e.id));
  const markIndex = new Map();
  for (const s of scores) {
    if (!teamIds.has(s.teamId) || !eventIds.has(s.eventId)) continue; // ignore orphans
    if (typeof s.marks === 'number' && Number.isFinite(s.marks)) {
      markIndex.set(`${s.teamId}::${s.eventId}`, s.marks);
    }
  }
  const rows = sortedTeams.map((team) => {
    const marks = {};
    let total = 0;
    let pendingEvents = 0;
    let completedEvents = 0;
    for (const ev of sortedEvents) {
      const key = `${team.id}::${ev.id}`;
      if (markIndex.has(key)) {
        const m = markIndex.get(key);
        marks[ev.id] = m;
        total += m;
        completedEvents += 1;
      } else {
        marks[ev.id] = null;
        pendingEvents += 1;
      }
    }
    return {
      teamId: team.id,
      name: team.name,
      color: team.color || null,
      order: team.order,
      marks,
      total: round2(total),
      pendingEvents,
      completedEvents,
      totalEvents: sortedEvents.length,
      pending: pendingEvents > 0,
    };
  });
  const ranked = computeRanks(rows).map((row, i) => ({ ...row, position: i + 1 }));
  ranked.sort((a, b) => a.rank - b.rank || String(a.name).localeCompare(String(b.name), 'en', { sensitivity: 'base' }));
  return { rows: ranked, events: sortedEvents, totalTeams: ranked.length, totalEvents: sortedEvents.length };
}

/**
 * Event-wise standings from a list of saved scores for one event.
 * Pending teams are returned last without a rank.
 */
export function computeEventStandings(teams = [], eventScores = []) {
  const markByTeam = new Map();
  for (const s of eventScores) {
    if (typeof s.marks === 'number' && Number.isFinite(s.marks)) markByTeam.set(s.teamId, s.marks);
  }
  const sortedTeams = sortTeams(teams);
  const rows = sortedTeams.map((team) => {
    const has = markByTeam.has(team.id);
    const marks = has ? markByTeam.get(team.id) : null;
    return {
      teamId: team.id,
      name: team.name,
      marks,
      pending: !has,
      total: has ? marks : 0,
    };
  });
  const scored = computeRanks(rows.filter((r) => !r.pending));
  const pendingRows = rows.filter((r) => r.pending).map((r) => ({ ...r, rank: null }));
  return [...scored, ...pendingRows];
}

/**
 * Client-side marks validation matching the server. Returns { ok, value } or
 * { ok: false, errorKey } (errorKey maps to `errors.<KEY>`).
 */
export function validateMarksInput(raw, allowDecimals = false) {
  if (raw === null || raw === undefined) return { ok: false, errorKey: 'INVALID_MARKS' };
  const text = String(raw).trim();
  if (text === '') return { ok: false, errorKey: 'INVALID_MARKS' };
  const n = Number(text);
  if (!Number.isFinite(n)) return { ok: false, errorKey: 'INVALID_MARKS' };
  if (n < MIN_MARKS || n > MAX_MARKS) return { ok: false, errorKey: 'MARKS_OUT_OF_RANGE' };
  if (!allowDecimals) {
    if (!Number.isInteger(n)) return { ok: false, errorKey: 'DECIMALS_NOT_ALLOWED' };
    return { ok: true, value: n === 0 ? 0 : n };
  }
  const rounded = Math.round(n * 100) / 100;
  if (Math.abs(rounded - n) > 1e-9) return { ok: false, errorKey: 'INVALID_MARKS' };
  return { ok: true, value: rounded === 0 ? 0 : rounded };
}

/** Formats marks for display: "0" stays "0", 45.5 stays "45.5". */
export function formatMarks(marks) {
  if (marks === null || marks === undefined || !Number.isFinite(Number(marks))) return '—';
  const n = round2(marks);
  return Number.isInteger(n) ? String(n) : String(parseFloat(n.toFixed(2)));
}

/** Public rank label ("1st", "2nd" ...) using the active locale. */
export function rankLabel(rank, t) {
  if (rank === null || rank === undefined) return t('pub.pending');
  if (rank === 1) return t('pub.rankFirst');
  if (rank === 2) return t('pub.rankSecond');
  if (rank === 3) return t('pub.rankThird');
  return t('pub.rankN', { n: rank });
}

/** Count events that are fully scored (derived from actual score records). */
export function countCompletedEvents(teams, events, scores) {
  const teamCount = teams.length;
  if (!teamCount) return { completed: 0, total: events.length, perEvent: new Map() };
  const teamIds = new Set(teams.map((t) => t.id));
  const perEvent = new Map();
  for (const s of scores) {
    if (!teamIds.has(s.teamId)) continue;
    if (!perEvent.has(s.eventId)) perEvent.set(s.eventId, new Set());
    perEvent.get(s.eventId).add(s.teamId);
  }
  let completed = 0;
  for (const ev of events) {
    const set = perEvent.get(ev.id);
    if (set && set.size >= teamCount) completed += 1;
  }
  return { completed, total: events.length, perEvent };
}

/**
 * Per-event progress derived from actual score records (never trusts counters).
 * Returns Map(eventId -> { scored, total, completed, pending }).
 */
export function eventProgress(teams, events, scores) {
  const teamIds = new Set(teams.map((t) => t.id));
  const byEvent = new Map();
  for (const ev of events) byEvent.set(ev.id, new Set());
  for (const s of scores) {
    if (!teamIds.has(s.teamId) || typeof s.marks !== 'number') continue;
    if (!byEvent.has(s.eventId)) continue;
    byEvent.get(s.eventId).add(s.teamId);
  }
  const out = new Map();
  for (const ev of events) {
    const scored = byEvent.get(ev.id) ? byEvent.get(ev.id).size : 0;
    const total = teamIds.size;
    out.set(ev.id, {
      scored,
      total,
      completed: total > 0 && scored >= total,
      pending: Math.max(0, total - scored),
    });
  }
  return out;
}

/** Release readiness: every active event has a judge and every team scored in it. */
export function assessReadiness(teams, events, scores) {
  const activeEvents = (events || []).filter((e) => e.active !== false);
  const progress = eventProgress(teams, activeEvents, scores);
  let pendingEvents = 0;
  let unassignedEvents = 0;
  let pendingScores = 0;
  for (const ev of activeEvents) {
    const p = progress.get(ev.id);
    if (!ev.judgeId) unassignedEvents += 1;
    if (!p.completed) {
      pendingEvents += 1;
      pendingScores += p.pending;
    }
  }
  const hasTeams = teams.length > 0;
  const hasEvents = activeEvents.length > 0;
  const complete = hasTeams && hasEvents && pendingEvents === 0 && unassignedEvents === 0;
  return { complete, hasTeams, hasEvents, pendingEvents, unassignedEvents, pendingScores, totalEvents: activeEvents.length, totalTeams: teams.length };
}
