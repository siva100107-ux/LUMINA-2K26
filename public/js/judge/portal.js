// LUMINA 2K26 — Judge Portal.
//
// Access model:
//  * Project details and the active Judge list are public, read-only data.
//  * Current flow (`requireJudgeAccessCode = false` in functions/src/constants.js):
//    the visitor selects their active Judge profile in the dropdown. Cloud
//    Function `judgeSignIn` validates active status and the Admin "Judging Open"
//    setting, then returns a custom Firebase Auth token for the Judge UID.
//    Only events assigned to that Judge are shown and editable.
//  * Legacy access-code flow (kept behind the same single server flag): an
//    Admin generates a personal access link
//      /judge?judge=<internalJudgeUid>&code=<6-digit-code>
//    Opening that link verifies the code server-side (`verifyJudgeAccess`),
//    exchanges the returned custom token for a Firebase Auth session, and
//    removes the code from the URL.
//  * Every scoring operation is verified server-side again (active Judge,
//    current access version, Judging Open, event assignment, mark range, no
//    duplicate edits). "Switch judge" signs the current Judge out.
//  * There is no Judge login form and no redirect to the Admin portal.

import { auth, db } from '../firebase.js';
import { callFunction, errorMessage } from '../api.js';
import { t, hasKey } from '../i18n.js';
import { $, esc, icon, toast, setBusy, keepFocus, loadingBlock } from '../ui.js';
import { signInWithCustomToken, signOut } from '/vendor/firebase/firebase-auth.js';
import { collection, onSnapshot } from '/vendor/firebase/firebase-firestore.js';
import {
  computeEventStandings,
  eventProgress,
  formatMarks,
  validateMarksInput,
  rankLabel,
  sortTeams,
} from '../lib/scoring.js';

const AUTH_LOSS_KEYS = new Set([
  'ACCOUNT_DISABLED',
  'UNAUTHENTICATED',
  'AUTH_REQUIRED',
  'JUDGE_SESSION_EXPIRED',
]);

function createState() {
  return {
    teams: [],
    events: [],
    scores: [],
    judges: [],
    settings: {},
    finalResults: null,
    viewer: null,
    authMode: { requireJudgeAccessCode: false, judgingOpen: false },
    loginBusy: false,
    loginError: '',
    activeEventId: '',
    activeTeamId: '',
    skipped: new Set(),
    drafts: new Map(),
    loading: true,
    loadingText: '',
    error: '',
    notice: '',
    linkedVerified: false,
  };
}

let state = createState();
let unsubs = [];
let mounted = false;
let renderQueued = false;

// ---------------------------------------------------------------------------
// Derived helpers
// ---------------------------------------------------------------------------
function sortedTeams() {
  return sortTeams(state.teams || []);
}

function sortedEvents() {
  // Inactive events are preserved in Firestore but hidden from the Judge
  // Portal; the backend also refuses new scores for them.
  return [...(state.events || [])]
    .filter((e) => e.active !== false)
    .sort(
      (a, b) =>
        (Number.isFinite(a.order) ? a.order : 1e9) - (Number.isFinite(b.order) ? b.order : 1e9) ||
        String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' })
    );
}

function eventById(id) {
  return sortedEvents().find((e) => e.id === id) || null;
}

function categoryLabel(event) {
  const category = (event && event.category) || '';
  if (!category) return '—';
  const key = `events.category.${category}`;
  return hasKey(key) ? t(key) : category;
}

function judgeForUid(uid) {
  if (!uid) return null;
  return (state.judges || []).find((j) => (j.uid || j.id) === uid) || null;
}

function scoreFor(eventId, teamId) {
  return (state.scores || []).find((s) => s.eventId === eventId && s.teamId === teamId) || null;
}

function teamKey(eventId, teamId) {
  return `${eventId}:${teamId}`;
}

function allowDecimals() {
  return state.settings && state.settings.allowDecimals === true;
}

function isAssignedViewer(event) {
  return !!(state.viewer && event.judgeId && event.judgeId === state.viewer.uid);
}

function progressFor(event) {
  return eventProgress(state.teams, [event], state.scores).get(event.id) || {
    scored: 0,
    total: state.teams.length,
    completed: false,
    pending: state.teams.length,
  };
}

function allProgress() {
  return eventProgress(state.teams, state.events, state.scores);
}

function judgeDisplayLabel(judge) {
  if (!judge) return '';
  const dept = judge.departmentId || judge.judgeId || '';
  return dept ? `${judge.name || ''} (${dept})` : (judge.name || '');
}

