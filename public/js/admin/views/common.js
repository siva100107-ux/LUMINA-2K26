// LUMINA 2K26 — Admin Console view renderers.
// Every renderer receives the realtime store plus the permission flag resolved
// by the console shell and returns localized HTML using the existing design
// system classes. No privileged decisions are made here: the server always
// re-checks role, permission, assignment and lock state.
import { t, hasKey, getLang } from '../../i18n.js';
import { esc, icon, formatDateTime, formatRelative, formatBytes, initials } from '../../ui.js';
import {
  assessReadiness,
  buildLiveStandings,
  computeEventStandings,
  eventProgress,
  formatMarks,
  round2,
} from '../../lib/scoring.js';
import {
  buildCompleteReport,
  buildEventReport,
  buildTeamReport,
  renderReportHtml,
} from '../../reports.js';
import { ACCENTS, getAccent } from '../../theme.js';

const PERMISSION_KEYS = [
  'teams',
  'events',
  'judges',
  'scores',
  'reports',
  'leaderboard',
  'finalResults',
  'backups',
];

function roleLabel(role) {
  if (role === 'super') return t('role.super');
  if (role === 'admin') return t('role.admin');
  if (role === 'judge') return t('role.judge');
  return t('role.system');
}

function permLabel(key) {
  const k = `perm.${key}`;
  return hasKey(k) ? t(k) : key;
}

function canStore(store, permission) {
  if (store.role === 'super') return true;
  if (store.role !== 'admin') return false;
  return !!(store.profile && store.profile.permissions && store.profile.permissions[permission] === true);
}

function isLocked(store) {
  return !!(store.finalResults && store.finalResults.locked === true);
}

function millis(value) {
  if (!value) return 0;
  if (typeof value.toMillis === 'function') {
    try {
      return value.toMillis();
    } catch (_) {
      return 0;
    }
  }
  if (typeof value.seconds === 'number') return value.seconds * 1000;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? 0 : d.getTime();
}

function pageHead(title, subtitle, actions = '') {
  return `<div class="page-head"><div><h2>${esc(title)}</h2>${subtitle ? `<p>${esc(subtitle)}</p>` : ''}</div>${actions ? `<div class="page-actions">${actions}</div>` : ''}</div>`;
}

function emptyBox(iconName, title, desc = '', actionHtml = '') {
  return `<div class="empty"><span class="empty-icon">${icon(iconName)}</span><h3>${esc(title)}</h3>${desc ? `<p>${esc(desc)}</p>` : ''}${actionHtml}</div>`;
}

function table(headers, rowsHtml, emptyHtml = '') {
  const body = rowsHtml || `<tr><td colspan="${headers.length}">${emptyHtml || emptyBox('layers', t('common.noData'))}</td></tr>`;
  return `<div class="table-wrap"><table><thead><tr>${headers.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${body}</tbody></table></div>`;
}

function pill(text, tone = '') {
  return `<span class="pill-note ${tone}">${esc(text)}</span>`;
}

function progressBar(pct, success = false) {
  const value = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0));
  return `<div class="progress ${success ? 'success' : ''}"><span style="width:${value}%"></span></div>`;
}

function teamCell(team) {
  if (!team) return '<span class="muted">—</span>';
  return `<span class="team-cell"><i class="color-dot" style="background:${esc(team.color || 'var(--accent)')}"></i><span class="team-name">${esc(team.name)}</span></span>`;
}

function actionBtn(action, id, label, { tone = 'secondary', ico = '', disabled = false, title = '' } = {}) {
  const cls = tone === 'danger' ? 'btn btn-danger btn-sm' : tone === 'ghost' ? 'btn btn-ghost btn-sm' : 'btn btn-secondary btn-sm';
  return `<button type="button" class="${cls}" data-action="${esc(action)}" data-id="${esc(id)}"${disabled ? ' disabled' : ''}${title ? ` title="${esc(title)}"` : ''}>${ico ? icon(ico) : ''}${esc(label)}</button>`;
}

function rowActions(buttons) {
  return `<div class="row-actions">${buttons.join('')}</div>`;
}

function eventLookup(store) {
  const map = new Map();
  for (const ev of store.events) map.set(ev.id, ev);
  return (id) => map.get(id) || null;
}

function teamLookup(store) {
  const map = new Map();
  for (const team of store.teams) map.set(team.id, team);
  return (id) => map.get(id) || null;
}

function judgeLookup(store) {
  const map = new Map();
  for (const j of store.judges) map.set(j.uid || j.id, j);
  return (id) => (id ? map.get(id) || null : null);
}

function judgeDeptLabel(judge) {
  if (!judge) return '—';
  return judge.departmentId || judge.judgeId || '—';
}

function judgeOptionLabel(judge) {
  if (!judge) return '';
  const dept = judge.departmentId || judge.judgeId || '';
  return dept ? `${judge.name || ''} (${dept})` : (judge.name || '');
}

function eventJudgeCell(store, ev) {
  if (!ev.judgeId) {
    return `<span class="pill-note warn">${esc(t('events.judgeNotAssigned'))}</span>`;
  }
  const judge = judgeLookup(store)(ev.judgeId);
  if (!judge) {
    return `<span><strong>${esc(t('events.unknownJudge'))}</strong> <span class="mono-sm">${esc(ev.judgeId)}</span></span>`;
  }
  return `<span class="team-cell"><span class="team-name">${esc(judge.name)}</span> <span class="mono-sm">${esc(judgeDeptLabel(judge))}</span>${judge.active === false ? ` ${pill(t('common.inactive'), 'warn')}` : ''}</span>`;
}

function eventAssignmentBadge(ev) {
  return ev.judgeId
    ? `<span class="pill-note success">${icon('userCheck')} ${esc(t('events.assignedStatus'))}</span>`
    : `<span class="pill-note warn">${icon('alert')} ${esc(t('events.judgeNotAssigned'))}</span>`;
}

function eventCompletionBadge(p) {
  return p && p.completed
    ? `<span class="pill-note success">${icon('checkCircle')} ${esc(t('events.completed'))}</span>`
    : `<span class="pill-note warn">${icon('clock')} ${esc(t('events.pending'))}</span>`;
}

function eventProgressCell(p) {
  const scored = p ? p.scored : 0;
  const total = p ? p.total : 0;
  const pct = total > 0 ? Math.round((scored / total) * 100) : 0;
  return `<div>${progressBar(pct, p && p.completed)}<div class="cell-sub mt-4">${esc(t('events.teamsScored'))} · ${scored} / ${total}</div></div>`;
}

function historyItem(h) {
  const prev = h.previousMarks === null || h.previousMarks === undefined ? t('scores.pendingCell') : formatMarks(h.previousMarks);
  const next = formatMarks(h.newMarks);
  const actionKey = h.action === 'judge_save' ? 'scores.action.judge_save' : h.action === 'correction' ? 'scores.action.correction' : 'scores.action.admin_edit';
  const actionText = hasKey(actionKey) ? t(actionKey) : String(h.action || '');
  const actor = h.actorName || '—';
  return `<div class="history-item">
    <div class="h-top">
      <span class="h-marks"><span class="from">${esc(prev)}</span> → <span class="to">${esc(next)}</span></span>
      <span class="pill-note">${esc(actionText)}</span>
    </div>
    <div class="h-meta">${esc(h.eventName || '—')} · ${esc(h.teamName || '—')}${h.scoreVersionAfter ? ` · v${esc(h.scoreVersionAfter)}` : ''}${h.releaseVersion ? ` · ${esc(t('fr.version', { v: h.releaseVersion }))}` : ''}</div>
    <div class="h-meta">${esc(t('scores.historyBy'))}: ${esc(actor)}${h.actorId ? ` (${esc(h.actorId)})` : ''} · ${esc(roleLabel(h.actorRole))} · ${esc(formatDateTime(h.createdAt))}</div>
    ${h.reason ? `<div class="h-reason">“${esc(h.reason)}”</div>` : ''}
  </div>`;
}

