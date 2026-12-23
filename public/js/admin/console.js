import { store, initStore, destroyStore, onStore, can, isSuper, getScoreById } from './store.js';
import { firebaseRuntime } from '../firebase.js';
import { callFunction, errorMessage } from '../api.js';
import { t } from '../i18n.js';
import { changeOwnPassword, signOutNow } from '../session.js';
import { esc, icon, initials, openModal, confirmDialog, toast, setBusy, downloadText } from '../ui.js';
import { buildCompleteReport, exportReportExcel, exportReportPdf } from '../reports.js';
import * as overview from './views/overview.js';
import * as teams from './views/teams.js';
import * as events from './views/events.js';
import * as judges from './views/judges.js';
import * as admins from './views/admins.js';
import * as assignments from './views/assignments.js';
import * as scores from './views/scores.js';
import * as leaderboard from './views/leaderboard.js';
import * as finalResults from './views/final-results.js';
import * as reports from './views/reports.js';
import * as operations from './views/operations.js';
import * as settings from './views/settings.js';
import * as profile from './views/profile.js';

const views = { overview, teams, events, judges, admins, assignments, scores, leaderboard, 'final-results': finalResults, reports, operations, settings, profile };
let current = 'overview'; let stop = null; let judgingBusy = false;
const nav = [
  ['overview', 'Overview', 'dashboard', () => true], ['teams', 'Teams', 'users', () => can('teams')], ['events', 'Events', 'flag', () => can('events')],
  ['judges', 'Judges', 'gavel', () => can('judges')], ['admins', 'Normal Admins', 'shield', () => isSuper()], ['assignments', 'Assignments', 'userCheck', () => can('events') || can('judges')],
  ['scores', 'Scores', 'clipboard', () => can('scores')], ['leaderboard', 'Leaderboard', 'trophy', () => can('leaderboard')], ['final-results', 'Final Results', 'medal', () => can('finalResults')],
  ['reports', 'Reports', 'chart', () => can('reports')], ['operations', 'Operations', 'archive', () => isSuper() || can('backups')], ['settings', 'Settings', 'settings', () => isSuper()], ['profile', 'Profile & Security', 'user', () => true],
];

