// Passwordless Judge Portal. Public event information is readable by everyone;
// entering scores additionally requires a server-issued Judge Firebase session.

import { auth, db } from '../firebase.js';
import { callFunction, errorMessage } from '../api.js';
import { t } from '../i18n.js';
import { $, esc, toast, setBusy } from '../ui.js';
import { signInWithCustomToken, signOut } from '/vendor/firebase/firebase-auth.js';
import { collection, onSnapshot } from '/vendor/firebase/firebase-firestore.js';
import { computeEventStandings, eventProgress, formatMarks, validateMarksInput } from '../lib/scoring.js';

let state = { teams: [], events: [], scores: [], judges: [], settings: {}, viewer: null, selectedJudgeId: '', activeEventId: '', skipped: new Set() };
let unsubs = [];

function judgeFor(uid) { return state.judges.find((j) => j.uid === uid) || null; }
function eventFor(id) { return state.events.find((e) => e.id === id) || null; }
function scoreFor(eventId, teamId) { return state.scores.find((s) => s.eventId === eventId && s.teamId === teamId) || null; }
function canScore(event) { return !!(state.viewer && event.judgeId === state.viewer.uid && !event.completed); }
function stopListeners() { unsubs.forEach((fn) => fn()); unsubs = []; }

async function load() {
  const data = await callFunction('getJudgePortal');
  state = { ...state, ...data, selectedJudgeId: state.selectedJudgeId, activeEventId: state.activeEventId };
  if (data.viewer) state.viewer = data.viewer;
  render();
}

function subscribePublicUpdates() {
  stopListeners();
  const sub = (name, ref) => unsubs.push(onSnapshot(ref, (snap) => {
    state[name] = snap.docs.map((d) => ({ id: d.id, uid: d.id, ...d.data() }));
    render();
  }));
  sub('teams', collection(db, 'publicTeams'));
  sub('events', collection(db, 'publicEvents'));
  sub('scores', collection(db, 'publicScores'));
  sub('judges', collection(db, 'publicJudges'));
}

function selector() {
  if (state.viewer) return `<div class="panel"><div class="panel-head"><div><strong>${esc(state.viewer.name)}</strong><p>${esc(state.viewer.judgeId)}</p></div><button class="btn btn-ghost btn-sm" data-action="judge-signout">${esc(t('pf.signOut'))}</button></div></div>`;
  const options = state.judges.filter((j) => j.active !== false).map((j) => `<option value="${esc(j.uid)}" ${j.uid === state.selectedJudgeId ? 'selected' : ''}>${esc(j.name)} (${esc(j.judgeId)})</option>`).join('');
  return `<section class="panel"><div class="panel-head"><div><h2>${esc(t('common.judge'))}</h2><p>${esc(t('jd.subtitle'))}</p></div></div><form id="judgeAccessForm" class="form-grid"><label>${esc(t('common.judge'))}<select class="select" name="judgeUid" required><option value="">${esc(t('assign.selectJudge'))}</option>${options}</select></label><label>${esc(t('auth.password'))}<input class="input" name="accessCode" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6" required></label><div class="span-2"><button class="btn btn-primary" type="submit">${esc(t('auth.signIn'))}</button></div><p class="form-note span-2">${esc(t('jd.readOnlyOther'))}</p><p class="form-error span-2" hidden></p></form></section>`;
}

function eventCard(event, progress) {
  const judge = judgeFor(event.judgeId);
  const assigned = canScore(event);
  const status = !event.judgeId ? t('jd.unassignedEvent') : assigned ? t('jd.assignedToYou') : t('jd.readOnlyOther');
  return `<article class="panel"><div class="panel-head"><div><h2>${esc(event.name)}</h2><p>${esc(event.description || '')}</p></div><span class="pill-note ${progress.completed ? 'success' : event.judgeId ? '' : 'warn'}">${esc(progress.completed ? t('jd.completed') : t('jd.pending'))}</span></div><div class="kv-list"><div class="kv"><span class="k">${esc(t('events.judgeLabel'))}</span><span class="v">${esc(judge ? `${judge.name} (${judge.judgeId})` : t('events.noJudge'))}</span></div><div class="kv"><span class="k">${esc(t('jd.progress'))}</span><span class="v">${esc(t('jd.scoredOf', progress))}</span></div></div><p class="form-note">${esc(status)}</p><button class="btn ${assigned ? 'btn-primary' : 'btn-ghost'}" data-action="open-event" data-id="${esc(event.id)}">${esc(t('jd.openEvent'))}</button></article>`;
}