// ---------------------------------------------------------------------------
// Overview
// ---------------------------------------------------------------------------
export function overview(store) {
  const progress = eventProgress(store.teams, store.events, store.scores);
  const readiness = assessReadiness(store.teams, store.events, store.scores);
  const teamIds = new Set(store.teams.map((x) => x.id));
  const eventIds = new Set(store.events.map((x) => x.id));
  const savedCount = store.scores.filter(
    (s) => teamIds.has(s.teamId) && eventIds.has(s.eventId) && typeof s.marks === 'number' && Number.isFinite(s.marks)
  ).length;
  const possible = store.teams.length * store.events.length;
  const pendingScores = Math.max(0, possible - savedCount);
  let completedEvents = 0;
  for (const p of progress.values()) if (p.completed) completedEvents += 1;
  const assignedEvents = store.events.filter((e) => !!e.judgeId).length;
  const fr = store.finalResults;
  const frStatus = fr && fr.published
    ? `${t('overview.releasedV', { v: fr.version || 1 })}${fr.locked ? ` · ${t('overview.locked')}` : ''}`
    : t('overview.notReleased');

  const stats = [
    { icon: 'users', value: store.teams.length, label: t('overview.totalTeams'), foot: `${savedCount} / ${possible} ${t('common.scores').toLowerCase()}`, accent: true },
    { icon: 'flag', value: store.events.length, label: t('overview.totalEvents'), foot: t('overview.eventProgress') },
    { icon: 'gavel', value: store.judges.length, label: t('overview.totalJudges'), foot: `${store.judges.filter((j) => j.active !== false).length} ${t('common.active').toLowerCase()}` },
    { icon: 'checkCircle', value: `${completedEvents}/${store.events.length}`, label: t('overview.completedEvents'), foot: `${readiness.pendingEvents} ${t('overview.pendingEvents').toLowerCase()}` },
  ];

  const statCards = stats
    .map(
      (s) => `<article class="stat-card ${s.accent ? 'accent' : ''}">
        <div class="stat-top"><span class="stat-ico">${icon(s.icon)}</span><span class="stat-tag">${esc(t('common.live'))}</span></div>
        <div class="stat-val">${esc(String(s.value))}</div>
        <div class="stat-lbl">${esc(s.label)}</div>
        <div class="stat-foot">${esc(s.foot)}</div>
      </article>`
    )
    .join('');

  const eventRows = store.events.length
    ? store.events
        .map((ev) => {
          const p = progress.get(ev.id) || { scored: 0, total: store.teams.length, completed: false };
          const pct = p.total > 0 ? Math.round((p.scored / p.total) * 100) : 0;
          return `<div class="event-progress-row">
            <div class="epr-top">
              <span class="epr-name">${icon(p.completed ? 'checkCircle' : 'flag')}${esc(ev.name)}${!ev.judgeId ? ` ${pill(t('events.judgeNotAssigned'), 'warn')}` : ''}</span>
              <span class="epr-num">${esc(t('overview.scored', { scored: p.scored, total: p.total }))}</span>
            </div>
            ${progressBar(pct, p.completed)}
          </div>`;
        })
        .join('')
    : `<p class="muted small">${esc(t('overview.noEventsYet'))}</p>`;

  const standings = buildLiveStandings({ teams: store.teams, events: store.events, scores: store.scores });
  const boardRows = standings.rows
    .slice(0, 6)
    .map(
      (r) => `<tr><td><strong>#${esc(String(r.rank))}</strong></td><td>${teamCell({ id: r.teamId, name: r.name, color: r.color })}</td><td><strong>${esc(formatMarks(r.total))}</strong></td></tr>`
    )
    .join('');
  const leaderboardPanel = `<section class="panel">
    <div class="panel-head"><div><h3>${esc(t('overview.leaderboard'))}</h3><p>${esc(t('overview.liveBoardNote'))}</p></div>${canStore(store, 'leaderboard') ? `<button type="button" class="btn btn-ghost btn-sm" data-nav="leaderboard">${esc(t('common.viewAll'))}</button>` : ''}</div>
    ${store.teams.length && store.events.length ? table([t('common.rank'), t('common.team'), t('common.total')], boardRows) : emptyBox('trophy', t('overview.leaderboard'), store.teams.length ? t('overview.noEventsYet') : t('overview.noScoresYet'))}
    <p class="form-note mt-12">${esc(t('overview.liveBoardNote'))}</p>
  </section>`;

  const notificationRows = store.notifications.length
    ? store.notifications
        .slice(0, 5)
        .map((n) => {
          const unread = Array.isArray(n.readBy) ? !n.readBy.includes(store.uid) : true;
          return `<div class="pulse-item"><span class="pi-ico ${n.type && /fail|error/i.test(n.type) ? 'danger' : ''}">${icon(n.type && /fail|error/i.test(n.type) ? 'alert' : 'bell')}</span><div class="pi-body"><div class="pi-title">${esc(n.title || n.type || '')}</div><div class="pi-msg">${esc(n.message || '')}</div><div class="pi-time">${esc(formatRelative(n.createdAt))}${unread ? ` · ${esc(t('common.pending'))}` : ''}</div></div></div>`;
        })
        .join('')
    : `<p class="muted small">${esc(t('overview.noNotifications'))}</p>`;

  let activityHtml;
  if (store.role === 'super') {
    activityHtml = store.logs.length
      ? store.logs
          .slice(0, 5)
          .map((x) => {
            const typeKey = `act.${x.type}`;
            const title = hasKey(typeKey) ? t(typeKey) : String(x.type || '');
            return `<div class="pulse-item"><span class="pi-ico">${icon('history')}</span><div class="pi-body"><div class="pi-title">${esc(title)}</div><div class="pi-msg">${esc(x.description || '')}</div><div class="pi-time">${esc(formatRelative(x.createdAt))} · ${esc(x.actorName || x.actorId || t('role.system'))}</div></div></div>`;
          })
          .join('')
      : `<p class="muted small">${esc(t('overview.noActivity'))}</p>`;
  } else {
    activityHtml = `<p class="muted small">${esc(t('overview.superOnlyActivity'))}</p>`;
  }

  const judgingOpen = store.settings && store.settings.judgingOpen === true;
  const judgingCard = `<section class="panel judging-control ${judgingOpen ? 'is-open' : 'is-closed'}" data-testid="judging-control" data-state="${judgingOpen ? 'open' : 'closed'}">
    <div class="jc-main">
      <span class="jc-ico">${icon(judgingOpen ? 'unlock' : 'lock')}</span>
      <div class="jc-copy">
        <div class="jc-head">
          <h3>${esc(t('judging.title'))}</h3>
          <span class="pill-note ${judgingOpen ? 'success' : 'warn'}" data-testid="judging-status" title="${esc(t(judgingOpen ? 'judging.openLabel' : 'judging.closedLabel'))}" aria-label="${esc(t(judgingOpen ? 'judging.openLabel' : 'judging.closedLabel'))}">${icon(judgingOpen ? 'unlock' : 'lock')} ${esc(t(judgingOpen ? 'judging.statusOpen' : 'judging.statusClosed'))}</span>
        </div>
        <p class="jc-desc">${esc(t(judgingOpen ? 'judging.openExplanation' : 'judging.closedExplanation'))}</p>
      </div>
    </div>
    ${store.role === 'super'
      ? `<div class="jc-action"><button type="button" class="btn btn-lg jc-toggle ${judgingOpen ? 'jc-close' : 'jc-open'}" data-action="${judgingOpen ? 'close-judging' : 'open-judging'}" data-testid="judging-toggle">${icon(judgingOpen ? 'lock' : 'unlock')} ${esc(t(judgingOpen ? 'judging.closeButton' : 'judging.openButton'))}</button></div>`
      : `<p class="form-note jc-restricted">${icon('lock')} <span>${esc(t('judging.superOnly'))}</span></p>`}
  </section>`;

  return `${pageHead(t('overview.title'), t('overview.subtitle'))}
    ${judgingCard}
    <div class="grid grid-4 mb-16">${statCards}</div>
    <div class="overview-grid">
      <div class="col gap-16">
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('overview.eventProgress'))}</h3><p>${esc(t('assign.summary', { assigned: assignedEvents, total: store.events.length }))}</p></div><span class="pill-note ${completedEvents === store.events.length && store.events.length > 0 ? 'success' : 'warn'}">${esc(completedEvents === store.events.length && store.events.length > 0 ? t('overview.allEventsComplete') : t('status.live'))}</span></div>
          <div class="kv-list mb-12">
            <div class="kv"><span class="k">${esc(t('overview.totalTeams'))}</span><span class="v">${store.teams.length}</span></div>
            <div class="kv"><span class="k">${esc(t('overview.completedScores'))}</span><span class="v">${savedCount} / ${possible}</span></div>
            <div class="kv"><span class="k">${esc(t('overview.pendingScores'))}</span><span class="v">${pendingScores}</span></div>
          </div>
          ${eventRows}
        </section>
        ${leaderboardPanel}
      </div>
      <aside class="overview-side">
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('overview.finalResults'))}</h3><p>${esc(t('fr.readinessSub'))}</p></div>${fr && fr.published ? pill(fr.locked ? t('overview.locked') : t('status.released'), fr.locked ? 'warn' : 'success') : pill(t('overview.notReleased'), 'warn')}</div>
          <div class="kv-list">
            <div class="kv"><span class="k">${esc(t('events.assignmentStatus'))}</span><span class="v">${assignedEvents} / ${store.events.length}</span></div>
            <div class="kv"><span class="k">${esc(t('overview.completedEvents'))}</span><span class="v">${completedEvents} / ${store.events.length}</span></div>
            <div class="kv"><span class="k">${esc(t('overview.finalResults'))}</span><span class="v">${esc(frStatus)}</span></div>
            ${fr && fr.published && fr.needsRepublish ? `<div class="kv"><span class="k">${esc(t('overview.correctionsPending'))}</span><span class="v"><span class="pill-note warn">${esc(t('fr.pendingCorrectionsBadge'))}</span></span></div>` : ''}
          </div>
          ${canStore(store, 'finalResults') ? `<div class="release-actions"><button type="button" class="btn btn-secondary btn-sm" data-nav="final-results">${icon('medal')} ${esc(t('overview.manageResults'))}</button></div>` : ''}
        </section>
        <section class="panel">
          <div class="panel-head"><h3>${esc(t('overview.recentNotifications'))}</h3></div>
          <div class="pulse-list">${notificationRows}</div>
        </section>
        <section class="panel">
          <div class="panel-head"><h3>${esc(t('overview.recentActivity'))}</h3></div>
          <div class="pulse-list">${activityHtml}</div>
        </section>
      </aside>
    </div>`;
}