function activeJudges() {
  return [...(state.judges || [])]
    .filter((judge) => judge.active !== false && (judge.uid || judge.id))
    .sort((a, b) => String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' }));
}

function judgingClosedHtml() {
  return `<div class="form-error" role="alert" data-testid="judging-closed-notice">${icon('alert')}<span>${esc(t('jd.judgingClosed'))}</span></div>`;
}

function projectDetailsView() {
  const settings = state.settings || {};
  const name = settings.competitionName || t('common.appName');
  return `<section class="judge-hero" data-testid="judge-project-details">
    <div>
      <span class="eyebrow">${esc(t('landing.badge'))}</span>
      <h2>${esc(name)}</h2>
      <p>${esc(t('landing.heroSub'))}</p>
    </div>
    <div class="jh-stats">
      <div class="jh-chip"><strong>${sortedTeams().length}</strong><span>${esc(t('landing.statTeams'))}</span></div>
      <div class="jh-chip"><strong>${sortedEvents().length}</strong><span>${esc(t('landing.statEvents'))}</span></div>
    </div>
  </section>`;
}

function loginView() {
  const authMode = state.authMode || {};
  if (authMode.requireJudgeAccessCode === true) return guestNotice();
  const closed = authMode.judgingOpen !== true;
  const judges = activeJudges();
  const optionsHtml = judges
    .map((judge) => `<option value="${esc(judge.uid || judge.id)}">${esc(judgeDisplayLabel(judge))}</option>`)
    .join('');
  const placeholder = state.loginBusy
    ? t('jd.signingIn')
    : closed
      ? t('jd.judgingClosedTitle')
      : t('jd.selectJudgePlaceholder');
  return `${errorHtml()}${state.loginError ? `<div class="form-error" role="alert" data-testid="judge-login-error">${icon('alert')}<span>${esc(state.loginError)}</span></div>` : ''}
    <section class="panel" data-testid="judge-login-panel">
      <div class="panel-head">
        <div>
          <span class="eyebrow">${icon('users')}</span>
          <h2>${esc(t('jd.selectJudgeTitle'))}</h2>
          <p>${esc(t('jd.selectJudgeHint'))}</p>
        </div>
        <span class="pill-note ${closed ? 'warn' : 'success'}">${icon(closed ? 'lock' : 'checkCircle')}${esc(closed ? t('jd.judgingClosedTitle') : t('jd.selectJudgeTitle'))}</span>
      </div>
      ${closed ? judgingClosedHtml() : ''}
      <label class="field" for="judgeSelect">
        <span class="field-label">${esc(t('jd.selectJudgeLabel'))}</span>
        <select id="judgeSelect" class="input" data-testid="judge-select" ${closed || state.loginBusy ? 'disabled' : ''}>
          <option value="">${esc(placeholder)}</option>
          ${optionsHtml}
        </select>
        <span class="hint">${esc(closed ? t('jd.judgingClosed') : t('jd.selectJudgeHint'))}</span>
      </label>
      ${!closed && !judges.length && !state.error ? `<p class="form-note">${esc(t('judges.emptyDesc'))}</p>` : ''}
    </section>`;
}

function judgeText(event) {
  if (!event.judgeId) return t('events.judgeNotAssigned');
  const judge = judgeForUid(event.judgeId);
  return judge ? judgeDisplayLabel(judge) : t('events.unknownJudge');
}

function assignmentInfo(event) {
  if (!event.judgeId) return { label: t('jd.noJudgeAssigned'), tone: 'danger' };
  if (!state.viewer) return { label: t('common.assigned'), tone: 'success' };
  if (isAssignedViewer(event)) return { label: t('jd.assignedToYou'), tone: 'success' };
  return { label: t('jd.readOnlyOther'), tone: 'warn' };
}

function percentage(progress) {
  if (!progress || !progress.total) return 0;
  return Math.max(0, Math.min(100, Math.round((progress.scored / progress.total) * 100)));
}

function progressBar(progress, extra = '') {
  const pct = percentage(progress);
  return `<div class="progress ${progress.completed ? 'success' : ''} ${extra}" role="progressbar" aria-valuemin="0" aria-valuemax="${progress.total}" aria-valuenow="${progress.scored}" aria-label="${esc(t('jd.progress'))}"><span style="width:${pct}%"></span></div>`;
}

function rankTone(rank) {
  if (rank === 1) return 'gold';
  if (rank === 2) return 'silver';
  if (rank === 3) return 'bronze';
  return 'plain';
}

function ensureActiveTeam(event) {
  const teams = sortedTeams();
  if (!teams.length) {
    state.activeTeamId = '';
    return '';
  }
  const existing = teams.find((team) => team.id === state.activeTeamId);
  if (existing) return existing.id;
  const pending = teams.filter((team) => !scoreFor(event.id, team.id));
  const next =
    pending.find((team) => !state.skipped.has(teamKey(event.id, team.id))) ||
    pending[0] ||
    teams[0];
  state.activeTeamId = next ? next.id : '';
  return state.activeTeamId;
}

// ---------------------------------------------------------------------------
// Rendering
// ---------------------------------------------------------------------------
function noticeHtml() {
  if (!state.notice) return '';
  return `<div class="form-error" role="alert" data-testid="judge-notice">${icon('alert')}<span>${esc(state.notice)}</span></div>`;
}

function errorHtml() {
  if (!state.error) return '';
  return `<div class="form-error" role="alert" data-testid="judge-error">${icon('alert')}<span>${esc(state.error)}</span><button class="btn btn-ghost btn-sm" type="button" data-action="retry-load">${esc(t('common.retry'))}</button></div>`;
}

function guestNotice() {
  return `<section class="panel" data-testid="judge-readonly-notice">
    <div class="panel-head">
      <div class="row gap-12">
        <span class="modal-icon"><span data-icon="info"></span></span>
        <div>
          <h2>${esc(t('jd.readOnlyNoticeTitle'))}</h2>
          <p>${esc(t('jd.readOnlyNotice'))}</p>
        </div>
      </div>
      <span class="pill-note warn">${icon('lock')}${esc(t('common.readOnly'))}</span>
    </div>
  </section>`;
}

function heroView() {
  const progressMap = allProgress();
  const assigned = state.events.filter((e) => isAssignedViewer(e));
  const completed = assigned.filter((e) => progressMap.get(e.id)?.completed);
  const pending = assigned.length - completed.length;
  return `<section class="judge-hero">
    <div>
      <span class="eyebrow">${esc(t('nav.judgeBrandSub'))} · ${esc(state.viewer.departmentId || state.viewer.judgeId || '')}</span>
      <h2>${esc(t('jd.welcome', { name: state.viewer.name || state.viewer.departmentId || state.viewer.judgeId || '' }))}</h2>
      <p>${esc(t('jd.subtitle'))}</p>
    </div>
    <div class="jh-stats">
      <div class="jh-chip"><strong>${assigned.length}</strong><span>${esc(t('jd.myEvents'))}</span></div>
      <div class="jh-chip"><strong>${completed.length}</strong><span>${esc(t('jd.completed'))}</span></div>
      <div class="jh-chip"><strong>${pending}</strong><span>${esc(t('jd.pending'))}</span></div>
      <button class="btn btn-ghost btn-sm" type="button" data-action="judge-switch">${icon('logout')} ${esc(t('jd.switchJudge'))}</button>
    </div>
  </section>`;
}

function eventCard(event, progress) {
  const assigned = isAssignedViewer(event);
  const info = assignmentInfo(event);
  const judgeLabel = judgeText(event);
  const classes = [
    'event-card',
    progress.completed ? 'done' : '',
    state.viewer && assigned && !progress.completed ? 'mine' : 'readonly',
  ]
    .filter(Boolean)
    .join(' ');
  const openLabel = progress.completed ? t('jd.rankings') : t('jd.openEvent');
  return `<article class="${classes}" data-testid="event-card" data-event-id="${esc(event.id)}">
    <div class="ec-top">
      <div class="ec-name">${esc(event.name || '')}</div>
      <span class="pill-note ${progress.completed ? 'success' : 'warn'}">${esc(progress.completed ? t('jd.completed') : t('jd.pending'))}</span>
    </div>
    <p class="ec-desc">${esc(event.description || '—')}</p>
    <div class="kv-list">
      <div class="kv"><span class="k">${esc(t('events.category'))}</span><span class="v">${esc(categoryLabel(event))}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.assignedJudge'))}</span><span class="v">${esc(judgeLabel)}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.assignmentStatus'))}</span><span class="v">${esc(info.label)}</span></div>
    </div>
    <div>
      <div class="ec-foot">
        <span class="ec-progress-num">${esc(t('jd.progress'))}</span>
        <span class="ec-progress-num">${esc(t('jd.scoredOf', { scored: progress.scored, total: progress.total }))}</span>
      </div>
      ${progressBar(progress)}
    </div>
    <div class="ec-foot">
      <span class="pill-note ${info.tone}">${info.tone === 'success' ? icon('checkCircle') : info.tone === 'danger' ? icon('alert') : icon('lock')}${esc(progress.completed ? t('jd.eventCompleted') : t('jd.pending'))}</span>
      <button class="btn ${state.viewer && assigned && !progress.completed ? 'btn-primary' : 'btn-ghost'} btn-sm" type="button" data-action="open-event" data-id="${esc(event.id)}">${esc(openLabel)} ${icon('chevronRight')}</button>
    </div>
  </article>`;
}

function listView() {
  const progressMap = allProgress();
  const viewer = state.viewer;
  const requireAccess = state.authMode && state.authMode.requireJudgeAccessCode === true;
  const events = viewer ? sortedEvents().filter((event) => isAssignedViewer(event)) : sortedEvents();
  const cards = events
    .map((event) => eventCard(event, progressMap.get(event.id) || { scored: 0, total: 0, completed: false, pending: 0 }))
    .join('');
  const emptyTitle = viewer ? t('jd.noAssignedEvents') : t('jd.noEvents');
  const emptyDesc = viewer ? t('jd.noAssignedEventsDesc') : t('jd.noEventsDesc');
  const body = events.length
    ? `<div class="event-grid">${cards}</div>`
    : `<div class="empty"><span class="empty-icon">${icon('flag')}</span><h2>${esc(emptyTitle)}</h2><p>${esc(emptyDesc)}</p></div>`;
  const top = `${projectDetailsView()}${noticeHtml()}${viewer ? heroView() : loginView()}${errorHtml()}${viewer && state.authMode && state.authMode.judgingOpen !== true ? judgingClosedHtml() : ''}`;
  // In the current profile-selection flow a signed-out visitor sees only the
  // project details and the active-Judge selector. In the legacy access-code
  // mode (single server flag) the signed-out read-only event preview remains.
  if (!viewer && !requireAccess) return top;
  return `${top}
    <section class="panel" data-testid="judge-events-panel">
      <div class="panel-head">
        <div>
          <span class="eyebrow">${esc(viewer ? t('jd.yourEventsTitle') : t('jd.eventListTitle'))}</span>
          <h2>${esc(viewer ? t('jd.yourEventsTitle') : t('jd.eventListTitle'))}</h2>
          <p>${esc(viewer ? t('jd.yourEventsSub') : t('jd.eventListSub'))}</p>
        </div>
        <span class="pill-note">${icon('flag')}${esc(String(events.length))} ${esc(t('common.events'))}</span>
      </div>
      ${body}
    </section>`;
}

function headersView(event, progress) {
  const info = assignmentInfo(event);
  return `<section class="panel" data-testid="event-header">
    <div class="panel-head">
      <div>
        <span class="eyebrow">${esc(t('common.event'))}</span>
        <h2>${esc(event.name || '')}</h2>
        <p>${esc(event.description || '')}</p>
      </div>
      <span class="pill-note ${progress.completed ? 'success' : 'warn'}" data-testid="event-completion-status">${icon(progress.completed ? 'checkCircle' : 'clock')}${esc(progress.completed ? t('jd.completed') : t('jd.pending'))}</span>
    </div>
    <div class="kv-list">
      <div class="kv"><span class="k">${esc(t('events.category'))}</span><span class="v">${esc(categoryLabel(event))}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.assignedJudge'))}</span><span class="v" data-testid="assigned-judge">${esc(judgeText(event))}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.assignmentStatus'))}</span><span class="v">${esc(info.label)}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.progress'))}</span><span class="v">${esc(t('jd.scoredOf', { scored: progress.scored, total: progress.total }))}</span></div>
      <div class="kv"><span class="k">${esc(t('jd.completionStatus'))}</span><span class="v">${esc(progress.completed ? t('jd.completed') : t('jd.pending'))}</span></div>
    </div>
    <div style="margin-top:12px">${progressBar(progress)}</div>
  </section>`;
}

function completionView(event, progress) {
  const teams = sortedTeams();
  const rows = computeEventStandings(teams, state.scores.filter((s) => s.eventId === event.id));
  const rowsHtml = rows
    .map((row) => {
      const team = teams.find((item) => item.id === row.teamId) || {};
      const marks = row.pending ? null : row.marks;
      const pct = marks === null ? 0 : Math.max(0, Math.min(100, (Number(marks) / 50) * 100));
      const teamCell = `<span class="team-cell"><i class="color-dot" style="background:${esc(team.color || 'var(--accent)')}"></i><span class="team-name">${esc(row.name || team.name || '')}</span></span>`;
      return `<tr data-testid="ranking-row">
        <td class="rank-col">${row.pending || row.rank === null || row.rank === undefined ? `<span class="pill-note warn">${esc(t('jd.pending'))}</span>` : `<span class="rank-pill ${rankTone(row.rank)}">${esc(rankLabel(row.rank, t))}</span>`}</td>
        <td>${teamCell}</td>
        <td><div class="marks-bar-cell"><div class="mb-bar"><i style="width:${pct}%"></i></div><span class="mb-val">${marks === null ? esc(t('jd.pending')) : esc(formatMarks(marks))}</span></div></td>
      </tr>`;
    })
    .join('');
  return `<article class="completion-hero" data-testid="all-teams-completed">
      <div class="trophy-ring">${icon('trophy')}</div>
      <h2>${esc(t('jd.allScoredTitle'))}</h2>
      <p>${esc(t('jd.allScoredMsg', { event: event.name || '' }))}</p>
      <span class="pill-note success">${icon('checkCircle')}${esc(t('jd.completed'))}</span>
    </article>
    <section class="panel flush">
      <div class="panel-head">
        <div>
          <h3>${esc(t('jd.eventRankings'))}</h3>
          <p>${esc(t('jd.scoredOf', { scored: progress.scored, total: progress.total }))}</p>
        </div>
        <span class="pill-note success">${esc(t('jd.eventCompleted'))}</span>
      </div>
      <div class="table-wrap">
        <table class="rankings-table" data-testid="event-rankings">
          <thead><tr><th>${esc(t('jd.rankColumn'))}</th><th>${esc(t('jd.teamColumn'))}</th><th>${esc(t('jd.marksColumn'))}</th></tr></thead>
          <tbody>${rowsHtml || `<tr><td colspan="3">${esc(t('teams.empty'))}</td></tr>`}</tbody>
        </table>
      </div>
    </section>`;
}

function teamQueue(event, teams, activeId) {
  const items = teams
    .map((team) => {
      const key = teamKey(event.id, team.id);
      const saved = scoreFor(event.id, team.id);
      const skipped = state.skipped.has(key);
      const stateLabel = saved
        ? `${formatMarks(saved.marks)} · ${t('jd.savedLocked')}`
        : skipped
          ? t('jd.skippedTeam')
          : t('jd.pending');
      const stateIcon = saved ? icon('checkCircle') : skipped ? icon('clock') : icon('dot');
      return `<button type="button" class="queue-item ${team.id === activeId ? 'active' : ''} ${saved ? 'scored' : ''} ${skipped && !saved ? 'skipped' : ''}" data-action="select-team" data-team="${esc(team.id)}" data-focus-key="queue-${esc(team.id)}">
        <span class="qi-name"><span class="color-dot" style="background:${esc(team.color || 'var(--accent)')}"></span><span>${esc(team.name || '')}</span></span>
        <span class="qi-state">${stateIcon}${esc(stateLabel)}</span>
      </button>`;
    })
    .join('');
  return `<aside class="team-list-panel">
    <h3>${icon('users')} ${esc(t('common.teams'))}</h3>
    <div class="team-queue" role="list">${items}</div>
  </aside>`;
}

function stageForTeam(event, team, index, totalTeams) {
  const key = teamKey(event.id, team.id);
  const saved = scoreFor(event.id, team.id);
  const skipped = state.skipped.has(key);
  const nameId = `team-name-${team.id}`;
  const heading = `<div class="stage-team">
    <div class="st-label">${esc(t('jd.teamColumn'))} ${index + 1} / ${totalTeams}</div>
    <div class="st-name" id="${esc(nameId)}">${esc(team.name || '')}</div>
  </div>`;

  if (saved) {
    return `<div data-testid="saved-team-stage">
      ${heading}
      <div class="saved-receipt" data-testid="saved-receipt">
        ${icon('checkCircle')}
        <div><strong>${esc(formatMarks(saved.marks))}</strong> · ${esc(t('jd.savedLocked'))}${Number(saved.marks) === 0 ? ` · ${esc(t('jd.zeroHint'))}` : ''}</div>
      </div>
      <p class="stage-note">${esc(t('jd.alreadySaved'))}</p>
      <p class="stage-note">${esc(t('jd.savedNote'))}</p>
    </div>`;
  }

  const draft = state.drafts.has(key) ? String(state.drafts.get(key)) : '';
  const decimal = allowDecimals();
  const step = decimal ? '0.01' : '1';
  const inputId = `marks-${event.id}-${team.id}`;
  const sliderKey = `slider-${event.id}-${team.id}`;
  const parsed = Number(draft);
  const sliderValue = draft !== '' && Number.isFinite(parsed) ? Math.min(50, Math.max(0, parsed)) : 0;
  return `<form class="judge-score-form" data-event="${esc(event.id)}" data-team="${esc(team.id)}" novalidate>
    ${heading}
    ${skipped ? `<p><span class="pill-note warn">${icon('clock')}${esc(t('jd.skippedTeam'))}</span></p>` : ''}
    <div class="marks-panel">
      <label class="mp-label" for="${esc(inputId)}">${esc(t('jd.numberInput'))}</label>
      <div class="mp-row">
        <input id="${esc(inputId)}" class="input marks-input" data-focus-key="${esc(inputId)}" name="marks" type="number" min="0" max="50" step="${step}" inputmode="decimal" autocomplete="off" value="${esc(draft)}" aria-label="${esc(t('jd.enterMarksFor', { team: team.name || '' }))}">
        <input class="marks-slider" data-focus-key="${esc(sliderKey)}" type="range" min="0" max="50" step="${step}" value="${sliderValue}" aria-label="${esc(t('scores.slider'))}">
      </div>
      <div class="mp-hint">
        <span>${esc(t('jd.zeroHint'))}</span>
        <span>${esc(t('jd.maxNote'))} · ${esc(decimal ? t('jd.decimalHint') : t('jd.integerHint'))}</span>
      </div>
      <div class="mp-error" data-role="marks-error" role="alert" hidden></div>
    </div>
    <div class="stage-actions">
      <button class="btn btn-primary" type="submit">${icon('check')} <span>${esc(t('jd.saveScore'))}</span></button>
      <button class="btn btn-ghost" type="button" data-action="skip-team" data-team="${esc(team.id)}">${icon(skipped ? 'play' : 'chevronRight')} ${esc(skipped ? t('jd.scoreNow') : t('jd.skipTeam'))}</button>
    </div>
    <p class="stage-note">${esc(t('jd.savedNote'))}</p>
  </form>`;
}

function scoringView(event, progress) {
  const teams = sortedTeams();
  if (!teams.length) {
    return `<section class="panel"><div class="empty"><span class="empty-icon">${icon('users')}</span><h2>${esc(t('teams.empty'))}</h2><p>${esc(t('teams.emptyDesc'))}</p></div></section>`;
  }
  const activeId = ensureActiveTeam(event);
  const index = Math.max(0, teams.findIndex((team) => team.id === activeId));
  const activeTeam = teams[index] || teams[0];
  return `<section class="panel" data-testid="scoring-panel">
    <div class="panel-head">
      <div>
        <h3>${esc(t('jd.scoreTeam'))}</h3>
        <p>${esc(t('jd.youAreAssigned'))}</p>
      </div>
      <div class="row gap-12">
        <button class="btn btn-secondary btn-sm" type="button" data-action="previous-team">${icon('chevronLeft')} ${esc(t('jd.previousTeam'))}</button>
        <button class="btn btn-secondary btn-sm" type="button" data-action="next-team">${esc(t('jd.nextTeam'))} ${icon('chevronRight')}</button>
      </div>
    </div>
    <div class="stage-grid">
      <div class="score-stage">
        <div class="stage-progress">
          <span class="sp-text">${esc(t('jd.progress'))}</span>
          ${progressBar(progress)}
          <span class="sp-text">${esc(t('jd.scoredOf', { scored: progress.scored, total: progress.total }))}</span>
        </div>
        ${stageForTeam(event, activeTeam, index, teams.length)}
      </div>
      ${teamQueue(event, teams, activeTeam.id)}
    </div>
  </section>`;
}

function readOnlyEventView(event, progress) {
  const teams = sortedTeams();
  const note = !event.judgeId
    ? t('jd.noJudgeAssignedNote')
    : state.viewer
      ? t('jd.notAssignedMsg')
      : t('jd.readOnlyNotice');
  const rows = teams
    .map((team) => {
      const saved = scoreFor(event.id, team.id);
      const status = saved ? t('jd.savedLocked') : t('jd.pending');
      return `<div class="pulse-item" data-testid="readonly-team-row">
        <div class="pi-body">
          <div class="pi-title"><span class="team-cell"><i class="color-dot" style="background:${esc(team.color || 'var(--accent)')}"></i><span class="team-name">${esc(team.name || '')}</span></span></div>
        </div>
        <span class="pill-note ${saved ? 'success' : 'warn'}">${saved ? icon('checkCircle') : icon('clock')}${esc(status)}</span>
      </div>`;
    })
    .join('');
  return `<section class="panel" data-testid="readonly-event">
    <div class="panel-head">
      <div>
        <h3>${esc(t('jd.notAssignedTitle'))}</h3>
        <p>${esc(note)}</p>
      </div>
      <span class="pill-note warn">${icon('lock')}${esc(t('jd.readOnly'))}</span>
    </div>
    ${teams.length ? `<div class="pulse-list">${rows}</div>` : `<div class="empty"><p>${esc(t('teams.empty'))}</p></div>`}
    ${!event.judgeId ? `<p class="form-note">${esc(t('jd.noJudgeAssignedNote'))}</p>` : `<p class="form-note">${esc(t('jd.awaitingCompletion'))}</p>`}
  </section>`;
}

function eventDetailView(event) {
  const progress = progressFor(event);
  const assigned = isAssignedViewer(event);
  const backRow = `<div class="back-row">
    <div class="row wrap gap-8 align-center">
      <button class="btn btn-ghost btn-sm" type="button" data-action="back-events">${icon('arrowLeft')} ${esc(t('jd.backToEvents'))}</button>
      <span class="pill-note ${progress.completed ? 'success' : 'warn'}">${esc(progress.completed ? t('jd.completed') : t('jd.pending'))}</span>
    </div>
    ${state.viewer ? `<button class="btn btn-ghost btn-sm" type="button" data-action="judge-switch">${icon('logout')} ${esc(t('jd.switchJudge'))}</button>` : ''}
  </div>`;
  let body;
  if (progress.completed && sortedTeams().length > 0) body = completionView(event, progress);
  else if (assigned) body = scoringView(event, progress);
  else body = readOnlyEventView(event, progress);
  return `${backRow}${headersView(event, progress)}${body}`;
}

function render() {
  const root = $('#judgePortal');
  if (!root) return;
  if (state.loading) {
    root.innerHTML = `<section class="panel">${loadingBlock(state.loadingText || t('common.loading'))}</section>`;
    return;
  }
  let active = state.activeEventId ? eventById(state.activeEventId) : null;
  if (state.activeEventId && !active) {
    state.activeEventId = '';
    state.activeTeamId = '';
  }
  const html = active ? eventDetailView(active) : listView();
  keepFocus(root, () => {
    root.innerHTML = html;
  });
  bind(root, active);
}

function scheduleRender() {
  if (renderQueued) return;
  renderQueued = true;
  queueMicrotask(() => {
    renderQueued = false;
    render();
  });
}

// ---------------------------------------------------------------------------
// Data loading & realtime updates
// ---------------------------------------------------------------------------
function applyPortal(data) {
  if (!data) return;
  state.teams = Array.isArray(data.teams) ? data.teams : [];
  state.events = Array.isArray(data.events) ? data.events : [];
  state.scores = Array.isArray(data.scores) ? data.scores : [];
  state.judges = Array.isArray(data.judges) ? data.judges : [];
  state.settings = data.settings || {};
  state.finalResults = data.finalResults || null;
  state.viewer = data.viewer || null;
  state.authMode = data.authMode || {
    requireJudgeAccessCode: false,
    judgingOpen: state.settings.judgingOpen === true,
  };
}

async function refreshPortal({ showLoading = false, silent = false } = {}) {
  if (showLoading) {
    state.loading = true;
    state.loadingText = t('jd.sessionChecking');
    render();
  }
  try {
    const data = await callFunction('getJudgePortal');
    applyPortal(data);
    state.error = '';
  } catch (err) {
    if (silent) console.warn('[judge portal] refresh failed', err);
    else state.error = errorMessage(err);
  } finally {
    if (showLoading) state.loading = false;
  }
  if (silent) scheduleRender();
  else render();
}

function stopSubscriptions() {
  unsubs.forEach((unsub) => {
    try {
      unsub();
    } catch (_) {}
  });
  unsubs = [];
}

function subscribePublic() {
  stopSubscriptions();
  const sub = (key, ref, mapper) => {
    const unsub = onSnapshot(
      ref,
      (snap) => {
        state[key] = snap.docs.map((doc) => ({ id: doc.id, ...(mapper ? mapper(doc) : {}), ...doc.data() }));
        scheduleRender();
      },
      (err) => console.warn(`[judge portal] ${key} listener`, err)
    );
    unsubs.push(unsub);
  };
  sub('teams', collection(db, 'publicTeams'));
  sub('events', collection(db, 'publicEvents'));
  sub('scores', collection(db, 'publicScores'));
  sub('judges', collection(db, 'publicJudges'), (doc) => ({ uid: doc.id }));
}

// ---------------------------------------------------------------------------
// Interactions
// ---------------------------------------------------------------------------
function focusActiveMarks({ scroll = false } = {}) {
  requestAnimationFrame(() => {
    const input = $('#judgePortal .score-stage .marks-input');
    if (!input) return;
    try {
      input.focus({ preventScroll: true });
      if (scroll) input.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } catch (_) {}
  });
}

function scrollActiveQueue() {
  requestAnimationFrame(() => {
    const active = $('#judgePortal .queue-item.active');
    if (active && typeof active.scrollIntoView === 'function') {
      active.scrollIntoView({ block: 'nearest' });
    }
  });
}

function cycleTeam(event, direction) {
  const teams = sortedTeams();
  if (!teams.length) return;
  const currentId = ensureActiveTeam(event);
  let index = teams.findIndex((team) => team.id === currentId);
  if (index < 0) index = 0;
  const next = teams[(index + direction + teams.length) % teams.length];
  state.activeTeamId = next.id;
  render();
  focusActiveMarks({ scroll: true });
  scrollActiveQueue();
}

function nextPendingAfter(event, currentTeamId) {
  const teams = sortedTeams();
  if (!teams.length) return null;
  const currentIndex = Math.max(0, teams.findIndex((team) => team.id === currentTeamId));
  for (let step = 1; step <= teams.length; step += 1) {
    const candidate = teams[(currentIndex + step) % teams.length];
    const key = teamKey(event.id, candidate.id);
    if (!scoreFor(event.id, candidate.id) && !state.skipped.has(key)) return candidate;
  }
  return teams.find((team) => !scoreFor(event.id, team.id)) || null;
}

function clearFormError(form) {
  const error = form.querySelector('[data-role="marks-error"]');
  if (error) {
    error.hidden = true;
    error.textContent = '';
  }
  const input = form.querySelector('.marks-input');
  if (input) {
    input.classList.remove('invalid');
    input.removeAttribute('aria-invalid');
  }
}

function showFormError(form, message) {
  const error = form.querySelector('[data-role="marks-error"]');
  if (error) {
    error.textContent = message;
    error.hidden = false;
  }
  const input = form.querySelector('.marks-input');
  if (input) {
    input.classList.add('invalid');
    input.setAttribute('aria-invalid', 'true');
    input.focus();
  }
}

function syncMarksPeers(form, input) {
  const key = teamKey(form.dataset.event, form.dataset.team);
  const slider = form.querySelector('.marks-slider');
  const numberInput = form.querySelector('.marks-input');
  state.drafts.set(key, input.value);
  clearFormError(form);
  if (input === numberInput && slider) {
    const n = Number(input.value);
    slider.value = input.value !== '' && Number.isFinite(n) ? String(Math.min(50, Math.max(0, n))) : '0';
  } else if (input === slider && numberInput) {
    numberInput.value = input.value;
  }
}

async function handleAuthLoss(message) {
  try {
    await signOut(auth);
  } catch (_) {}
  state.viewer = null;
  state.notice = message;
  state.activeEventId = '';
  state.activeTeamId = '';
  state.drafts.clear();
  state.skipped.clear();
  await refreshPortal({ showLoading: true });
}

async function handleSignOut() {
  try {
    await signOut(auth);
  } catch (_) {}
  state.viewer = null;
  state.loginBusy = false;
  state.loginError = '';
  state.activeEventId = '';
  state.activeTeamId = '';
  state.drafts.clear();
  state.skipped.clear();
  state.notice = '';
  toast(t('jd.switchJudge'), 'success');
  await refreshPortal({ showLoading: true });
}

async function handleJudgeSignIn(uid) {
  if (!uid || state.loginBusy) return;
  state.loginBusy = true;
  state.loginError = '';
  state.notice = '';
  render();
  try {
    const result = await callFunction('judgeSignIn', { uid });
    await signInWithCustomToken(auth, result.token);
    try {
      if (auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
        await auth.currentUser.getIdToken(true);
      }
    } catch (_) {}
    const data = await callFunction('getJudgePortal');
    applyPortal(data);
    if (state.viewer) {
      state.activeEventId = '';
      state.activeTeamId = '';
      state.drafts.clear();
      state.skipped.clear();
      toast(t('jd.welcome', { name: state.viewer.name || state.viewer.departmentId || '' }), 'success');
      try {
        window.scrollTo({ top: 0 });
      } catch (_) {}
    } else {
      state.loginError = t('errors.PROFILE_MISSING');
      try {
        await signOut(auth);
      } catch (_) {}
    }
  } catch (err) {
    const message = errorMessage(err);
    state.loginError = message;
    toast(message, 'error');
    try {
      await signOut(auth);
    } catch (_) {}
    // Refresh settings/auth mode so a closed-portal or inactive response is
    // reflected immediately in the UI.
    try {
      const data = await callFunction('getJudgePortal');
      applyPortal(data);
    } catch (_) {}
  } finally {
    state.loginBusy = false;
    render();
  }
}

function bind(root, activeEvent) {
  const retry = root.querySelector('[data-action="retry-load"]');
  if (retry) retry.onclick = () => refreshPortal({ showLoading: true });

  const switchBtn = root.querySelector('[data-action="judge-switch"]');
  if (switchBtn) switchBtn.onclick = () => handleSignOut();
  const signOutBtn = root.querySelector('[data-action="judge-signout"]');
  if (signOutBtn) signOutBtn.onclick = () => handleSignOut();

  const judgeSelect = root.querySelector('[data-testid="judge-select"]');
  if (judgeSelect) {
    judgeSelect.onchange = () => {
      const uid = judgeSelect.value || '';
      if (uid) handleJudgeSignIn(uid);
    };
  }

  root.querySelectorAll('[data-action="open-event"]').forEach((btn) => {
    btn.onclick = () => {
      state.activeEventId = btn.dataset.id || '';
      state.activeTeamId = '';
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
  });

  root.querySelectorAll('[data-action="back-events"]').forEach((btn) => {
    btn.onclick = () => {
      state.activeEventId = '';
      state.activeTeamId = '';
      render();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    };
  });

  if (!activeEvent) return;

  root.querySelectorAll('[data-action="select-team"]').forEach((btn) => {
    btn.onclick = () => {
      state.activeTeamId = btn.dataset.team || '';
      render();
      focusActiveMarks();
      scrollActiveQueue();
    };
  });

  const prevBtn = root.querySelector('[data-action="previous-team"]');
  if (prevBtn) prevBtn.onclick = () => cycleTeam(activeEvent, -1);
  const nextBtn = root.querySelector('[data-action="next-team"]');
  if (nextBtn) nextBtn.onclick = () => cycleTeam(activeEvent, 1);

  root.querySelectorAll('[data-action="skip-team"]').forEach((btn) => {
    btn.onclick = () => {
      const teamId = btn.dataset.team || state.activeTeamId;
      if (!teamId) return;
      const key = teamKey(activeEvent.id, teamId);
      const wasSkipped = state.skipped.has(key);
      if (wasSkipped) {
        state.skipped.delete(key);
        state.activeTeamId = teamId;
      } else {
        state.skipped.add(key);
        const next = nextPendingAfter(activeEvent, teamId);
        if (next) state.activeTeamId = next.id;
      }
      render();
      if (state.activeTeamId !== teamId || wasSkipped) focusActiveMarks();
      scrollActiveQueue();
    };
  });

  const form = root.querySelector('.judge-score-form');
  if (form) {
    const numberInput = form.querySelector('.marks-input');
    const slider = form.querySelector('.marks-slider');
    if (numberInput) {
      numberInput.oninput = () => syncMarksPeers(form, numberInput);
    }
    if (slider) {
      slider.oninput = () => syncMarksPeers(form, slider);
    }
    form.onsubmit = async (ev) => {
      ev.preventDefault();
      if (form.dataset.saving === 'true') return;
      const eventId = form.dataset.event;
      const teamId = form.dataset.team;
      const key = teamKey(eventId, teamId);
      const raw = state.drafts.has(key) ? state.drafts.get(key) : numberInput ? numberInput.value : '';
      const checked = validateMarksInput(raw, allowDecimals());
      if (!checked.ok) {
        showFormError(form, t(`errors.${checked.errorKey}`));
        return;
      }
      const team = sortedTeams().find((item) => item.id === teamId) || { name: '' };
      const btn = form.querySelector('[type="submit"]');
      form.dataset.saving = 'true';
      clearFormError(form);
      if (numberInput) numberInput.disabled = true;
      if (slider) slider.disabled = true;
      btn.disabled = true;
      setBusy(btn, true, t('jd.saving'));
      try {
        const result = await callFunction('saveScore', { eventId, teamId, marks: checked.value });
        state.drafts.delete(key);
        state.skipped.delete(key);
        state.scores = state.scores.filter((s) => !(s.eventId === eventId && s.teamId === teamId));
        state.scores.push({
          id: `${eventId}__${teamId}`,
          eventId,
          teamId,
          marks: checked.value,
          version: 1,
        });
        state.activeTeamId = '';
        render();
        const progress = eventProgress(state.teams, [eventById(eventId)].filter(Boolean), state.scores).get(eventId);
        if (result.eventCompleted || (progress && progress.completed)) {
          toast(t('jd.eventCompletedToast', { event: eventById(eventId)?.name || activeEvent.name || '' }), 'success');
        } else if (checked.value === 0) {
          toast(t('jd.scoreSavedZero', { team: team.name || '' }), 'success');
        } else {
          toast(t('jd.scoreSaved', { team: team.name || '' }), 'success');
        }
        scrollActiveQueue();
        if (!(progress && progress.completed)) focusActiveMarks();
        refreshPortal({ silent: true });
      } catch (err) {
        const message = errorMessage(err);
        toast(message, 'error');
        const errKey = err && err.luminaKey;
        if (AUTH_LOSS_KEYS.has(errKey)) {
          await handleAuthLoss(message);
          return;
        }
        form.dataset.saving = 'false';
        if (numberInput) numberInput.disabled = false;
        if (slider) slider.disabled = false;
        btn.disabled = false;
        setBusy(btn, false);
        if (errKey === 'EVENT_NOT_ASSIGNED' || errKey === 'ALREADY_SCORED' || errKey === 'JUDGING_CLOSED') {
          refreshPortal({ silent: true });
        }
      }
    };
  }
}

export async function mountJudgePortal() {
  const root = $('#judgePortal');
  if (!root) return;
  stopSubscriptions();
  state = createState();
  mounted = true;
  state.loading = true;
  state.loadingText = t('jd.sessionChecking');
  render();
  subscribePublic();

  const params = new URLSearchParams(window.location.search);
  const linkJudge = (params.get('judge') || '').trim();
  const linkCode = (params.get('code') || '').trim();
  const hasLink = params.has('judge') || params.has('code');
  // Remove the one-time access code from the address bar / history entry
  // before any network request so it is not left visible or copied onward.
  if (hasLink) {
    try {
      window.history.replaceState(null, '', window.location.pathname + window.location.hash);
    } catch (_) {}
  }

  try {
    let data = await callFunction('getJudgePortal');
    applyPortal(data);
    const requireAccess = state.authMode && state.authMode.requireJudgeAccessCode === true;
    if (hasLink && requireAccess) {
      if (!linkJudge || !linkCode) {
        state.notice = t('jd.verifyLinkInvalid');
      } else {
        try {
          const verified = await callFunction('verifyJudgeAccess', {
            judgeId: linkJudge,
            accessCode: linkCode,
          });
          await signInWithCustomToken(auth, verified.token);
          try {
            if (auth.currentUser && typeof auth.currentUser.getIdToken === 'function') {
              await auth.currentUser.getIdToken(true);
            }
          } catch (_) {}
          state.linkedVerified = true;
          data = await callFunction('getJudgePortal');
          applyPortal(data);
        } catch (err) {
          console.warn('[judge portal] access link verification failed', err);
          const key = err && err.luminaKey;
          state.notice = key === 'INVALID_ACCESS_CODE' ? t('jd.verifyLinkInvalid') : errorMessage(err);
        }
      }
    }
    if (state.linkedVerified && state.viewer) {
      toast(t('jd.verifyLinkSuccess', { name: state.viewer.name || state.viewer.departmentId || state.viewer.judgeId || '' }), 'success');
    }
  } catch (err) {
    console.warn('[judge portal] initial load failed', err);
    state.error = errorMessage(err);
  } finally {
    state.loading = false;
    render();
  }
  if (state.linkedVerified && state.viewer) {
    // A fresh link verification is a deliberate entry: ensure the event list
    // starts at the top.
    try {
      window.scrollTo({ top: 0 });
    } catch (_) {}
  }
}