function listView() {
  const progress = eventProgress(state.teams, state.events, state.scores);
  return `<div class="grid grid-auto">${state.events.map((e) => eventCard(e, progress.get(e.id))).join('')}</div>` || `<div class="empty"><h2>${esc(t('jd.noEvents'))}</h2><p>${esc(t('jd.noEventsDesc'))}</p></div>`;
}

function eventView(event) {
  const authorized = canScore(event);
  const rows = computeEventStandings(state.teams, state.scores.filter((s) => s.eventId === event.id));
  if (event.completed) return `<section class="panel"><button class="btn btn-ghost btn-sm" data-action="back-events">${esc(t('jd.backToEvents'))}</button><h2>${esc(t('jd.allScoredTitle'))}</h2><p>${esc(t('jd.allScoredMsg', { event: event.name }))}</p><div class="table-wrap"><table><thead><tr><th>${esc(t('jd.rankColumn'))}</th><th>${esc(t('jd.teamColumn'))}</th><th>${esc(t('jd.marksColumn'))}</th></tr></thead><tbody>${rows.map((r) => `<tr><td>${r.rank || t('jd.pending')}</td><td>${esc(r.name)}</td><td>${r.pending ? esc(t('jd.pending')) : esc(formatMarks(r.marks))}</td></tr>`).join('')}</tbody></table></div></section>`;
  const pending = state.teams.filter((team) => !scoreFor(event.id, team.id));
  return `<section class="panel"><button class="btn btn-ghost btn-sm" data-action="back-events">${esc(t('jd.backToEvents'))}</button><div class="panel-head"><div><h2>${esc(event.name)}</h2><p>${esc(authorized ? t('jd.youAreAssigned') : t('jd.notAssignedMsg'))}</p></div>${authorized ? `<div class="row gap-12"><button class="btn btn-ghost btn-sm" data-action="previous-team">${esc(t('jd.previousTeam'))}</button><button class="btn btn-secondary btn-sm" data-action="next-team">${esc(t('jd.nextTeam'))}</button></div>` : ''}</div><div class="score-list">${state.teams.map((team, i) => {
    const score = scoreFor(event.id, team.id); if (score) return `<div class="pulse-item"><strong>${esc(team.name)}</strong><span>${esc(formatMarks(score.marks))} · ${esc(t('jd.savedLocked'))}</span></div>`;
    if (!authorized) return `<div class="pulse-item"><strong>${esc(team.name)}</strong><span>${esc(t('jd.pending'))}</span></div>`;
    const skipped = state.skipped.has(`${event.id}:${team.id}`);
    return `<form class="score-form pulse-item" data-event="${esc(event.id)}" data-team="${esc(team.id)}"><strong>${esc(team.name)}</strong><div class="row wrap gap-12"><input class="input marks-input" aria-label="${esc(t('jd.enterMarksFor', { team: team.name }))}" type="number" min="0" max="50" step="${state.settings.allowDecimals ? '0.01' : '1'}"><input class="marks-slider" type="range" min="0" max="50" step="${state.settings.allowDecimals ? '0.01' : '1'}" value="0"><button class="btn btn-primary btn-sm" type="submit">${esc(t('jd.saveScore'))}</button><button class="btn btn-ghost btn-sm" type="button" data-action="skip-team" data-key="${esc(event.id)}:${esc(team.id)}">${esc(skipped ? t('jd.skipped') : t('jd.skip'))}</button></div></form>`;
  }).join('')}</div>${pending.length ? `<p class="form-note">${esc(t('jd.completionSummary', { scored: state.teams.length - pending.length, pending: pending.length }))}</p>` : ''}</section>`;
}