// ---------------------------------------------------------------------------
// Teams
// ---------------------------------------------------------------------------
export function teams(store, canManage) {
  const locked = isLocked(store);
  const can = !!canManage && !locked;
  const actions = can
    ? `<button type="button" class="btn btn-primary" data-action="create-team">${icon('plus')} ${esc(t('teams.add'))}</button>`
    : '';
  const rows = store.teams
    .map((x) => {
      const scoreCount = store.scores.filter((s) => s.teamId === x.id).length;
      return `<tr>
        <td>${teamCell(x)}${x.description ? `<div class="cell-sub">${esc(x.description)}</div>` : ''}</td>
        <td>${esc(x.description || '—')}</td>
        <td>${esc(String(Number.isFinite(x.order) ? x.order : '—'))}${scoreCount ? `<div class="cell-sub">${esc(t('teams.savedScores', { count: scoreCount }))}</div>` : ''}</td>
        <td>${canStore(store, 'teams') ? rowActions([
          actionBtn('edit-team', x.id, t('common.edit'), { ico: 'edit', disabled: !can, title: locked ? t('teams.lockedHint') : '' }),
          actionBtn('delete-team', x.id, t('common.delete'), { tone: 'danger', ico: 'trash', disabled: !can, title: locked ? t('teams.lockedHint') : '' }),
        ]) : '—'}</td>
      </tr>`;
    })
    .join('');
  return `${pageHead(t('teams.title'), t('teams.subtitle'), actions)}
    ${locked && canStore(store, 'teams') ? `<p class="form-note mb-12">${icon('lock')} ${esc(t('teams.lockedHint'))}</p>` : ''}
    <section class="panel flush">
      ${table(
        [t('common.team'), t('common.description'), t('teams.order'), t('common.actions')],
        rows,
        emptyBox('users', t('teams.empty'), t('teams.emptyDesc'), can ? `<button type="button" class="btn btn-primary" data-action="create-team">${icon('plus')} ${esc(t('teams.add'))}</button>` : '')
      )}
    </section>`;
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------
// Search/filter state lives at module level so it survives realtime
// re-renders (the console re-renders this view on every store change).
let eventSearchQuery = '';
let eventCategoryFilter = '';
export function setEventSearch(query) {
  eventSearchQuery = String(query || '');
}
export function setEventCategoryFilter(category) {
  eventCategoryFilter = String(category || '');
}
function eventCategoryOf(ev) {
  return (ev && ev.category) || 'Cultural';
}
function eventCategoryLabel(ev) {
  const category = eventCategoryOf(ev);
  const key = `events.category.${category}`;
  return hasKey(key) ? t(key) : category;
}
export function eventCategoryLabelFor(category) {
  const key = `events.category.${category}`;
  return hasKey(key) ? t(key) : category;
}

export function events(store, canManage) {
  const locked = isLocked(store);
  const can = !!canManage && !locked;
  const progress = eventProgress(store.teams, store.events, store.scores);
  const assignedCount = store.events.filter((e) => !!e.judgeId).length;
  const actions = can
    ? `<button type="button" class="btn btn-primary" data-action="create-event">${icon('plus')} ${esc(t('events.add'))}</button>`
    : '';
  const categories = (store.session && Array.isArray(store.session.eventCategories) && store.session.eventCategories.length)
    ? store.session.eventCategories
    : ['Cultural', 'Technical', 'Creative', 'Literary'];
  const fallbackTemplates = [
    { name: 'Dance', category: 'Cultural' }, { name: 'Solo Dance', category: 'Cultural' }, { name: 'Group Dance', category: 'Cultural' },
    { name: 'Solo Singing', category: 'Cultural' }, { name: 'Group Singing', category: 'Cultural' }, { name: 'Mime', category: 'Cultural' },
    { name: 'Drama', category: 'Cultural' }, { name: 'Skit', category: 'Cultural' }, { name: 'Mimicry', category: 'Cultural' },
    { name: 'Instrumental Music', category: 'Cultural' },
    { name: 'PPT Presentation', category: 'Technical' }, { name: 'Coding Competition', category: 'Technical' }, { name: 'Debugging', category: 'Technical' },
    { name: 'Web Designing', category: 'Technical' }, { name: 'Technical Quiz', category: 'Technical' }, { name: 'Project Presentation', category: 'Technical' },
    { name: 'App Development', category: 'Technical' },
    { name: 'Short Film', category: 'Creative' }, { name: 'Photography', category: 'Creative' }, { name: 'Poster Designing', category: 'Creative' },
    { name: 'Digital Art', category: 'Creative' }, { name: 'Logo Designing', category: 'Creative' }, { name: 'Ad Making', category: 'Creative' },
    { name: 'Debate', category: 'Literary' }, { name: 'Quiz', category: 'Literary' }, { name: 'Essay Writing', category: 'Literary' },
    { name: 'Speech', category: 'Literary' }, { name: 'Poetry', category: 'Literary' },
  ];
  const sessionTemplates = (store.session && Array.isArray(store.session.eventTemplates)) ? store.session.eventTemplates : [];
  // Prefer the server-provided catalogue (source of truth). Fall back to the
  // built-in 28-option catalogue only when the session payload is missing/stale.
  const templates = sessionTemplates.length >= 28 ? sessionTemplates : fallbackTemplates;
  const query = eventSearchQuery.trim().toLowerCase();
  const filtered = store.events.filter((x) => {
    if (eventCategoryFilter && eventCategoryOf(x) !== eventCategoryFilter) return false;
    if (!query) return true;
    const haystack = `${x.name || ''} ${x.description || ''} ${eventCategoryLabel(x)} ${eventCategoryOf(x)}`.toLowerCase();
    return haystack.includes(query);
  });
  const rows = filtered
    .map((x) => {
      const p = progress.get(x.id) || { scored: 0, total: store.teams.length, completed: false };
      const isActive = x.active !== false;
      return `<tr>
        <td><strong>${esc(x.name)}</strong>${isActive ? '' : ` ${pill(t('events.inactive'), 'warn')}`}${x.description ? `<div class="cell-sub">${esc(x.description)}</div>` : ''}</td>
        <td>${pill(eventCategoryLabel(x))}</td>
        <td>${eventJudgeCell(store, x)}${!x.judgeId ? `<div class="cell-sub">${esc(t('events.judgeNotAssignedNote'))}</div>` : ''}</td>
        <td>${eventAssignmentBadge(x)}</td>
        <td>${eventProgressCell(p)}</td>
        <td>${eventCompletionBadge(p)}${isActive ? '' : `<div class="cell-sub">${esc(t('events.inactive'))}</div>`}</td>
        <td>${rowActions([
          actionBtn('view-event', x.id, t('events.viewDetails'), { ico: 'eye' }),
          ...(canStore(store, 'events') ? [
            actionBtn('edit-event', x.id, t('common.edit'), { ico: 'edit', disabled: !can, title: locked ? t('events.lockedHint') : '' }),
            actionBtn(isActive ? 'deactivate-event' : 'activate-event', x.id, isActive ? t('events.deactivate') : t('events.activate'), { ico: isActive ? 'lock' : 'check', disabled: !can, title: locked ? t('events.lockedHint') : '' }),
            actionBtn('delete-event', x.id, t('common.delete'), { tone: 'danger', ico: 'trash', disabled: !can, title: locked ? t('events.lockedHint') : '' }),
          ] : []),
        ])}</td>
      </tr>`;
    })
    .join('');
  const filterForm = `<form id="eventFilterForm" class="row wrap gap-8 mb-12">
      <label class="field grow" style="min-width:200px"><span class="field-label sr-only">${esc(t('common.search'))}</span><input class="input" name="search" type="search" value="${esc(eventSearchQuery)}" placeholder="${esc(t('events.searchPlaceholder'))}" aria-label="${esc(t('events.searchPlaceholder'))}"></label>
      <label class="field"><span class="field-label sr-only">${esc(t('events.filterCategory'))}</span><select class="select" name="category" data-event-category-filter aria-label="${esc(t('events.filterCategory'))}"><option value="">${esc(t('events.allCategories'))}</option>${categories.map((c) => `<option value="${esc(c)}"${c === eventCategoryFilter ? ' selected' : ''}>${esc(eventCategoryLabelFor(c))}</option>`).join('')}</select></label>
      <button type="submit" class="btn btn-secondary">${icon('search')}${esc(t('common.search'))}</button>
    </form>`;
  const emptyHtml = (query || eventCategoryFilter)
    ? emptyBox('flag', t('events.empty'), t('events.noFilterResults'))
    : emptyBox('flag', t('events.empty'), t('events.emptyDesc'), can ? `<button type="button" class="btn btn-primary" data-action="create-event">${icon('plus')} ${esc(t('events.add'))}</button>` : '');

  // Suggested templates (all 28 options). Existing Firestore records are the
  // source of truth; templates only create a record when an Admin chooses one.
  const existingByLower = new Map(store.events.map((ev) => [String(ev.name || '').trim().toLowerCase(), ev]));
  const templateRowsForCategory = (items) => items
    .map((tpl) => {
      const existing = existingByLower.get(String(tpl.name || '').trim().toLowerCase()) || null;
      const catLabel = eventCategoryLabelFor(tpl.category);
      const status = existing
        ? `<span class="pill-note success">${icon('checkCircle')} ${esc(t('events.templateAdded'))}</span>`
        : `<span class="pill-note">${icon('flag')} ${esc(t('events.template'))}</span>`;
      const action = existing
        ? `<span class="cell-sub">${esc(t('events.templateAddedNote'))}</span>`
        : (can
          ? `<button type="button" class="btn btn-secondary btn-sm" data-action="create-event-from-template" data-name="${esc(tpl.name)}" data-category="${esc(tpl.category)}">${icon('plus')}${esc(t('events.addTemplate'))}</button>`
          : `<span class="cell-sub muted">${esc(t('events.templateCreateHint'))}</span>`);
      return `<tr>
        <td><strong>${esc(tpl.name)}</strong>${existing ? `<div class="cell-sub">${esc(t('events.existingEvents'))}</div>` : `<div class="cell-sub">${esc(t('events.templateCreateHint'))}</div>`}</td>
        <td>${pill(catLabel)}</td>
        <td>${status}</td>
        <td>${action}</td>
      </tr>`;
    })
    .join('');
  const templateGroups = categories.map((category) => {
    const items = templates.filter((tpl) => tpl.category === category);
    if (!items.length) return '';
    const addedCount = items.filter((tpl) => existingByLower.has(String(tpl.name || '').trim().toLowerCase())).length;
    return `<section class="panel flush mb-12">
      <div class="panel-head"><div><h3>${esc(eventCategoryLabelFor(category))}</h3><p>${esc(t('events.totalTemplates', { count: items.length }))} · ${esc(t('events.templateAdded'))}: ${addedCount}/${items.length}</p></div>${pill(`${items.length}`, '')}</div>
      ${table([t('common.event'), t('events.category'), t('common.status'), t('common.actions')], templateRowsForCategory(items))}
    </section>`;
  }).join('');

  const addedTemplateCount = templates.filter((tpl) => existingByLower.has(String(tpl.name || '').trim().toLowerCase())).length;
  const remainingTemplateCount = Math.max(0, templates.length - addedTemplateCount);

  return `${pageHead(t('events.title'), t('events.subtitle'), actions)}
    <div class="badge-row mb-12">
      <span class="pill-note ${assignedCount === store.events.length && store.events.length > 0 ? 'success' : 'warn'}">${icon('userCheck')} ${esc(t('assign.summary', { assigned: assignedCount, total: store.events.length }))}</span>
      <span class="pill-note">${esc(t('events.fixedMarks'))} · ${esc(t('events.fixedMarksNote'))}</span>
      <span class="pill-note">${esc(t('events.totalTemplates', { count: templates.length || 28 }))}</span>
    </div>
    ${locked && canStore(store, 'events') ? `<p class="form-note mb-12">${icon('lock')} ${esc(t('events.lockedHint'))}</p>` : ''}
    <section class="panel mb-16">
      <div class="panel-head"><div><h3>${esc(t('events.existingEvents'))}</h3><p>${esc(t('events.existingEventsSub'))}</p></div>${pill(String(store.events.length), store.events.length ? '' : 'warn')}</div>
      ${filterForm}
      ${table(
        [t('common.event'), t('events.category'), t('events.judgeLabel'), t('events.assignmentStatus'), t('events.progress'), t('common.status'), t('common.actions')],
        rows,
        emptyHtml
      )}
    </section>

    <section class="panel mb-16">
      <div class="panel-head"><div><h3>${esc(t('events.suggestedTemplates'))}</h3><p>${esc(t('events.suggestedTemplatesSub'))}</p></div><span class="pill-note">${esc(t('events.remainingTemplates', { count: remainingTemplateCount }))}</span></div>
      <div class="badge-row mb-12">
        <span class="pill-note">${esc(t('events.totalTemplates', { count: templates.length || 28 }))}</span>
        <span class="pill-note success">${esc(t('events.templateAdded'))}: ${addedTemplateCount}</span>
        <span class="pill-note warn">${esc(t('events.remainingTemplates', { count: remainingTemplateCount }))}</span>
      </div>
      <p class="form-note mb-12">${esc(t('events.customEventNote'))}</p>
      ${templateGroups || emptyBox('flag', t('events.suggestedTemplates'), t('events.emptyDesc'))}
    </section>`;
}

// ---------------------------------------------------------------------------
// Judges (passwordless profiles)
// ---------------------------------------------------------------------------
export function judges(store, canManage) {
  const can = !!canManage;
  const actions = can
    ? `<button type="button" class="btn btn-primary" data-action="create-judge">${icon('plus')} ${esc(t('judges.add'))}</button>`
    : '';
  const rows = store.judges
    .map((x) => {
      const assigned = store.events.filter((e) => e.judgeId === x.uid);
      const toggleBtn = x.active !== false
        ? actionBtn('deactivate-judge', x.uid, t('judges.deactivate'), { ico: 'lock' })
        : actionBtn('activate-judge', x.uid, t('judges.activate'), { ico: 'unlock' });
      return `<tr data-testid="judge-row" data-judge-uid="${esc(x.uid)}">
        <td><strong>${esc(x.name)}</strong></td>
        <td class="mono-sm">${esc(judgeDeptLabel(x))}</td>
        <td><span class="pill-note ${x.active !== false ? 'success' : 'warn'}">${esc(x.active !== false ? t('common.active') : t('common.inactive'))}</span></td>
        <td>${esc(t('judges.assignedEvents', { count: assigned.length }))}</td>
        <td>${can ? rowActions([
          actionBtn('edit-judge', x.uid, t('common.edit'), { ico: 'edit' }),
          actionBtn('reset-judge', x.uid, t('judges.resetAccessCode'), { ico: 'key' }),
          toggleBtn,
          actionBtn('delete-judge', x.uid, t('common.delete'), { tone: 'danger', ico: 'trash' }),
        ]) : '—'}</td>
      </tr>`;
    })
    .join('');
  return `${pageHead(t('judges.title'), t('judges.passwordlessSubtitle'), actions)}
    <section class="panel flush">
      <div class="panel-head"><div><h3>${esc(t('nav.judges'))}</h3><p>${esc(t('judges.credentialsNote'))}</p></div></div>
      ${table(
        [t('judges.name'), t('judges.departmentId'), t('judges.statusCol'), t('judges.assignedEventsCol'), t('judges.actionsCol')],
        rows,
        emptyBox('gavel', t('judges.empty'), t('judges.emptyDesc'), can ? `<button type="button" class="btn btn-primary" data-action="create-judge">${icon('plus')} ${esc(t('judges.add'))}</button>` : '')
      )}
    </section>`;
}

// ---------------------------------------------------------------------------
// Normal Admins (Super Admin only)
// ---------------------------------------------------------------------------
export function admins(store, isSuperFlag) {
  const isSuperRole = !!isSuperFlag;
  const superAdmin = store.admins.find((a) => a.role === 'super') || null;
  const normal = store.admins.filter((a) => a.role !== 'super');
  const actions = isSuperRole
    ? `<button type="button" class="btn btn-primary" data-action="create-admin">${icon('plus')} ${esc(t('admins.add'))}</button>`
    : '';
  const superCard = superAdmin
    ? `<section class="panel mb-16"><div class="panel-head"><div><h3>${esc(t('admins.superAdmin'))}</h3><p>${esc(t('admins.superNote'))}</p></div>${pill(t('admins.allPermissions'), 'success')}</div>
        <div class="kv-list">
          <div class="kv"><span class="k">${esc(t('common.name'))}</span><span class="v">${esc(superAdmin.fullName || superAdmin.name || '—')}</span></div>
          <div class="kv"><span class="k">${esc(t('admins.adminId'))}</span><span class="v mono-sm">${esc(superAdmin.adminId || '—')}</span></div>
          <div class="kv"><span class="k">${esc(t('admins.gmail'))}</span><span class="v mono-sm">${esc(superAdmin.email || '—')}</span></div>
        </div></section>`
    : '';
  const rows = normal
    .map((x) => {
      const perms = PERMISSION_KEYS.filter((k) => x.permissions && x.permissions[k] === true);
      const permsHtml = perms.length
        ? `<div class="badge-row">${perms.map((k) => pill(permLabel(k))).join('')}</div>`
        : `<span class="muted small">${esc(t('admins.noPermissions'))}</span>`;
      return `<tr>
        <td><strong>${esc(x.fullName || x.name || '—')}</strong>${x.recoveryEmail ? `<div class="cell-sub">${esc(x.recoveryEmail)}</div>` : ''}</td>
        <td class="mono-sm">${esc(x.adminId || '')}</td>
        <td>${permsHtml}</td>
        <td>${isSuperRole ? rowActions([
          actionBtn('edit-admin', x.uid, t('common.edit'), { ico: 'edit' }),
          actionBtn('reset-admin', x.uid, t('admins.resetPassword'), { ico: 'key' }),
          actionBtn('delete-admin', x.uid, t('common.delete'), { tone: 'danger', ico: 'trash' }),
        ]) : '—'}</td>
      </tr>`;
    })
    .join('');
  return `${pageHead(t('admins.title'), t('admins.subtitle'), actions)}
    ${superCard}
    <section class="panel flush">
      <div class="panel-head"><div><h3>${esc(t('admins.normalAdmins'))}</h3><p>${esc(t('admins.permissionsHint'))}</p></div>${pill(String(normal.length), '')}</div>
      ${table(
        [t('common.name'), t('admins.loginIdLabel'), t('admins.permissions'), t('common.actions')],
        rows,
        emptyBox('shield', t('admins.empty'), t('admins.emptyDesc'))
      )}
    </section>
    <p class="form-note mt-12">${esc(t('admins.credentialsNote'))}</p>`;
}

// ---------------------------------------------------------------------------
// Judge Assignments
// ---------------------------------------------------------------------------
export function assignments(store, canAssignFlag) {
  const locked = isLocked(store);
  const canAssign = !!canAssignFlag && !locked;
  const activeJudges = store.judges.filter((j) => j.active !== false);
  const assignedCount = store.events.filter((e) => !!e.judgeId).length;
  const rows = store.events
    .map((ev) => {
      const p = eventProgress(store.teams, [ev], store.scores).get(ev.id) || { scored: 0, total: store.teams.length };
      const options = [];
      options.push(`<option value="">${esc(t('assign.unassigned'))}</option>`);
      const current = store.judges.find((j) => j.uid === ev.judgeId);
      const list = [...activeJudges];
      if (current && current.active === false && !list.some((j) => j.uid === current.uid)) list.push(current);
      for (const j of list) {
        const suffix = j.active === false ? ` · ${t('common.inactive')}` : '';
        options.push(`<option value="${esc(j.uid)}"${j.uid === ev.judgeId ? ' selected' : ''}>${esc(judgeOptionLabel(j))}${esc(suffix)}</option>`);
      }
      return `<tr>
        <td><strong>${esc(ev.name)}</strong>${ev.description ? `<div class="cell-sub">${esc(ev.description)}</div>` : ''}</td>
        <td>${eventJudgeCell(store, ev)}</td>
        <td><select class="select" data-assignment="${esc(ev.id)}" ${canAssign ? '' : 'disabled'} aria-label="${esc(ev.name)}">${options.join('')}</select>${ev.judgeId ? `<div class="cell-sub mt-4">${esc(t('events.assignedStatus'))}</div>` : `<div class="cell-sub mt-4">${esc(t('events.judgeNotAssignedNote'))}</div>`}</td>
        <td>${esc(t('assign.scored', { scored: p.scored, total: p.total }))}</td>
        <td>${canStore(store, 'events') || canStore(store, 'judges') ? rowActions([actionBtn('assign-judge', ev.id, t('common.save'), { tone: 'primary', ico: 'check', disabled: !canAssign, title: locked ? t('assign.locked') : '' })]) : '—'}</td>
      </tr>`;
    })
    .join('');
  const workload = store.judges.length
    ? store.judges
        .map((j) => {
          const count = store.events.filter((e) => e.judgeId === j.uid).length;
          return `<span class="pill-note ${j.active === false ? 'warn' : ''}">${esc(judgeOptionLabel(j))} · ${esc(t('assign.workload', { count }))}${j.active === false ? ` · ${esc(t('common.inactive'))}` : ''}</span>`;
        })
        .join('')
    : `<span class="muted small">${esc(t('judges.empty'))}</span>`;

  return `${pageHead(t('assign.title'), t('assign.subtitle'))}
    <section class="panel mb-16">
      <div class="panel-head"><div><h3>${esc(t('assign.summary', { assigned: assignedCount, total: store.events.length }))}</h3><p>${esc(t('assign.note'))}</p></div>${pill(assignedCount === store.events.length && store.events.length > 0 ? t('events.assignedStatus') : t('events.judgeNotAssigned'), assignedCount === store.events.length && store.events.length > 0 ? 'success' : 'warn')}</div>
      <div class="badge-row"><strong class="small">${esc(t('assign.judgeStatus'))}:</strong> ${workload}</div>
      ${locked ? `<p class="form-note mt-12">${icon('lock')} ${esc(t('assign.locked'))}</p>` : ''}
      ${!activeJudges.length && store.events.length ? `<p class="form-note mt-12">${esc(t('assign.noJudges'))}</p>` : ''}
      <p class="form-note mt-12">${esc(t('assign.hint'))}</p>
    </section>
    <section class="panel flush">
      ${table(
        [t('assign.event'), t('assign.assignedJudge'), t('assign.assignJudge'), t('events.progress'), t('common.actions')],
        rows,
        emptyBox('userCheck', t('assign.empty'), t('assign.emptyDesc'))
      )}
    </section>`;
}

// ---------------------------------------------------------------------------
// Scores & audit (Admin-only corrections, optimistic concurrency)
// ---------------------------------------------------------------------------
export function scores(store, canEditFlag) {
  const fr = store.finalResults;
  const locked = !!(fr && fr.locked === true);
  const published = !!(fr && fr.published === true);
  const isReleaser = published && (store.role === 'super' || (!!fr.releasedByUid && fr.releasedByUid === store.uid));
  const canCorrect = !!canEditFlag && !locked && (!published || isReleaser);
  const evName = eventLookup(store);
  const tmName = teamLookup(store);
  const jLookup = judgeLookup(store);

  let banners = '';
  if (locked) {
    banners += `<div class="panel panel-warn mb-16"><div class="row gap-8">${icon('lock')}<strong>${esc(t('scores.lockedBanner'))}</strong></div></div>`;
  }
  if (published && isReleaser && !locked) {
    banners += `<div class="panel panel-info mb-16"><div class="row gap-8">${icon('history')}<span>${esc(t('scores.correctionBanner', { v: fr.version || 1 }))}</span></div></div>`;
  } else if (published && !isReleaser) {
    banners += `<div class="panel panel-warn mb-16"><div class="row gap-8">${icon('info')}<span>${esc(t('scores.onlyReleaser', { name: fr.releasedByName || '—' }))}</span></div></div>`;
  }
  if (!canEditFlag) {
    banners += `<div class="panel panel-info mb-16"><div class="row gap-8">${icon('eye')}<span>${esc(t('scores.readOnlyNoPerm'))}</span></div></div>`;
  }

  const saved = [...store.scores].sort((a, b) => millis(b.updatedAt) - millis(a.updatedAt));
  const savedRows = saved
    .map((s) => {
      const ev = evName(s.eventId);
      const tm = tmName(s.teamId);
      const judge = jLookup(s.judgeId);
      const judgeText = s.judgeName
        || (judge && judgeOptionLabel(judge))
        || s.judgeLoginId
        || s.judgeId
        || '—';
      const updatedBy = s.updatedByName || (s.updatedByRole === 'judge' ? judgeText : '—');
      const roleText = s.updatedByRole ? roleLabel(s.updatedByRole) : '';
      const canEditRow = canCorrect;
      const editTitle = locked
        ? t('scores.lockedBanner')
        : published && !isReleaser
          ? t('scores.onlyReleaser', { name: fr.releasedByName || '—' })
          : '';
      return `<tr>
        <td>${ev ? `<strong>${esc(ev.name)}</strong>` : esc(s.eventName || s.eventId || '—')}</td>
        <td>${tm ? teamCell(tm) : esc(s.teamName || s.teamId || '—')}</td>
        <td><strong>${esc(formatMarks(s.marks))}</strong>${s.marks === 0 ? `<div class="cell-sub">${esc(t('scores.zerosNote'))}</div>` : ''}</td>
        <td>v${esc(String(s.version || 1))}</td>
        <td>${esc(judgeText)}</td>
        <td>${esc(updatedBy)}${roleText ? `<div class="cell-sub">${esc(roleText)}</div>` : ''}</td>
        <td>${esc(formatDateTime(s.updatedAt || s.createdAt))}</td>
        <td>${rowActions([
          actionBtn('edit-score', s.id, t('scores.editScore'), { ico: 'edit', disabled: !canEditRow, title: editTitle }),
          actionBtn('score-history', s.id, t('scores.historyBtn'), { tone: 'ghost', ico: 'history' }),
        ])}</td>
      </tr>`;
    })
    .join('');

  // Pending cells derived from actual scores (never cached counters).
  const savedKeys = new Set(store.scores.map((s) => `${s.eventId}::${s.teamId}`));
  const pending = [];
  for (const ev of store.events) {
    if (ev.active === false) continue; // inactive events accept no new scores
    for (const tm of store.teams) {
      if (!savedKeys.has(`${ev.id}::${tm.id}`)) pending.push({ ev, tm });
    }
  }
  const pendingRows = pending
    .map(
      ({ ev, tm }) => `<tr>
        <td><strong>${esc(ev.name)}</strong></td>
        <td>${teamCell(tm)}</td>
        <td><span class="pill-note warn">${icon('clock')} ${esc(t('scores.pendingCell'))}</span></td>
        <td class="cell-sub">${esc(t('scores.pendingCannotEdit'))}</td>
      </tr>`
    )
    .join('');

  const recentHistory = Array.isArray(store.scoreHistory) ? store.scoreHistory.slice(0, 25) : [];
  const historyHtml = !store.ready.scoreHistory
    ? `<p class="muted small">${icon('clock')} ${esc(t('scores.historyLoad'))}</p>`
    : recentHistory.length
      ? `<div class="history-list">${recentHistory.map(historyItem).join('')}</div>`
      : `<p class="muted small">${esc(t('scores.noHistory'))}</p>`;

  return `${pageHead(t('scores.title'), t('scores.subtitle'))}
    ${banners}
    <div class="badge-row mb-12">
      <span class="pill-note">${esc(store.settings.allowDecimals ? t('scores.decimalsOn') : t('scores.decimalsOff'))}</span>
      <span class="pill-note">${esc(t('scores.adminEditNote'))}</span>
      ${published ? `<span class="pill-note warn">${esc(t('scores.correctionEditNote'))}</span>` : ''}
    </div>
    <section class="panel flush mb-16">
      <div class="panel-head"><div><h3>${esc(t('scores.savedTitle'))}</h3><p>${esc(t('scores.subtitle'))}</p></div>${pill(`${saved.length}`, '')}</div>
      ${table(
        [t('scores.colEvent'), t('scores.colTeam'), t('scores.colMarks'), t('scores.colVersion'), t('scores.colJudge'), t('scores.colUpdatedBy'), t('scores.colUpdatedAt'), t('common.actions')],
        savedRows,
        emptyBox('clipboard', t('scores.noScores'), t('scores.pendingDesc'))
      )}
    </section>
    <section class="panel flush mb-16">
      <div class="panel-head"><div><h3>${esc(t('scores.pendingTitle'))}</h3><p>${esc(t('scores.pendingSub'))}</p></div>${pill(`${pending.length}`, pending.length ? 'warn' : 'success')}</div>
      ${pending.length
        ? table([t('scores.colEvent'), t('scores.colTeam'), t('common.status'), t('common.details')], pendingRows)
        : emptyBox('checkCircle', t('scores.noPending'), t('scores.pendingDesc'))}
    </section>
    <section class="panel">
      <div class="panel-head"><div><h3>${esc(t('scores.recentHistory'))}</h3><p>${esc(t('scores.historyNote'))}</p></div></div>
      ${historyHtml}
    </section>`;
}

// ---------------------------------------------------------------------------
// Public Leaderboard preview & visibility
// ---------------------------------------------------------------------------
export function leaderboard(store, canManageFlag) {
  const visible = store.settings.leaderboardVisible !== false;
  const canManage = !!canManageFlag;
  const standings = buildLiveStandings({ teams: store.teams, events: store.events, scores: store.scores });
  const events = standings.events;
  const headers = [t('common.rank'), t('common.team'), ...events.map((e) => e.name || ''), t('common.total')];
  const rows = standings.rows.length
    ? standings.rows
        .map((r) => {
          const marksCells = events
            .map((ev) => {
              const m = r.marks[ev.id];
              return `<td>${m === null || m === undefined ? `<span class="muted">${esc(t('pub.pending'))}</span>` : `<strong>${esc(formatMarks(m))}</strong>`}</td>`;
            })
            .join('');
          return `<tr>
            <td><strong>#${esc(String(r.rank))}</strong></td>
            <td>${teamCell({ id: r.teamId, name: r.name, color: r.color })}</td>
            ${marksCells}
            <td><strong>${esc(formatMarks(round2(r.total)))}</strong></td>
          </tr>`;
        })
        .join('')
    : '';
  const toggleBtn = canManage
    ? `<button type="button" class="btn ${visible ? 'btn-ghost' : 'btn-primary'}" data-action="toggle-leaderboard">${icon(visible ? 'eyeOff' : 'eye')} ${esc(visible ? t('lb.toggleHide') : t('lb.toggleVisible'))}</button>`
    : '';
  return `${pageHead(
    t('lb.title'),
    t('lb.subtitle'),
    `<button type="button" class="btn btn-secondary" data-action="copy-public-link">${icon('copy')} ${esc(t('lb.copy'))}</button><a class="btn btn-secondary" href="/live" target="_blank" rel="noopener">${icon('external')} ${esc(t('lb.openPublic'))}</a>`
  )}
    <section class="panel mb-16">
      <div class="panel-head"><div><h3>${esc(t('lb.visibility'))}</h3><p>${esc(t('lb.publicUrlHint'))}</p></div><span class="pill-note ${visible ? 'success' : 'warn'}">${icon(visible ? 'eye' : 'eyeOff')} ${esc(visible ? t('lb.visible') : t('lb.hidden'))}</span></div>
      <div class="row wrap gap-8">
        ${toggleBtn}
        <span class="pill-note"><span class="mono-sm">/live</span></span>
        <span class="pill-note">${esc(t('lb.publicUrl'))}</span>
      </div>
      ${!visible ? `<p class="form-note mt-12">${icon('eyeOff')} ${esc(t('lb.hiddenNote'))}</p>` : ''}
      ${!canManage ? `<p class="form-note mt-12">${esc(t('lb.noPermission'))}</p>` : ''}
    </section>
    <section class="panel flush">
      <div class="panel-head"><div><h3>${esc(t('lb.preview'))}</h3><p>${esc(t('overview.liveBoardNote'))}</p></div><span class="pill-note"><span class="live-dot"></span>${esc(t('status.live'))}</span></div>
      ${rows
        ? table(headers, rows)
        : emptyBox('trophy', t('pub.noTeams'), t('pub.emptyDesc'))}
      <div class="panel-body" style="padding:14px 18px 18px">
        <p class="form-note">${esc(t('scores.zerosNote'))} ${esc(t('overview.liveBoardNote'))}</p>
      </div>
    </section>`;
}

// ---------------------------------------------------------------------------
// Final Results (readiness, release / re-release, lock, versions)
// ---------------------------------------------------------------------------
export function finalResults(store, canManageFlag) {
  const canManage = !!canManageFlag;
  const fr = store.finalResults;
  const published = !!(fr && fr.published === true);
  const locked = !!(fr && fr.locked === true);
  const needsRepublish = !!(fr && fr.needsRepublish === true);
  const readiness = assessReadiness(store.teams, store.events, store.scores);
  const activeEvents = store.events.filter((e) => e.active !== false);
  const progress = eventProgress(store.teams, activeEvents, store.scores);
  let completedCount = 0;
  for (const p of progress.values()) if (p.completed) completedCount += 1;
  const totalEvents = activeEvents.length;
  const pct = totalEvents > 0 ? Math.round((completedCount / totalEvents) * 100) : 0;
  const canRelease = canManage && readiness.complete && !locked && (!published || needsRepublish);
  const nextVersion = published ? (fr.version || 1) + 1 : 1;

  const readinessRows = activeEvents.length
    ? activeEvents
        .map((ev) => {
          const p = progress.get(ev.id) || { scored: 0, total: store.teams.length, completed: false };
          const missingJudge = !ev.judgeId;
          const ok = !missingJudge && p.completed;
          const state = missingJudge
            ? t('fr.judgeUnassigned')
            : p.completed
              ? t('common.completed')
              : t('fr.progressLabel', { scored: p.scored, total: p.total });
          return `<div class="readiness-item ${ok ? 'ok' : 'bad'}">
            <span class="ri-name">${icon(ok ? 'checkCircle' : 'alert')}${esc(ev.name)}</span>
            <span class="ri-state">${esc(state)}</span>
          </div>`;
        })
        .join('')
    : `<p class="muted small">${esc(t('overview.noEventsYet'))}</p>`;

  const gateNotes = [];
  if (!canManage) gateNotes.push(t('fr.releasePermissionNote'));
  if (locked) gateNotes.push(t('fr.releaseBlockedLocked'));
  if (!readiness.hasTeams || !readiness.hasEvents) gateNotes.push(t('fr.noTeamsEvents'));
  if (readiness.unassignedEvents > 0) gateNotes.push(t('fr.releaseBlockedUnassigned'));
  if (readiness.pendingEvents > 0) gateNotes.push(`${t('fr.releaseBlockedIncomplete')} ${t('fr.gateBlocked')}`);
  if (published && !needsRepublish && !locked) gateNotes.push(t('fr.currentPublished'));

  const releaseBtn = canManage
    ? `<button type="button" class="btn btn-primary" data-action="release-results"${canRelease ? '' : ' disabled'}>${icon('medal')} ${esc(published ? t('fr.reRelease') : t('fr.release'))}</button>`
    : '';
  const lockBtn = published && canManage
    ? locked
      ? `<button type="button" class="btn btn-secondary" data-action="toggle-lock">${icon('unlock')} ${esc(t('fr.unlockDo'))}</button>`
      : `<button type="button" class="btn btn-secondary" data-action="toggle-lock"${needsRepublish ? ' disabled' : ''} title="${esc(needsRepublish ? t('fr.lockDisabledPending') : '')}">${icon('lock')} ${esc(t('fr.lockDo'))}</button>`
    : '';
  const ceremonyLink = published
    ? `<a class="btn btn-secondary" href="/ceremony" target="_blank" rel="noopener">${icon('sparkles')} ${esc(t('fr.openCeremony'))}</a>`
    : '';
  const exportBtns = published
    ? `<button type="button" class="btn btn-ghost" data-action="export-pdf">${icon('file')} ${esc(t('fr.exportPdf'))}</button><button type="button" class="btn btn-ghost" data-action="export-excel">${icon('sheet')} ${esc(t('fr.exportExcel'))}</button>`
    : '';

  // Current publication details.
  let currentHtml;
  if (published) {
    const snap = fr.snapshot || {};
    const rows = Array.isArray(snap.teams) ? snap.teams : [];
    const sorted = [...rows].sort((a, b) => {
      if (a.rank === null || a.rank === undefined) return 1;
      if (b.rank === null || b.rank === undefined) return -1;
      return a.rank - b.rank || String(a.name || '').localeCompare(String(b.name || ''), 'en', { sensitivity: 'base' });
    });
    const standingsHtml = sorted.length
      ? sorted
          .map((r) => {
            const rank = r.rank === null || r.rank === undefined ? null : r.rank;
            const rankCls = rank === 1 ? 'gold' : rank === 2 ? 'silver' : rank === 3 ? 'bronze' : 'plain';
            return `<div class="standings-row ${rankCls}">
              <span class="rank-pill ${rankCls}">${rank === null ? '—' : `#${esc(String(rank))}`}</span>
              <div><div class="sr-name">${esc(r.name || '—')}</div><div class="sr-sub">${r.marks ? `${Object.keys(r.marks).length} ${t('common.events').toLowerCase()}` : ''}</div></div>
              <span class="sr-total">${esc(formatMarks(r.total || 0))}</span>
            </div>`;
          })
          .join('')
      : `<p class="muted small">${esc(t('overview.noEventsYet'))}</p>`;
    currentHtml = `<div class="kv-list mb-12">
        <div class="kv"><span class="k">${esc(t('fr.version', { v: fr.version || 1 }))}</span><span class="v">${esc(t('fr.releasedBy'))}: ${esc(fr.releasedByName || '—')}${fr.releasedById ? ` (${esc(fr.releasedById)})` : ''}</span></div>
        <div class="kv"><span class="k">${esc(t('fr.releasedAt'))}</span><span class="v">${esc(formatDateTime(fr.releasedAt))}</span></div>
        <div class="kv"><span class="k">${esc(t('common.status'))}</span><span class="v">${locked ? pill(t('fr.locked'), 'warn') : pill(t('fr.unlocked'), 'success')}</span></div>
        <div class="kv"><span class="k">${esc(t('fr.correctionsPending'))}</span><span class="v">${needsRepublish ? `${pill(t('fr.pendingCorrectionsBadge'), 'warn')} <span class="small muted">${esc(t('fr.correctionsCount', { count: fr.correctionsSinceRelease || 0 }))}</span>` : esc(t('common.na'))}</span></div>
      </div>
      ${needsRepublish ? `<p class="form-note mb-12">${icon('alert')} ${esc(t('fr.correctionsHint', { v: fr.version || 1 }))}</p>` : ''}
      <h3 class="section-title">${esc(t('fr.standings'))}</h3>
      ${standingsHtml}`;
  } else {
    currentHtml = emptyBox('medal', t('fr.noReleaseYet'), t('fr.noReleaseDesc'));
  }

  const versions = Array.isArray(store.versions) ? [...store.versions].sort((a, b) => (b.version || 0) - (a.version || 0)) : [];
  const versionItems = versions.length
    ? `<div class="history-list">${versions
        .map((v) => {
          const active = !!(fr && fr.published && (v.version || 0) === (fr.version || 0));
          return `<div class="version-item ${active ? 'active' : ''}">
            <div class="v-main">
              <div class="v-title">${esc(t('fr.version', { v: v.version || 1 }))} ${active ? pill(t('fr.active'), 'success') : pill(t('fr.superseded'), '')}${v.locked ? ` ${pill(t('fr.locked'), 'warn')}` : ''}</div>
              <div class="v-meta">${esc(t('fr.releasedBy'))}: ${esc(v.releasedByName || '—')} · ${esc(formatDateTime(v.releasedAt))}</div>
              <div class="v-meta">${esc(t('fr.releasedAt'))}: ${esc(v.releaseDate || '')} ${esc(v.releaseTime || '')}</div>
            </div>
            <div class="row gap-8">
              <button type="button" class="btn btn-secondary btn-sm" data-action="view-version" data-id="${esc(String(v.version || 1))}">${icon('eye')} ${esc(t('fr.viewVersion'))}</button>
            </div>
          </div>`;
        })
        .join('')}</div>`
    : emptyBox('history', t('fr.versionHistoryEmpty'), '');

  return `${pageHead(t('fr.title'), t('fr.subtitle'))}
    <div class="fr-layout mb-16">
      <section class="panel">
        <div class="panel-head"><div><h3>${esc(t('fr.readiness'))}</h3><p>${esc(t('fr.readinessSub'))}</p></div><span class="pill-note ${readiness.complete ? 'success' : 'warn'}">${icon(readiness.complete ? 'checkCircle' : 'alert')} ${esc(readiness.complete ? t('fr.allComplete') : t('fr.gateBlocked'))}</span></div>
        <div class="row between gap-8 mb-8"><span class="small muted">${esc(t('fr.eventsComplete'))}</span><strong>${completedCount} / ${totalEvents}</strong></div>
        ${progressBar(pct, readiness.complete)}
        <div class="badge-row mt-12">
          ${readiness.unassignedEvents > 0 ? pill(t('fr.judgeUnassigned'), 'warn') : pill(t('events.assignedStatus'), 'success')}
          ${readiness.pendingEvents > 0 ? pill(t('fr.eventPending', { pending: readiness.pendingEvents }), 'warn') : pill(t('overview.allEventsComplete'), 'success')}
        </div>
        <div class="readiness-list">${readinessRows}</div>
        <div class="release-actions">${releaseBtn}${lockBtn}${ceremonyLink}${exportBtns}</div>
        ${gateNotes.length ? `<div class="form-note mt-12">${gateNotes.map((n) => `<div>${esc(n)}</div>`).join('')}</div>` : ''}
        ${!canManage ? `<p class="form-note mt-8">${esc(t('fr.lockNeedsPermission'))}</p>` : ''}
      </section>
      <section class="panel">
        <div class="panel-head"><div><h3>${esc(t('fr.currentPublished'))}</h3></div>${published ? pill(locked ? t('fr.locked') : t('fr.unlocked'), locked ? 'warn' : 'success') : pill(t('fr.notPublished'), 'warn')}</div>
        ${currentHtml}
      </section>
    </div>
    <section class="panel">
      <div class="panel-head"><div><h3>${esc(t('fr.versions'))}</h3><p>${esc(t('fr.exportNote'))}</p></div></div>
      ${versionItems}
    </section>`;
}

// ---------------------------------------------------------------------------
// Reports
// ---------------------------------------------------------------------------
function reportBase(store) {
  return {
    teams: store.teams,
    events: store.events,
    scores: store.scores,
    finalResults: store.finalResults,
    competitionName: (store.settings && store.settings.competitionName) || 'LUMINA 2K26',
    generatedAt: new Date(),
  };
}

function safeReport(model) {
  try {
    return model ? renderReportHtml(model, t) : '';
  } catch (err) {
    console.error('[reports] preview failed', err);
    return '';
  }
}

export function reports(store, canExportFlag, uiState = {}) {
  const canExport = !!canExportFlag;
  const base = reportBase(store);
  const completeModel = safeReport(buildCompleteReport(base));
  const selectedTeam = (uiState && uiState.reportTeam) || '';
  const selectedEvent = (uiState && uiState.reportEvent) || '';
  let teamModel = null;
  if (selectedTeam) {
    try {
      teamModel = buildTeamReport({ ...base, teamId: selectedTeam });
    } catch (_) {
      teamModel = null;
    }
  }
  let eventModel = null;
  if (selectedEvent) {
    try {
      const ev = store.events.find((item) => item.id === selectedEvent) || null;
      const evJudge = ev && ev.judgeId ? judgeLookup(store)(ev.judgeId) : null;
      eventModel = buildEventReport({
        ...base,
        eventId: selectedEvent,
        eventMeta: { judgeName: evJudge ? judgeOptionLabel(evJudge) : '' },
      });
    } catch (_) {
      eventModel = null;
    }
  }
  const teamPreview = teamModel ? safeReport(teamModel) : '';
  const eventPreview = eventModel ? safeReport(eventModel) : '';
  const noData = !store.teams.length || !store.events.length;

  const completePanel = `<section class="panel mb-16">
    <div class="panel-head">
      <div><h3>${esc(t('rep.complete'))}</h3><p>${esc(t('rep.completeDesc'))}</p></div>
      ${canExport ? `<div class="page-actions"><button type="button" class="btn btn-secondary btn-sm" data-action="export-excel">${icon('sheet')} ${esc(t('rep.exportExcel'))}</button><button type="button" class="btn btn-primary btn-sm" data-action="export-pdf">${icon('file')} ${esc(t('rep.exportPdf'))}</button></div>` : ''}
    </div>
    ${noData ? emptyBox('chart', t('rep.noData'), '') : `<div class="report-preview">${completeModel}</div>`}
    <p class="form-note mt-12">${esc(t('rep.includePending'))} ${esc(t('rep.completeSheets'))}</p>
  </section>`;

  const selectorPanel = `<div class="report-layout mb-16">
    <section class="panel">
      <div class="panel-head"><div><h3>${esc(t('rep.teamWise'))}</h3><p>${esc(t('rep.teamDesc'))}</p></div></div>
      <div class="col gap-12">
        <label class="field"><span class="field-label">${esc(t('rep.selectTeam'))}</span>
          <select class="select" data-report-team>
            <option value="">${esc(t('rep.selectTeam'))}…</option>
            ${store.teams.map((tm) => `<option value="${esc(tm.id)}"${tm.id === selectedTeam ? ' selected' : ''}>${esc(tm.name)}</option>`).join('')}
          </select>
        </label>
        <div class="row wrap gap-8">
          <button type="button" class="btn btn-secondary btn-sm" data-action="export-team-excel"${canExport && selectedTeam ? '' : ' disabled'}>${icon('sheet')} ${esc(t('rep.exportExcel'))}</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="export-team-pdf"${canExport && selectedTeam ? '' : ' disabled'}>${icon('file')} ${esc(t('rep.exportPdf'))}</button>
        </div>
        ${selectedTeam ? (teamPreview ? `<div class="report-preview">${teamPreview}</div>` : `<p class="form-note">${esc(t('rep.emptySelection'))}</p>`) : `<p class="form-note">${esc(t('rep.emptySelection'))}</p>`}
      </div>
    </section>
    <section class="panel">
      <div class="panel-head"><div><h3>${esc(t('rep.eventWise'))}</h3><p>${esc(t('rep.eventDesc'))}</p></div></div>
      <div class="col gap-12">
        <label class="field"><span class="field-label">${esc(t('rep.selectEvent'))}</span>
          <select class="select" data-report-event>
            <option value="">${esc(t('rep.selectEvent'))}…</option>
            ${store.events.map((ev) => `<option value="${esc(ev.id)}"${ev.id === selectedEvent ? ' selected' : ''}>${esc(ev.name)}</option>`).join('')}
          </select>
        </label>
        <div class="row wrap gap-8">
          <button type="button" class="btn btn-secondary btn-sm" data-action="export-event-excel"${canExport && selectedEvent ? '' : ' disabled'}>${icon('sheet')} ${esc(t('rep.exportExcel'))}</button>
          <button type="button" class="btn btn-primary btn-sm" data-action="export-event-pdf"${canExport && selectedEvent ? '' : ' disabled'}>${icon('file')} ${esc(t('rep.exportPdf'))}</button>
        </div>
        ${selectedEvent ? (eventPreview ? `<div class="report-preview">${eventPreview}</div>` : `<p class="form-note">${esc(t('rep.emptySelection'))}</p>`) : `<p class="form-note">${esc(t('rep.emptySelection'))}</p>`}
      </div>
    </section>
  </div>`;

  return `${pageHead(
    t('rep.title'),
    t('rep.subtitle'),
    canExport ? `<button type="button" class="btn btn-ghost" data-action="export-excel">${icon('sheet')} ${esc(t('rep.exportExcel'))}</button><button type="button" class="btn btn-ghost" data-action="export-pdf">${icon('file')} ${esc(t('rep.exportPdf'))}</button>` : ''
  )}
    ${completePanel}
    ${selectorPanel}
    <p class="form-note">${esc(t('rep.liveNote'))} ${esc(t('rep.exportHint'))} ${esc(t('rep.includePending'))}</p>`;
}

// ---------------------------------------------------------------------------
// Operations: Recycle Bin, Activity Logs, Backups
// ---------------------------------------------------------------------------
export function operations(store, isSuperFlag, canBackupsFlag) {
  const isSuperRole = !!isSuperFlag;
  const canBackups = !!canBackupsFlag || isSuperRole;
  const parts = [];

  parts.push(pageHead(t('ops.title'), t('ops.subtitle')));

  if (isSuperRole) {
    const recycle = store.recycle || [];
    const recycleHtml = recycle.length
      ? `<div class="cards-grid">${recycle
          .map((x) => {
            const expired = x.expired === true || (x.expiresAt && millis(x.expiresAt) > 0 && millis(x.expiresAt) < Date.now());
            const typeKey = `rec.${x.type}`;
            const typeLabel = hasKey(typeKey) ? t(typeKey) : String(x.type || '');
            const expiry = x.expiresAt ? formatDateTime(x.expiresAt) : t('rec.noExpiry');
            const cascadeScores = x.cascade && Array.isArray(x.cascade.scores) ? x.cascade.scores.length : (x.cascade && x.cascade.scoresCount) || 0;
            const cascadeEvents = x.cascade && Array.isArray(x.cascade.eventIds) ? x.cascade.eventIds.length : 0;
            return `<article class="recycle-card ${expired ? 'expired' : ''}">
              <div class="item-head"><div class="ih-main"><span class="ih-ico">${icon(x.type === 'judge' ? 'gavel' : x.type === 'admin' ? 'shield' : x.type === 'event' ? 'flag' : 'users')}</span><div><div class="ih-name">${esc(x.name || '—')}</div><div class="ih-sub">${esc(typeLabel)} · ${esc(x.id || '')}</div></div></div>${expired ? pill(t('rec.expired'), 'warn') : pill(t('rec.daysLeft', { days: Math.max(0, Math.ceil((millis(x.expiresAt) - Date.now()) / 86400000)) }), '')}</div>
              <div class="item-meta">
                <div class="im-row"><span>${esc(t('rec.deletedBy'))}</span><span>${esc(x.deletedByName || x.deletedBy || '—')}</span></div>
                <div class="im-row"><span>${esc(t('rec.deletedAt'))}</span><span>${esc(formatDateTime(x.deletedAt))}</span></div>
                <div class="im-row"><span>${esc(t('rec.expiresAt'))}</span><span>${esc(expiry)}</span></div>
                ${cascadeScores ? `<div class="im-row"><span>${esc(t('rec.scoresRestored'))}</span><span>${esc(t('rec.cascadeScores', { count: cascadeScores }))}</span></div>` : ''}
                ${cascadeEvents ? `<div class="im-row"><span>${esc(t('rec.cascadeEvents', { count: cascadeEvents }))}</span><span></span></div>` : ''}
              </div>
              <div class="item-actions row wrap gap-8">
                <button type="button" class="btn btn-secondary btn-sm" data-action="restore-recycle" data-id="${esc(x.id)}">${icon('refresh')} ${esc(t('rec.restore'))}</button>
                <button type="button" class="btn btn-danger btn-sm" data-action="purge-recycle" data-id="${esc(x.id)}">${icon('trash')} ${esc(t('rec.permanent'))}</button>
              </div>
            </article>`;
          })
          .join('')}</div>`
      : emptyBox('trash', t('rec.empty'), t('rec.emptyDesc'));
    parts.push(`<section class="panel mb-16">
      <div class="panel-head"><div><h3>${esc(t('rec.title'))}</h3><p>${esc(t('rec.subtitle'))}</p></div>${pill(t('rec.onlySuper'), '')}</div>
      ${recycleHtml}
      <p class="form-note mt-12">${esc(t('rec.retentionNote'))}</p>
    </section>`);

    const logs = store.logs || [];
    const logRows = logs
      .slice(0, 150)
      .map((x) => {
        const typeKey = `act.${x.type}`;
        const typeLabel = hasKey(typeKey) ? t(typeKey) : String(x.type || '');
        return `<tr>
          <td class="nowrap">${esc(formatDateTime(x.createdAt))}</td>
          <td>${esc(x.actorName || x.actorId || t('role.system'))}${x.actorId ? `<div class="cell-sub mono-sm">${esc(x.actorId)}</div>` : ''}</td>
          <td>${pill(typeLabel)}</td>
          <td>${esc(x.description || '')}${x.recordId ? `<div class="cell-sub mono-sm">${esc(x.recordId)}</div>` : ''}</td>
        </tr>`;
      })
      .join('');
    parts.push(`<section class="panel flush mb-16">
      <div class="panel-head"><div><h3>${esc(t('logs.title'))}</h3><p>${esc(t('logs.subtitle'))}</p></div>${pill(t('logs.resultsCount', { count: logs.length }), '')}</div>
      ${logs.length
        ? table([t('logs.when'), t('logs.actor'), t('logs.action'), t('logs.details')], logRows)
        : emptyBox('history', t('logs.empty'), t('logs.emptyDesc'))}
      <p class="form-note" style="padding:12px 18px 16px">${icon('lock')} ${esc(t('logs.immutable'))}</p>
    </section>`);
  }

  if (canBackups) {
    const backups = store.backups || [];
    const latest = backups[0] || null;
    const autoOn = store.settings.backupEnabled !== false;
    const lastAttempt = latest
      ? `${formatDateTime(latest.createdAt)} · ${latest.status === 'success' ? t('bk.success') : t('bk.failed')}`
      : t('bk.never');
    const lastSuccess = backups.find((b) => b.status === 'success');
    const failedNotice = latest && latest.status === 'failed'
      ? `<div class="panel panel-danger mb-16"><div class="row gap-8">${icon('alert')}<strong>${esc(t('bk.failedAlert'))}</strong></div></div>`
      : '';
    const backupCards = backups.length
      ? `<div class="cards-grid">${backups
          .map((b) => {
            const ok = b.status === 'success';
            const counts = b.counts || {};
            const countRows = ok
              ? `<div class="backup-counts">
                  <span class="pill-note">${esc(t('bk.countTeams'))}: ${esc(String(counts.teams ?? 0))}</span>
                  <span class="pill-note">${esc(t('bk.countEvents'))}: ${esc(String(counts.events ?? 0))}</span>
                  <span class="pill-note">${esc(t('bk.countJudges'))}: ${esc(String(counts.judges ?? 0))}</span>
                  <span class="pill-note">${esc(t('bk.countAdmins'))}: ${esc(String(counts.admins ?? 0))}</span>
                  <span class="pill-note">${esc(t('bk.countScores'))}: ${esc(String(counts.scores ?? 0))}</span>
                  <span class="pill-note">${esc(t('bk.countHistory'))}: ${esc(String(counts.scoreHistory ?? 0))}</span>
                </div>`
              : b.error
                ? `<p class="form-note">${esc(t('bk.error'))}: ${esc(b.error)}</p>`
                : '';
            return `<article class="backup-card ${ok ? '' : 'failed'}">
              <div class="item-head"><div class="ih-main"><span class="ih-ico">${icon(ok ? 'archive' : 'alert')}</span><div><div class="ih-name">${esc(b.type === 'scheduled' ? t('bk.scheduled') : t('bk.manual'))} · ${esc(formatDateTime(b.createdAt))}</div><div class="ih-sub">${esc(b.fileName || b.id || '')} · ${esc(formatBytes(b.sizeBytes))}</div></div></div>${pill(ok ? t('bk.success') : t('bk.failed'), ok ? 'success' : 'warn')}</div>
              ${countRows}
              <div class="item-meta">
                <div class="im-row"><span>${esc(t('bk.createdBy'))}</span><span>${esc(b.createdByName || b.createdBy || t('role.system'))}</span></div>
                <div class="im-row"><span>${esc(t('bk.size'))}</span><span>${esc(formatBytes(b.sizeBytes))}</span></div>
              </div>
              <div class="item-actions">${ok ? `<button type="button" class="btn btn-secondary btn-sm" data-action="download-backup" data-id="${esc(b.id)}">${icon('download')} ${esc(t('bk.download'))}</button>` : ''}</div>
            </article>`;
          })
          .join('')}</div>`
      : emptyBox('archive', t('bk.empty'), t('bk.emptyDesc'));
    parts.push(`${failedNotice}
      <section class="panel mb-16">
        <div class="panel-head"><div><h3>${esc(t('bk.statusTitle'))}</h3><p>${esc(t('bk.subtitle'))}</p></div>
          ${canBackups ? `<button type="button" class="btn btn-primary" data-action="backup-now">${icon('archive')} ${esc(t('bk.runNow'))}</button>` : ''}
        </div>
        <div class="kv-list">
          <div class="kv"><span class="k">${esc(t('bk.auto'))}</span><span class="v">${pill(autoOn ? t('bk.autoOn') : t('bk.autoOff'), autoOn ? 'success' : 'warn')}</span></div>
          <div class="kv"><span class="k">${esc(t('bk.schedule'))}</span><span class="v">${esc(t('bk.scheduleValue'))}</span></div>
          <div class="kv"><span class="k">${esc(t('bk.lastBackup'))}</span><span class="v">${esc(lastAttempt)}</span></div>
          <div class="kv"><span class="k">${esc(t('bk.lastSuccess'))}</span><span class="v">${lastSuccess ? esc(formatDateTime(lastSuccess.createdAt)) : esc(t('bk.never'))}</span></div>
        </div>
        ${!autoOn ? `<p class="form-note mt-12">${esc(t('bk.autoDisabledNote'))}</p>` : ''}
        <p class="form-note mt-8">${esc(t('bk.autoScheduleHint'))}</p>
      </section>
      <section class="panel mb-16">
        <div class="panel-head"><div><h3>${esc(t('bk.historyTitle'))}</h3><p>${esc(t('bk.contents'))}</p></div>${pill(`${backups.length}`, '')}</div>
        ${backupCards}
      </section>
      <p class="form-note">${esc(t('bk.secureNote'))}</p>`);
  } else if (!isSuperRole) {
    parts.push(`<section class="panel">${emptyBox('lock', t('bk.noPermission'), '')}</section>`);
  }

  return parts.join('');
}

// ---------------------------------------------------------------------------
// Settings (Super Admin only can change)
// ---------------------------------------------------------------------------
export function settings(store, isSuperFlag) {
  const editable = !!isSuperFlag;
  const s = store.settings || {};
  const doc = store.settingsDoc || {};
  const disabled = editable ? '' : ' disabled';
  return `${pageHead(t('set.title'), t('set.subtitle'))}
    <div class="grid grid-2">
      <section class="panel">
        <div class="panel-head"><div><h3>${esc(t('set.title'))}</h3><p>${esc(t('set.subtitle'))}</p></div>${editable ? pill(t('role.super'), 'success') : pill(t('common.readOnly'), 'warn')}</div>
        <form id="settingsForm" class="form-grid" novalidate>
          <label class="field span-2">
            <span class="field-label">${esc(t('set.competitionName'))}</span>
            <input class="input" name="competitionName" type="text" maxlength="60" value="${esc(s.competitionName || '')}"${disabled}>
            <span class="hint">${esc(t('set.competitionNameHint'))}</span>
          </label>
          <label class="checkbox-row span-2">
            <input type="checkbox" name="allowDecimals" ${s.allowDecimals ? 'checked' : ''}${disabled}>
            <span><strong>${esc(t('set.allowDecimals'))}</strong><span class="hint"> ${esc(t('set.allowDecimalsHint'))}</span></span>
          </label>
          <label class="checkbox-row span-2">
            <input type="checkbox" name="judgingOpen" ${s.judgingOpen === true ? 'checked' : ''}${disabled}>
            <span><strong>${esc(t('set.judgingOpen'))}</strong><span class="hint"> ${esc(t('set.judgingOpenHint'))}</span></span>
          </label>
          <label class="checkbox-row span-2">
            <input type="checkbox" name="leaderboardVisible" ${s.leaderboardVisible !== false ? 'checked' : ''}${disabled}>
            <span><strong>${esc(t('set.leaderboardVisible'))}</strong><span class="hint"> ${esc(t('set.leaderboardVisibleHint'))}</span></span>
          </label>
          <label class="checkbox-row span-2">
            <input type="checkbox" name="backupEnabled" ${s.backupEnabled !== false ? 'checked' : ''}${disabled}>
            <span><strong>${esc(t('set.backupEnabled'))}</strong><span class="hint"> ${esc(t('set.backupEnabledHint'))}</span></span>
          </label>
          <div class="span-2 row wrap gap-8">
            ${editable ? `<button type="submit" class="btn btn-primary">${icon('check')} ${esc(t('set.save'))}</button>` : `<p class="form-note">${esc(t('set.superOnly'))}</p>`}
          </div>
        </form>
        <p class="form-note mt-12">${esc(t('set.decimalsWarn'))} ${esc(t('set.visibilityAlso'))}</p>
      </section>
      <div class="col gap-16">
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('set.fixedTitle'))}</h3></div>${pill(t('common.readOnly'), '')}</div>
          <div class="kv-list">
            <div class="kv"><span class="k">${esc(t('set.fixedMax'))}</span><span class="v">50</span></div>
            <div class="kv"><span class="k">${esc(t('set.fixedMin'))}</span><span class="v">0</span></div>
            <div class="kv"><span class="k">${esc(t('set.fixedRetention'))}</span><span class="v">${esc(t('set.retentionValue'))}</span></div>
            <div class="kv"><span class="k">${esc(t('set.backupSchedule'))}</span><span class="v">${esc(t('set.backupScheduleValue'))}</span></div>
          </div>
          <p class="form-note mt-12">${esc(t('set.recycleAlso'))}</p>
        </section>
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('common.details'))}</h3></div></div>
          <div class="kv-list">
            <div class="kv"><span class="k">${esc(t('set.updatedAt'))}</span><span class="v">${esc(formatDateTime(doc.updatedAt))}</span></div>
            <div class="kv"><span class="k">${esc(t('set.updatedBy'))}</span><span class="v">${esc(doc.updatedByName || doc.updatedBy || '—')}</span></div>
            <div class="kv"><span class="k">${esc(t('set.version'))}</span><span class="v">${esc(String(doc.version || 1))}</span></div>
          </div>
        </section>
      </div>
    </div>`;
}

// ---------------------------------------------------------------------------
// Profile & Security
// ---------------------------------------------------------------------------
export function profile(store) {
  const p = store.profile || {};
  const name = p.fullName || p.name || p.loginId || '—';
  const accent = getAccent();
  const langLabel = getLang() === 'en' ? 'தமிழ்' : 'English';
  return `${pageHead(t('pf.title'), t('pf.subtitle'))}
    <div class="profile-grid">
      <div class="col gap-16">
        <section class="panel">
          <div class="profile-head">
            <span class="avatar">${esc(initials(name))}</span>
            <div><h3>${esc(name)}</h3><p class="muted small">${esc(p.loginId || p.adminId || '')}</p></div>
          </div>
          <h3 class="section-title">${esc(t('pf.account'))}</h3>
          <div class="kv-list">
            <div class="kv"><span class="k">${esc(t('pf.name'))}</span><span class="v">${esc(name)}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.loginId'))}</span><span class="v mono-sm">${esc(p.adminId || p.loginId || '—')}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.role'))}</span><span class="v">${esc(roleLabel(store.role))}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.email'))}</span><span class="v mono-sm">${esc(p.email || '—')}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.recoveryEmail'))}</span><span class="v mono-sm">${esc(p.recoveryEmail || t('pf.recoveryNone'))}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.sessionActive'))}</span><span class="v">${pill(t('common.active'), 'success')}</span></div>
          </div>
          <p class="form-note mt-12">${esc(t('pf.loginIdNote'))}</p>
        </section>
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('pf.securityTitle'))}</h3><p>${esc(t('pf.passwordNote'))}</p></div></div>
          <div class="row wrap gap-8">
            <button type="button" class="btn btn-secondary" data-action="change-password">${icon('key')} ${esc(t('pf.changePassword'))}</button>
            <button type="button" class="btn btn-ghost" data-action="logout">${icon('logout')} ${esc(t('pf.signOut'))}</button>
          </div>
          <p class="form-note mt-12">${esc(store.role === 'super' ? t('pf.googleResetHint') : t('pf.normalAdminNote'))}</p>
          <p class="form-note mt-8">${esc(t('pf.sessionNote'))}</p>
        </section>
      </div>
      <div class="col gap-16">
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('pf.appearanceTitle'))}</h3><p>${esc(t('pf.appearance'))}</p></div></div>
          <div class="kv-list mb-12">
            <div class="kv"><span class="k">${esc(t('pf.theme'))}</span><span class="v">${esc(t('common.theme'))}</span></div>
            <div class="kv"><span class="k">${esc(t('pf.language'))}</span><span class="v">${esc(langLabel)}</span></div>
          </div>
          <div class="row wrap gap-8 mb-12">
            <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-theme">${icon('sun')} ${esc(t('common.toggleTheme'))}</button>
            <button type="button" class="btn btn-secondary btn-sm" data-action="toggle-lang">${icon('globe')} ${esc(t('common.switchLanguage'))} · ${esc(langLabel)}</button>
          </div>
          <h3 class="section-title">${esc(t('theme.accent'))}</h3>
          <div class="swatches">
            ${ACCENTS.map(
              (a) => `<button type="button" class="swatch ${a.id === accent ? 'active' : ''}" data-action="set-accent" data-id="${esc(a.id)}" title="${esc(t(a.labelKey))}" aria-label="${esc(t(a.labelKey))}" aria-pressed="${a.id === accent ? 'true' : 'false'}"></button>`
            ).join('')}
          </div>
          <p class="form-note mt-12">${esc(t('pf.appearance'))}</p>
        </section>
        <section class="panel">
          <div class="panel-head"><div><h3>${esc(t('pf.accountTitle'))}</h3></div></div>
          <div class="kv-list">
            <div class="kv"><span class="k">${esc(t('pf.changePhoto'))}</span><span class="v">${esc(initials(name))}</span></div>
            <div class="kv"><span class="k">${esc(t('common.profile'))}</span><span class="v">${esc(roleLabel(store.role))}</span></div>
          </div>
        </section>
      </div>
    </div>`;
}