function shell() {
  document.body.className = 'app-body';
  document.body.innerHTML = `<div class="app-shell"><aside class="sidebar" id="adminSidebar"><div class="sidebar-head"><a class="brand" href="/"><span class="brand-logo">${icon('spark')}</span><span class="brand-text"><span class="brand-name">LUMINA 2K26</span><span class="brand-sub">Admin Console</span></span></a><button class="icon-btn sidebar-close" data-action="close-menu">${icon('x')}</button></div><nav class="sidebar-scroll" id="adminNav"></nav><div class="sidebar-foot"><a href="/live">${icon('external')}Public leaderboard</a></div></aside><div class="scrim" id="adminScrim"></div><main class="app-main"><header class="topbar"><button class="icon-btn menu-btn" data-action="open-menu">${icon('menu')}</button><div class="topbar-title"><span class="topbar-eyebrow">${isSuper() ? 'Super Admin' : 'Admin'}</span><h1 id="viewTitle">Overview</h1></div><div class="topbar-actions"><button class="icon-btn" data-action="show-notifications" title="Notifications">${icon('bell')}</button><button class="user-chip" data-action="go-profile"><span class="avatar">${esc(initials(store.profile.fullName || store.profile.name))}</span><span class="user-meta"><span class="user-name">${esc(store.profile.fullName || store.profile.name || store.profile.loginId)}</span><span class="user-role">${esc(store.role)}</span></span></button><button class="icon-btn" data-action="logout" title="Sign out">${icon('logout')}</button></div></header><section class="view" id="adminView" tabindex="-1"></section></main></div>`;
  document.getElementById('adminScrim').onclick = closeMenu;
}
function closeMenu() { document.getElementById('adminSidebar')?.classList.remove('open'); document.getElementById('adminScrim')?.classList.remove('show'); }
function environmentBanner() {
  const isEmu = firebaseRuntime.mode === 'emulator';
  const project = firebaseRuntime.projectId || 'unknown';
  const note = isEmu
    ? 'Local Emulator Suite — data is stored in .emulator-data on this computer, not in production Firebase.'
    : 'Connected to the live Firebase project.';
  return `<div class="panel ${isEmu ? 'panel-warn' : 'panel-success'}" data-testid="firebase-environment" data-environment="${esc(firebaseRuntime.mode)}" data-project="${esc(project)}" style="padding:10px 14px;margin-bottom:14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;font-size:.78rem">
    <span><strong>${isEmu ? 'EMULATOR' : 'PRODUCTION'}</strong> · Project <span class="mono-sm">${esc(project)}</span>${isEmu && firebaseRuntime.emulatorHost ? ` · ${esc(firebaseRuntime.emulatorHost)}` : ''}</span>
    <span class="form-note" style="margin:0">${esc(note)}</span>
  </div>`;
}
function storeErrorText(err) {
  if (!err) return 'Unknown error';
  const code = err.code ? String(err.code) : '';
  const msg = err.message ? String(err.message) : String(err);
  return code && !msg.includes(code) ? `${code}: ${msg}` : msg;
}
function storeStatusBanner() {
  const errors = Object.entries(store.errors || {});
  if (errors.length) {
    return errors
      .map(([name, err]) => `<div class="form-error" role="alert" data-testid="store-error-${esc(name)}" style="margin-bottom:10px">${icon('alert')}<span>Firestore listener failed for <strong>${esc(name)}</strong>: ${esc(storeErrorText(err))}. This list may be incomplete — it is not an empty database.</span></div>`)
      .join('');
  }
  const pending = ['teams', 'events', 'judges', 'admins', 'scores'].filter((name) => !(store.ready && store.ready[name]));
  if (pending.length) {
    return `<p class="form-note" data-testid="store-loading" style="margin-bottom:10px">Loading Firestore data: ${esc(pending.join(', '))}…</p>`;
  }
  return '';
}
function render() {
  if (!views[current] || !nav.find(n => n[0] === current)?.[3]()) current = 'overview';
  const navEl = document.getElementById('adminNav'); if (!navEl) return;
  navEl.innerHTML = nav.filter(([, , , allowed]) => allowed()).map(([id, label, ico]) => `<button class="nav-item ${id === current ? 'active' : ''}" data-nav="${id}">${icon(ico)}<span>${label}</span></button>`).join('');
  const title = nav.find(n => n[0] === current)?.[1] || 'Admin Console';
  document.getElementById('viewTitle').textContent = title;
  const renderer = views[current].render;
  let arg = can;
  if (current === 'admins' || current === 'settings') arg = isSuper();
  if (current === 'assignments') arg = can('events') || can('judges');
  if (current === 'scores') arg = can('scores');
  if (current === 'leaderboard') arg = can('leaderboard');
  if (current === 'final-results') arg = can('finalResults');
  if (current === 'reports') arg = can('reports');
  const body = current === 'operations'
    ? renderer(store, isSuper(), can('backups'))
    : renderer(store, arg);
  const viewEl = document.getElementById('adminView');
  viewEl.innerHTML = `${environmentBanner()}${storeStatusBanner()}${body}`;
  viewEl.focus({ preventScroll: true });
}
function formModal(title, html, submit) {
  const m = openModal({ title, size: 'lg', body: `<form id="consoleForm" class="form-grid">${html}<p class="form-error" hidden></p></form>`, footer: '<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>Save</button>' });
  m.foot.querySelector('[data-close]').onclick = () => m.close();
  m.foot.querySelector('[data-save]').onclick = async () => { const f = m.body.querySelector('form'); const err = f.querySelector('.form-error'); err.hidden = true; const b = m.foot.querySelector('[data-save]'); setBusy(b, true); try { await submit(new FormData(f)); m.close(); toast('Saved successfully.', 'success'); } catch (e) { err.textContent = errorMessage(e); err.hidden = false; } finally { setBusy(b, false); } };
}
const input = (name, label, value = '', type = 'text', extra = '') => `<label>${esc(label)}<input class="input" name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
function judgeDeptLabel(judge) { return (judge && (judge.departmentId || judge.judgeId)) || ''; }
async function copyText(value) {
  try {
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      await navigator.clipboard.writeText(String(value));
      return true;
    }
  } catch (_) {}
  try {
    const ta = document.createElement('textarea');
    ta.value = String(value);
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) { return false; }
}
function showJudgeAccessModal({ uid, name, departmentId, judgeId, accessCode }) {
  const dept = departmentId || judgeId || '';
  const link = `${window.location.origin}/judge?judge=${encodeURIComponent(uid)}&code=${encodeURIComponent(accessCode)}`;
  const m = openModal({
    title: t('judges.accessLinkTitle'),
    subtitle: t('judges.accessLinkSub', { name: name || '', id: dept }),
    size: 'lg',
    body: `<div class="stack-16" data-testid="judge-access-modal">
      <div class="panel panel-info"><div class="kv-list">
        <div class="kv"><span class="k">${esc(t('judges.name'))}</span><span class="v">${esc(name || '')}</span></div>
        <div class="kv"><span class="k">${esc(t('judges.departmentId'))}</span><span class="v mono-sm">${esc(dept || '—')}</span></div>
      </div></div>
      <div>
        <div class="field-label">${esc(t('judges.accessCodeLabel'))}</div>
        <div class="row wrap gap-8" style="margin-top:6px">
          <code class="mono-sm" data-testid="one-time-access-code" style="font-size:1.5rem;letter-spacing:.12em;padding:8px 12px">${esc(accessCode || '')}</code>
          <button type="button" class="btn btn-secondary btn-sm" data-copy-code>${icon('copy')} ${esc(t('judges.copyCode'))}</button>
        </div>
      </div>
      <div>
        <label class="field-label" for="judgeAccessLink">${esc(t('judges.accessLinkLabel'))}</label>
        <div class="row wrap gap-8" style="margin-top:6px">
          <input id="judgeAccessLink" class="input mono-sm grow" data-testid="one-time-access-link" readonly value="${esc(link)}">
          <button type="button" class="btn btn-secondary btn-sm" data-copy-link>${icon('copy')} ${esc(t('judges.copyLink'))}</button>
        </div>
      </div>
      <p class="form-note">${esc(t('judges.accessLinkNote'))}</p>
    </div>`,
    footer: `<button type="button" class="btn btn-primary" data-close>${esc(t('common.close'))}</button>`,
  });
  m.foot.querySelector('[data-close]').onclick = () => m.close();
  m.body.querySelector('[data-copy-code]').onclick = async () => {
    await copyText(accessCode);
    toast(t('judges.codeCopied'), 'success');
  };
  m.body.querySelector('[data-copy-link]').onclick = async () => {
    await copyText(link);
    toast(t('judges.linkCopied'), 'success');
  };
  return m;
}
const JUDGE_DEPARTMENT_CODES = ['CS', 'MATHS', 'BCOM', 'TAMIL'];
function clientCompetitionYearToken(now = new Date()) {
  let year;
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Kolkata', year: 'numeric' }).formatToParts(now);
    const yearPart = parts.find((part) => part.type === 'year');
    year = Number(yearPart && yearPart.value);
  } catch (_) {
    year = NaN;
  }
  if (!Number.isInteger(year)) {
    year = new Date(now.getTime() + 330 * 60 * 1000).getUTCFullYear();
  }
  return `2K${String((year + 1) % 100).padStart(2, '0')}`;
}
function judgeFormModal(judge = {}) {
  const editing = !!judge.uid;
  const editDept = judge.departmentId || judge.judgeId || '';
  const html = editing
    ? `${input('name', t('judges.name'), judge.name || '', 'text', 'required autocomplete="off"')}
       <label>${esc(t('judges.departmentId'))}<input class="input mono-sm" value="${esc(editDept)}" readonly></label>
       <p class="form-note span-2">${esc(t('judges.idEditHint'))}</p>`
    : `${input('name', t('judges.name'), judge.name || '', 'text', 'required autocomplete="off"')}
       ${input('departmentCode', t('judges.departmentCode'), '', 'text', `required autocomplete="off" autocapitalize="characters" placeholder="${esc(t('judges.departmentCodePlaceholder'))}"`)}
       <p class="form-note span-2" data-judge-id-preview hidden></p>
       <p class="form-note span-2">${esc(t('judges.createAccessNote'))}</p>`;
  const m = openModal({
    title: t(editing ? 'judges.editTitle' : 'judges.addTitle'),
    size: 'lg',
    body: `<form id="consoleForm" class="form-grid">${html}<p class="form-error" hidden></p></form>`,
    footer: `<button class="btn btn-ghost" data-close>${esc(t('common.cancel'))}</button><button class="btn btn-primary" data-save>${esc(t('common.save'))}</button>`,
  });
  if (!editing) {
    const codeInput = m.body.querySelector('[name="departmentCode"]');
    const preview = m.body.querySelector('[data-judge-id-preview]');
    const updatePreview = () => {
      const code = String(codeInput.value || '').trim().toUpperCase();
      if (!code) {
        preview.hidden = true;
        preview.textContent = '';
        return;
      }
      preview.textContent = JUDGE_DEPARTMENT_CODES.includes(code)
        ? t('judges.idPreview', { id: `${code}-${clientCompetitionYearToken()}-XX` })
        : t('judges.idPreviewInvalid');
      preview.hidden = false;
    };
    codeInput.addEventListener('input', updatePreview);
    updatePreview();
  }
  m.foot.querySelector('[data-close]').onclick = () => m.close();
  m.foot.querySelector('[data-save]').onclick = async () => {
    const f = m.body.querySelector('form');
    const err = f.querySelector('.form-error');
    err.hidden = true;
    const b = m.foot.querySelector('[data-save]');
    setBusy(b, true);
    try {
      const data = new FormData(f);
      const name = String(data.get('name') || '');
      const payload = editing
        ? { uid: judge.uid, name }
        : { name, departmentCode: String(data.get('departmentCode') || '') };
      const result = await callFunction(editing ? 'updateJudge' : 'createJudge', payload);
      m.close();
      if (!editing) {
        toast(t('judges.created'), 'success');
        if (result && result.accessCode) showJudgeAccessModal(result);
      } else {
        toast(t('judges.updated'), 'success');
      }
    } catch (e) {
      err.textContent = errorMessage(e);
      err.hidden = false;
      b.disabled = false;
      setBusy(b, false);
    } finally {
      if (document.body.contains(b)) setBusy(b, false);
    }
  };
  return m;
}
const FALLBACK_EVENT_CATEGORIES = ['Cultural', 'Technical', 'Creative', 'Literary'];
function eventCategories() {
  const fromSession = store.session && store.session.eventCategories;
  return Array.isArray(fromSession) && fromSession.length ? fromSession : FALLBACK_EVENT_CATEGORIES;
}
function eventTemplates() {
  const fromSession = store.session && store.session.eventTemplates;
  if (Array.isArray(fromSession) && fromSession.length >= 28) return fromSession;
  return [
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
}
function eventCategorySelect(selected) {
  return `<label>Category<select class="select" name="category">${eventCategories().map((c) => `<option value="${esc(c)}"${c === selected ? ' selected' : ''}>${esc(c)}</option>`).join('')}</select></label>`;
}
function eventTemplateSelect() {
  const templates = eventTemplates();
  if (!templates.length) return '';
  const groups = eventCategories()
    .map((category) => {
      const items = templates.filter((tpl) => tpl.category === category);
      if (!items.length) return '';
      return `<optgroup label="${esc(category)}">${items.map((tpl) => `<option value="${esc(tpl.name)}::${esc(tpl.category)}">${esc(tpl.name)}</option>`).join('')}</optgroup>`;
    })
    .join('');
  if (!groups) return '';
  return `<label class="span-2">Suggested template<select class="select" name="template"><option value="">Choose a template (optional)</option>${groups}</select></label>`;
}
function permissions(existing = {}) { return ['teams','events','judges','scores','reports','leaderboard','finalResults','backups'].map(k => `<label class="checkbox-row"><input type="checkbox" name="perm_${k}" ${existing[k] ? 'checked' : ''}>${k}</label>`).join(''); }

async function act(action, id, target) {
  if (action === 'logout') { destroyStore(); await signOutNow(); window.location.assign('/admin'); return; }
  if (action === 'open-menu') { document.getElementById('adminSidebar').classList.add('open'); document.getElementById('adminScrim').classList.add('show'); return; }
  if (action === 'close-menu') return closeMenu();
  if (action === 'go-profile') { current = 'profile'; render(); return; }
  if (action === 'show-notifications') { const unread = store.notifications.filter(x => !(x.readBy || []).includes(store.uid)); openModal({ title: 'Notifications', body: unread.length ? unread.map(n => `<div class="pulse-item"><div class="pi-body"><strong>${esc(n.title || n.type)}</strong><div>${esc(n.message || '')}</div></div></div>`).join('') : '<p>No unread notifications.</p>', footer: unread.length ? '<button class="btn btn-primary" data-read>Mark all read</button>' : '' }).foot?.querySelector('[data-read]')?.addEventListener('click', async () => { await callFunction('markAllNotificationsRead'); toast('Notifications marked read.', 'success'); }); return; }
  if (action === 'create-team' || action === 'edit-team') { const x = store.teams.find(v => v.id === id) || {}; return formModal(x.id ? 'Edit team' : 'Add team', `${input('name','Team name',x.name,'text','required')} ${input('color','Colour (#RRGGBB)',x.color || '')}<label class="span-2">Description<textarea class="textarea" name="description">${esc(x.description || '')}</textarea></label>`, f => callFunction(x.id ? 'updateTeam':'createTeam', { ...(x.id ? {teamId:x.id}:{}), name:f.get('name'), color:f.get('color') || null, description:f.get('description') })); }
  if (action === 'view-event') { const x = store.events.find(v => v.id === id); if (!x) return; const judge = x.judgeId ? store.judges.find(j => (j.uid || j.id) === x.judgeId) : null; const scored = store.scores.filter(s => s.eventId === id).length; const m = openModal({ title: x.name || 'Event', body: `<div class="kv-list"><div class="kv"><span class="k">Category</span><span class="v">${esc(x.category || 'Cultural')}</span></div><div class="kv"><span class="k">Status</span><span class="v">${x.active !== false ? 'Active' : 'Inactive'}</span></div><div class="kv"><span class="k">Assigned Judge</span><span class="v">${esc(judge ? `${judge.name || ''}${judgeDeptLabel(judge) ? ` (${judgeDeptLabel(judge)})` : ''}` : 'Not assigned')}</span></div><div class="kv"><span class="k">Scoring progress</span><span class="v">${scored} / ${store.teams.length} teams</span></div><div class="kv"><span class="k">Marks range</span><span class="v">0–50</span></div><div class="kv"><span class="k">Order</span><span class="v">${esc(String(Number.isFinite(x.order) ? x.order : '—'))}</span></div></div><p class="form-note" style="margin-top:12px">${esc(x.description || 'No description.')}</p>`, footer: '<button class="btn btn-primary" data-close>Close</button>' }); m.foot.querySelector('[data-close]')?.addEventListener('click', () => m.close()); return; }
  if (action === 'deactivate-event') { const x = store.events.find(v => v.id === id); if (!x) return; if (await confirmDialog({ title: 'Deactivate event?', message: `Deactivate "${x.name || 'this event'}"? Scoring will stop and it will be excluded from the leaderboard and Final Results until re-activated. Stored scores are preserved.`, tone: 'warn' })) { await callFunction('updateEvent', { eventId: id, active: false }); toast('Event deactivated.', 'success'); } return; }
  if (action === 'activate-event') { await callFunction('updateEvent', { eventId: id, active: true }); toast('Event activated.', 'success'); return; }
  if (action === 'delete-event') { const x = store.events.find(v => v.id === id); const count = store.scores.filter(s => s.eventId === id).length; if (await confirmDialog({ title: 'Delete event?', message: `Delete "${(x && x.name) || 'this event'}"? It will move to the Recycle Bin and can be restored. ${count} saved score record(s) will move with it.` })) { await callFunction('deleteEvent', { eventId: id }); toast('Event moved to the Recycle Bin.', 'success'); } return; }
  if (action === 'delete-team' || action === 'delete-admin' || action === 'purge-recycle') { const fn = {'delete-team':'deleteTeam','delete-admin':'deleteAdmin','purge-recycle':'permanentDeleteRecycleItem'}[action]; const key = action === 'delete-team' ? 'teamId' : action === 'delete-admin' ? 'uid' : 'id'; if (await confirmDialog({title:'Confirm deletion',message:'This action moves the record to recovery or permanently removes it. Continue?'})) { await callFunction(fn, {[key]:id}); toast('Completed.', 'success'); } return; }
  if (action === 'create-event-from-template') {
    const name = String((target && target.dataset && target.dataset.name) || id || '').trim();
    const category = String((target && target.dataset && target.dataset.category) || 'Cultural').trim() || 'Cultural';
    if (!name) throw new Error('Template name is required.');
    // Idempotent on the backend (duplicate name is rejected) and the UI already
    // disables the button for existing events, but guard here too.
    const exists = store.events.some((ev) => String(ev.name || '').trim().toLowerCase() === name.toLowerCase());
    if (exists) { toast('Event already exists.', 'info'); return; }
    const btn = target && target.closest ? target.closest('button') : null;
    if (btn) setBusy(btn, true);
    try {
      await callFunction('createEvent', { name, category, active: true, description: '' });
      toast(`Event "${name}" added.`, 'success');
    } finally {
      if (btn) setBusy(btn, false);
    }
    return;
  }
  if (action === 'create-event' || action === 'edit-event') { const x = store.events.find(v => v.id === id) || {}; const selectedCategory = x.category || 'Cultural'; const html = `${x.id ? '' : eventTemplateSelect()}${input('name','Event name',x.name,'text','required')}${eventCategorySelect(selectedCategory)}<label class="checkbox-row"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''}>Active</label><label class="span-2">Description<textarea class="textarea" name="description">${esc(x.description || '')}</textarea></label>`; const m = formModal(x.id ? 'Edit event' : 'Add event', html, f => callFunction(x.id ? 'updateEvent' : 'createEvent', { ...(x.id ? { eventId: x.id } : {}), name: f.get('name'), category: f.get('category') || 'Cultural', active: f.get('active') === 'on', description: f.get('description') })); const tpl = m.body.querySelector('[name="template"]'); if (tpl) tpl.addEventListener('change', () => { const [tplName, tplCategory] = String(tpl.value || '').split('::'); if (!tplName) return; const nameInput = m.body.querySelector('[name="name"]'); const categorySelect = m.body.querySelector('[name="category"]'); if (nameInput) nameInput.value = tplName; if (categorySelect && tplCategory) categorySelect.value = tplCategory; }); return m; }
  if (action === 'create-judge' || action === 'edit-judge') {
    const x = store.judges.find(v => v.uid === id) || {};
    return judgeFormModal(x);
  }
  if (action === 'reset-judge' || action === 'new-access-link') {
    const j = store.judges.find(v => v.uid === id);
    if (!j) return;
    const confirmed = await confirmDialog({
      title: t('judges.resetTitle'),
      message: t('judges.resetMsg', { name: j.name || '', id: judgeDeptLabel(j) || '—' }),
      confirmText: t('judges.resetConfirm'),
      tone: 'warn',
    });
    if (!confirmed) return;
    const result = await callFunction('resetJudgeAccessCode', { uid: j.uid });
    toast(t('judges.codeRegenerated'), 'success');
    showJudgeAccessModal(result);
    return;
  }
  if (action === 'activate-judge' || action === 'deactivate-judge') {
    const j = store.judges.find(v => v.uid === id);
    if (!j) return;
    const activating = action === 'activate-judge';
    const confirmed = await confirmDialog({
      title: t(activating ? 'judges.activateTitle' : 'judges.deactivateTitle'),
      message: t(activating ? 'judges.activateMsg' : 'judges.deactivateMsg', { name: j.name || '', id: judgeDeptLabel(j) || '—' }),
      confirmText: t(activating ? 'judges.activateConfirm' : 'judges.deactivateConfirm'),
      tone: activating ? 'primary' : 'warn',
    });
    if (!confirmed) return;
    await callFunction('updateJudge', { uid: j.uid, active: activating });
    toast(t(activating ? 'judges.activated' : 'judges.deactivated'), 'success');
    return;
  }
  if (action === 'delete-judge') {
    const j = store.judges.find(v => v.uid === id);
    if (!j) return;
    const count = store.events.filter(e => e.judgeId === j.uid).length;
    let message = t('judges.deleteMsg', { name: j.name || '', id: judgeDeptLabel(j) || '—' });
    if (count > 0) message += ` ${t('judges.deleteCascade', { count })}`;
    if (await confirmDialog({ title: t('judges.deleteTitle'), message, confirmText: t('common.delete'), tone: 'danger' })) {
      await callFunction('deleteJudge', { uid: j.uid });
      toast(t('judges.deleted'), 'success');
    }
    return;
  }
  if (action === 'reset-admin') return formModal('Reset password', input('password','New password','','password','required minlength="8"'), f => callFunction('resetAdminPassword',{uid:id,password:f.get('password')}));
  if (action === 'create-admin' || action === 'edit-admin') { const x = store.admins.find(v => v.uid === id) || {}; return formModal(x.uid?'Edit Normal Admin':'Add Normal Admin', `${x.uid?'':input('adminId','Admin ID','','text','required')} ${input('fullName','Full name',x.fullName || x.name || '','text','required')} ${input('recoveryEmail','Recovery e-mail',x.recoveryEmail || '','email')} ${x.uid?'':input('password','Initial password','','password','required minlength="8"')}<div class="span-2 perm-grid">${permissions(x.permissions)}</div>`, f => { const p={}; ['teams','events','judges','scores','reports','leaderboard','finalResults','backups'].forEach(k=>p[k]=f.get(`perm_${k}`)==='on'); return callFunction(x.uid?'updateAdmin':'createAdmin',{...(x.uid?{uid:x.uid}:{}),adminId:f.get('adminId'),fullName:f.get('fullName'),recoveryEmail:f.get('recoveryEmail'),password:f.get('password'),permissions:p}); }); }
  if (action === 'assign-judge') { const select = document.querySelector(`[data-assignment="${CSS.escape(id)}"]`); if (!select) return; await callFunction('assignJudge',{eventId:id,judgeId:select.value || null}); toast(t('assign.saved'),'success'); return; }
  if (action === 'edit-score') { const s=getScoreById(id); if(!s)return; return formModal('Edit score', `${input('marks','Marks',s.marks,'number','required min="0" max="50" step="0.01"')}<label class="span-2">Reason<textarea class="textarea" name="reason"></textarea></label>`, async f => { const result=await callFunction('editScore',{scoreId:id,marks:Number(f.get('marks')),reason:f.get('reason'),expectedVersion:s.version||1}); if(result.conflict){ if(await confirmDialog({title:'Score changed elsewhere',message:`Latest score is ${result.latest.marks}. Overwrite it?`,tone:'warn'})) await callFunction('editScore',{scoreId:id,marks:Number(f.get('marks')),reason:f.get('reason'),expectedVersion:result.latest.version,confirmOverwrite:true}); else throw new Error('Conflict cancelled'); } }); }
  if (action === 'toggle-leaderboard') { await callFunction('setLeaderboardVisibility',{visible:store.settings.leaderboardVisible === false}); toast('Leaderboard visibility updated.','success'); return; }
  if (action === 'open-judging' || action === 'close-judging') {
    if (judgingBusy) return;
    const opening = action === 'open-judging';
    const confirmed = await confirmDialog({
      title: t(opening ? 'judging.openConfirmTitle' : 'judging.closeConfirmTitle'),
      message: t(opening ? 'judging.openConfirmMessage' : 'judging.closeConfirmMessage'),
      confirmText: t(opening ? 'judging.openConfirmAction' : 'judging.closeConfirmAction'),
      tone: opening ? 'success' : 'danger',
      iconName: opening ? 'unlock' : 'lock',
    });
    if (!confirmed || judgingBusy) return;
    judgingBusy = true;
    const btn = document.querySelector(`[data-action="${action}"]`);
    if (btn) setBusy(btn, true, t(opening ? 'judging.opening' : 'judging.closing'));
    try {
      const result = await callFunction('updateSettings', { judgingOpen: opening });
      const nextOpen = result && result.settings ? result.settings.judgingOpen === true : opening;
      store.settings = { ...store.settings, judgingOpen: nextOpen };
      render();
      toast(t(nextOpen ? 'judging.openedSuccess' : 'judging.closedSuccess'), 'success');
    } catch (err) {
      toast(`${t(opening ? 'judging.openError' : 'judging.closeError')} ${errorMessage(err)}`, 'error');
    } finally {
      judgingBusy = false;
      if (btn && document.body.contains(btn)) setBusy(btn, false);
    }
    return;
  }
  if (action === 'release-results') { if(await confirmDialog({title:'Release final results',message:'This creates a new official results version.',tone:'warn'})){ await callFunction('releaseFinalResults'); toast('Final results released.','success');} return; }
  if (action === 'toggle-lock') { await callFunction('setFinalResultsLock',{locked:!store.finalResults?.locked}); toast(store.finalResults?.locked?'Results unlocked.':'Results locked.','success'); return; }
  if (action === 'export-excel' || action === 'export-pdf') { const model=buildCompleteReport({teams:store.teams,events:store.events,scores:store.scores,finalResults:store.finalResults,competitionName:store.settings.competitionName}); await (action === 'export-excel'?exportReportExcel(model):exportReportPdf(model)); return; }
  if (action === 'backup-now') { await callFunction('runBackupNow'); toast('Backup started and recorded.','success'); return; }
  if (action === 'download-backup') { const out=await callFunction('getBackupDownload',{backupId:id}); if(out.content) downloadText(out.fileName,out.content); else if(out.url) window.open(out.url,'_blank','noopener'); return; }
  if (action === 'restore-recycle') { if(await confirmDialog({title:'Restore item',message:'Restore this record from the Recycle Bin?',tone:'warn'})){await callFunction('restoreRecycleItem',{id});toast('Item restored.','success');} return; }
  if (action === 'change-password') return formModal('Change password', `${input('current','Current password','','password')} ${input('next','New password','','password','required minlength="8"')}`, f => changeOwnPassword(f.get('current'),f.get('next')));
}

export function adminDashboard(session) {
  initStore(session); shell(); render();
  if (stop) stop(); stop=onStore(() => render());
  document.addEventListener('click', async e => { const n=e.target.closest('[data-nav],[data-action]'); if(!n)return; try { if(n.dataset.nav){current=n.dataset.nav;closeMenu();render();} else await act(n.dataset.action,n.dataset.id,n); } catch(err){ toast(errorMessage(err),'error'); } });
  document.addEventListener('submit', async e => { if(e.target.id === 'eventFilterForm'){ e.preventDefault(); const f=new FormData(e.target); events.setEventSearch(f.get('search') || ''); events.setEventCategoryFilter(f.get('category') || ''); render(); return; } if(e.target.id !== 'settingsForm') return; e.preventDefault(); try { const f=new FormData(e.target); await callFunction('updateSettings',{competitionName:f.get('competitionName'),allowDecimals:f.get('allowDecimals')==='on',judgingOpen:f.get('judgingOpen')==='on',backupEnabled:f.get('backupEnabled')==='on',leaderboardVisible:f.get('leaderboardVisible')==='on'}); toast('Settings saved.','success'); } catch(err){toast(errorMessage(err),'error');} });
  document.addEventListener('change', e => { const s=e.target.closest && e.target.closest('[data-event-category-filter]'); if(!s) return; const form=s.closest('form'); events.setEventSearch(form && form.querySelector('[name="search"]') ? form.querySelector('[name="search"]').value : ''); events.setEventCategoryFilter(s.value || ''); render(); });
}