function render() {
  const root = $('#judgePortal'); if (!root) return;
  const active = eventFor(state.activeEventId);
  root.innerHTML = `${selector()}<section class="panel"><div class="panel-head"><div><h1>${esc(t('jd.title'))}</h1><p>${esc(t('jd.dataRefreshNote'))}</p></div></div>${active ? eventView(active) : listView()}</section>`;
  bind();
}

function bind() {
  $('#judgeAccessForm')?.addEventListener('submit', async (ev) => {
    ev.preventDefault(); const form = ev.currentTarget; const err = form.querySelector('.form-error'); const btn = form.querySelector('button[type=submit]');
    const uid = form.judgeUid.value; const judge = judgeFor(uid); state.selectedJudgeId = uid; err.hidden = true;
    if (!judge) return; setBusy(btn, true);
    try { const verified = await callFunction('verifyJudgeAccess', { judgeId: judge.judgeId, accessCode: form.accessCode.value }); await signInWithCustomToken(auth, verified.token); state.viewer = { kind: 'judge', ...verified.judge }; await load(); toast(t('auth.signIn'), 'success'); }
    catch (e) { err.textContent = errorMessage(e); err.hidden = false; } finally { setBusy(btn, false); }
  });
  document.querySelectorAll('[data-action="open-event"]').forEach((b) => b.onclick = () => { state.activeEventId = b.dataset.id; render(); });
  document.querySelectorAll('[data-action="back-events"]').forEach((b) => b.onclick = () => { state.activeEventId = ''; render(); });
  document.querySelectorAll('[data-action="skip-team"]').forEach((b) => b.onclick = () => { state.skipped.add(b.dataset.key); render(); });
  const focusPending = (direction) => {
    const forms = [...document.querySelectorAll('.score-form')]; if (!forms.length) return;
    const current = forms.findIndex((f) => f.contains(document.activeElement));
    const next = current < 0 ? (direction > 0 ? 0 : forms.length - 1) : (current + direction + forms.length) % forms.length;
    forms[next].querySelector('.marks-input')?.focus();
    forms[next].scrollIntoView({ behavior: 'smooth', block: 'center' });
  };
  document.querySelector('[data-action="next-team"]')?.addEventListener('click', () => focusPending(1));
  document.querySelector('[data-action="previous-team"]')?.addEventListener('click', () => focusPending(-1));
  document.querySelectorAll('.marks-slider').forEach((slider) => slider.oninput = () => { slider.closest('form').querySelector('.marks-input').value = slider.value; });
  document.querySelectorAll('.marks-input').forEach((input) => input.oninput = () => { input.closest('form').querySelector('.marks-slider').value = input.value || 0; });
  document.querySelectorAll('.score-form').forEach((form) => form.onsubmit = async (ev) => { ev.preventDefault(); const input = form.querySelector('.marks-input'); const checked = validateMarksInput(input.value, state.settings.allowDecimals === true); if (!checked.ok) return toast(t(`errors.${checked.errorKey}`), 'error'); const btn = form.querySelector('[type=submit]'); setBusy(btn, true); try { const result = await callFunction('saveScore', { eventId: form.dataset.event, teamId: form.dataset.team, marks: checked.value }); state.skipped.delete(`${form.dataset.event}:${form.dataset.team}`); toast(result.eventCompleted ? t('jd.eventCompletedToast', { event: eventFor(form.dataset.event)?.name || '' }) : (checked.value === 0 ? t('jd.scoreSavedZero', { team: form.closest('form').querySelector('strong').textContent }) : t('jd.scoreSaved', { team: form.closest('form').querySelector('strong').textContent })), 'success'); await load(); } catch (e) { toast(errorMessage(e), 'error'); } finally { setBusy(btn, false); } };
  document.querySelector('[data-action="judge-signout"]')?.addEventListener('click', async () => { await signOut(auth); state.viewer = null; state.activeEventId = ''; await load(); });
}

export async function mountJudgePortal() { await load(); subscribePublicUpdates(); }
