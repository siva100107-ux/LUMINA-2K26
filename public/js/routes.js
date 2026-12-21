import { initI18n, t, getLang, toggleLang, applyStaticTranslations } from './i18n.js';
import { initTheme, getTheme, toggleTheme } from './theme.js';
import { $, esc, icon, hydrateIcons, initOfflineBanner, setBusy } from './ui.js';
import { signInAdmin, completeSignIn, restoreSession, signOutNow } from './session.js';
import { db } from './firebase.js';
import { callFunction, errorMessage } from './api.js';
import { collection, doc, onSnapshot } from '/vendor/firebase/firebase-firestore.js';
import { buildLiveStandings, formatMarks, round2 } from './lib/scoring.js';

const home = '<a class="brand" href="/"><span class="brand-logo" data-icon="spark"></span><span class="brand-text"><span class="brand-name">LUMINA 2K26</span><span class="brand-sub" data-i18n="landing.badge"></span></span></a>';

function chrome(titleKey, subtitleKey, body) {
  document.body.innerHTML = `<div class="route-page"><header class="landing-nav">${home}<nav class="nav-actions"><button id="langBtn" class="lang-btn" type="button"><span data-icon="globe"></span><span id="langLabel"></span></button><button id="themeBtn" class="icon-btn" type="button"></button><a class="btn btn-ghost btn-sm" href="/">← <span data-i18n="auth.backHome"></span></a></nav></header><main class="route-wrap fade-in"><div class="page-head"><div><span class="eyebrow" data-i18n="${titleKey}"></span><h1 data-i18n="${titleKey}"></h1><p data-i18n="${subtitleKey}"></p></div></div>${body}</main></div>`;
  initI18n(); initTheme(); hydrateIcons(); initOfflineBanner();
  const paint = () => { $('#langLabel').textContent = getLang() === 'en' ? 'தமிழ்' : 'English'; $('#themeBtn').innerHTML = icon(getTheme() === 'dark' ? 'sun' : 'moon'); };
  paint();
  $('#langBtn').onclick = () => { toggleLang(); paint(); };
  $('#themeBtn').onclick = () => { toggleTheme(); paint(); };
  // Route content is generated from translated strings, so rebuild it after a
  // language change rather than leaving dynamically-rendered labels stale.
  window.addEventListener('lumina:langchange', () => window.location.reload(), { once: true });
}

function publicData(render) {
  const state = { teams: [], events: [], scores: [], settings: {}, results: null, ready: 0 };
  const sub = (ref, key, many = false) => onSnapshot(ref, snap => { state[key] = many ? snap.docs.map(d => ({ id: d.id, ...d.data() })) : (snap.exists() ? snap.data() : null); state.ready += 1; render(state); }, err => { console.error(`[route] ${key}`, err); render(state, err); });
  sub(collection(db, 'publicTeams'), 'teams', true);
  sub(collection(db, 'publicEvents'), 'events', true);
  sub(collection(db, 'publicScores'), 'scores', true);
  sub(doc(db, 'publicSettings/app'), 'settings');
  sub(doc(db, 'publicFinalResults/current'), 'results');
}

function liveRoute() {
  chrome('pub.liveTitle', 'pub.liveSub', `<section class="panel route-panel"><div id="liveState" class="empty"><span class="spinner"></span><p data-i18n="pub.connecting"></p></div></section><section id="results" class="panel route-panel"><div id="resultsState"></div></section>`);
  publicData((s, err) => {
    const live = $('#liveState'); const results = $('#resultsState');
    if (err) { live.innerHTML = `<p class="form-error">${esc(t('pub.connectionError'))}</p>`; return; }
    if (s.ready < 3) return;
    const rows = buildLiveStandings(s).rows;
    if (s.settings && s.settings.leaderboardVisible === false) live.innerHTML = `<div class="empty"><span class="empty-icon">${icon('eyeOff')}</span><h2>${esc(t('pub.hiddenTitle'))}</h2><p>${esc(t('pub.hiddenTitleMsg'))}</p></div>`;
    else if (!rows.length) live.innerHTML = `<div class="empty"><span class="empty-icon">${icon('trophy')}</span><h2>${esc(t('pub.noTeams'))}</h2><p>${esc(t('pub.emptyDesc'))}</p></div>`;
    else live.innerHTML = `<div class="panel-head"><div><h2>${esc(s.settings?.competitionName || 'LUMINA 2K26')}</h2><p>${esc(t('pub.liveNote'))}</p></div><span class="pill-note"><span class="live-dot"></span>${esc(t('status.live'))}</span></div><div class="table-wrap"><table><thead><tr><th>${esc(t('pub.tableRank'))}</th><th>${esc(t('pub.tableTeam'))}</th>${s.events.map(e => `<th>${esc(e.name || '')}</th>`).join('')}<th>${esc(t('pub.tableTotal'))}</th></tr></thead><tbody>${rows.map(r => `<tr><td><strong>${r.rank}</strong></td><td><span class="color-dot" style="background:${esc(r.color || 'var(--accent)')}"></span> ${esc(r.name)}</td>${s.events.map(e => `<td>${r.marks[e.id] === null ? `<span class="muted">${esc(t('pub.pending'))}</span>` : esc(formatMarks(r.marks[e.id]))}</td>`).join('')}<td><strong>${esc(formatMarks(round2(r.total)))}</strong></td></tr>`).join('')}</tbody></table></div>`;
    const official = s.results && s.results.published;
    results.innerHTML = official ? `<div class="panel-head"><div><span class="eyebrow">${esc(t('pub.finalEyebrow'))}</span><h2>${esc(t('pub.finalTitle'))}</h2></div><a class="btn btn-primary" href="/ceremony">${esc(t('pub.openCeremony'))}</a></div>${standingsHtml(s.results.standings || s.results.rows || rows)}` : `<div class="empty"><span class="empty-icon">${icon('trophy')}</span><h2>${esc(t('pub.notReleasedTitle'))}</h2><p>${esc(t('pub.notReleasedMsg'))}</p></div>`;
  });
}

function standingsHtml(rows) { return `<div class="podium-list">${rows.map((r, i) => `<div class="pulse-row ${i === 0 ? 'lead' : ''}"><strong>#${esc(String(r.rank || i + 1))}</strong><span>${esc(r.name || r.teamName || '')}</span><strong>${esc(formatMarks(r.total || r.totalMarks || 0))}</strong></div>`).join('')}</div>`; }

function ceremonyRoute() {
  chrome('cer.title', 'cer.subtitle', `<section id="ceremonyState" class="ceremony-stage"><span class="spinner"></span></section>`);
  publicData(s => {
    const root = $('#ceremonyState'); const results = s.results;
    if (!results || !results.published) { root.innerHTML = `<div class="empty"><span class="empty-icon">${icon('sparkles')}</span><h2>${esc(t('cer.notReadyTitle'))}</h2><p>${esc(t('cer.notReadyMsg'))}</p><a class="btn btn-primary" href="/live#results">${esc(t('cer.backResults'))}</a></div>`; return; }
    const rows = results.standings || results.rows || [];
    root.innerHTML = `<div class="ceremony-card"><span class="eyebrow">${esc(t('cer.presenting'))}</span><h2>${esc(s.settings?.competitionName || 'LUMINA 2K26')}</h2><p>${esc(t('cer.version', { v: results.version || 1 }))}</p><button id="beginCeremony" class="btn btn-primary btn-lg">${icon('sparkles')}${esc(t('cer.begin'))}</button><button id="soundBtn" class="btn btn-ghost">${esc(t('cer.unmute'))}</button><div id="podium" hidden>${rows.slice(0, 3).map((r, i) => `<article class="podium-card p${i + 1}"><span>${esc([t('cer.winner'), t('cer.runnerUp'), t('cer.third')][i])}</span><h3>${esc(r.name || r.teamName || '')}</h3><strong>${esc(formatMarks(r.total || r.totalMarks || 0))}</strong></article>`).join('')}</div><div id="ceremonyStandings" hidden>${standingsHtml(rows)}</div></div>`;
    let sound = false;
    $('#soundBtn').onclick = () => { sound = !sound; $('#soundBtn').textContent = t(sound ? 'cer.mute' : 'cer.unmute'); };
    $('#beginCeremony').onclick = () => { $('#podium').hidden = false; $('#ceremonyStandings').hidden = false; $('#beginCeremony').hidden = true; if (sound && window.AudioContext) { const c = new AudioContext(), o = c.createOscillator(), g = c.createGain(); o.connect(g); g.connect(c.destination); o.frequency.value = 660; g.gain.setValueAtTime(.04, c.currentTime); g.gain.exponentialRampToValueAtTime(.001, c.currentTime + .7); o.start(); o.stop(c.currentTime + .7); } };
  });
}

function loginRoute() {
  const admin = true;
  const showLabel = esc(t('auth.showPassword'));
  chrome(admin ? 'auth.adminLoginTitle' : 'auth.judgeLoginTitle', admin ? 'auth.adminLoginSubtitle' : 'auth.judgeLoginSubtitle', `<section class="auth-card route-auth"><form id="loginForm" class="auth-form" autocomplete="off" novalidate><div class="field"><label class="field-label" for="loginId">${esc(t(admin ? 'auth.loginId' : 'auth.judgeId'))}</label><input id="loginId" name="loginId" class="input" type="text" required value="" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="${esc(t(admin ? 'auth.adminIdPlaceholder' : 'auth.judgeIdPlaceholder'))}"></div><div class="field"><label class="field-label" for="password">${esc(t('auth.password'))}</label><div class="input-group"><input id="password" name="password" class="input has-action" type="password" required value="" autocomplete="new-password" placeholder="${esc(t('auth.passwordPlaceholder'))}"><button type="button" id="togglePassword" class="input-action" aria-controls="password" aria-label="${showLabel}" aria-pressed="false" title="${showLabel}">${icon('eye')}</button></div></div><p id="loginError" class="form-error" role="alert" hidden></p><button class="btn btn-primary" type="submit" id="loginSubmit">${esc(t('auth.signIn'))}</button></form></section>`);
  const form = $('#loginForm');
  const idInput = $('#loginId');
  const pwInput = $('#password');
  const toggle = $('#togglePassword');
  const btn = $('#loginSubmit');
  const error = $('#loginError');
  // Never prepopulate credentials from markup, application state or storage.
  idInput.value = '';
  pwInput.value = '';
  let submitting = false;
  const setPasswordVisible = visible => {
    pwInput.type = visible ? 'text' : 'password';
    const label = t(visible ? 'auth.hidePassword' : 'auth.showPassword');
    toggle.innerHTML = icon(visible ? 'eyeOff' : 'eye');
    toggle.setAttribute('aria-label', label);
    toggle.setAttribute('title', label);
    toggle.setAttribute('aria-pressed', String(visible));
  };
  toggle.addEventListener('click', () => setPasswordVisible(pwInput.type === 'password'));
  setPasswordVisible(false);
  const show = async () => {
    try {
      const session = await restoreSession(kind);
      if (session) return dashboard(kind, session);
    } catch (err) {
      console.warn('[auth] restore', err);
      error.textContent = err.luminaMessage || errorMessage(err);
      error.hidden = false;
    }
  };
  show();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submitting) return;
    error.hidden = true;
    error.textContent = '';
    const loginId = idInput.value.trim();
    const password = pwInput.value;
    if (!loginId || !password) {
      error.textContent = t('auth.missingFields');
      error.hidden = false;
      (loginId ? pwInput : idInput).focus();
      return;
    }
    submitting = true;
    setBusy(btn, true, t('auth.signingIn'));
    try {
      await signInAdmin(loginId, password);
      dashboard(kind, await completeSignIn(kind));
    } catch (err) {
      error.textContent = err.luminaMessage || errorMessage(err);
      error.hidden = false;
    } finally {
      submitting = false;
      setBusy(btn, false);
    }
  };
}

function dashboard(kind, session) {
  const isAdmin = kind === 'admin';
  chrome(isAdmin ? 'auth.adminPortal' : 'jd.title', isAdmin ? 'overview.competitionPulse' : 'jd.subtitle', `<section class="panel route-panel"><div class="panel-head"><div><h2>${esc(session.profile.fullName || session.profile.name || session.profile.loginId || '')}</h2><p>${esc(session.role)}</p></div><button id="signOut" class="btn btn-ghost">${esc(t('pf.signOut'))}</button></div><div id="dashboardData" class="empty"><span class="spinner"></span></div></section>`);
  $('#signOut').onclick = async () => { await signOutNow(); window.location.reload(); };
  if (isAdmin) adminDashboard(session); else judgeDashboard(session);
}

async function adminDashboard(session) {
  const console = await import('./admin/console.js');
  console.adminDashboard(session);
}

function judgeDashboard(session) {
  const state = { teams: [], events: [], scores: [] };
  const draw = () => {
    const assigned = state.events.filter(event => event.judgeId === session.profile.uid);
    const cards = assigned.map(event => {
      const scored = state.scores.filter(score => score.eventId === event.id).length;
      const teams = state.teams.map(team => {
        const score = state.scores.find(item => item.eventId === event.id && item.teamId === team.id);
        const action = score
          ? `<strong>${esc(formatMarks(score.marks))}</strong>`
          : `<input class="input" type="number" min="0" max="50" step="0.01" required><button class="btn btn-sm" type="submit">${esc(t('jd.saveScore'))}</button>`;
        return `<form class="score-form" data-event="${esc(event.id)}" data-team="${esc(team.id)}"><span>${esc(team.name || '')}</span>${action}</form>`;
      }).join('');
      return `<article class="panel"><h3>${esc(event.name || '')}</h3><p>${esc(t('jd.scoredOf', { scored, total: state.teams.length }))}</p><div class="score-list">${teams}</div></article>`;
    }).join('');
    $('#dashboardData').innerHTML = cards ? `<div class="grid grid-auto">${cards}</div>` : `<div class="empty"><h2>${esc(t('jd.noEvents'))}</h2><p>${esc(t('jd.noEventsDesc'))}</p></div>`;
    document.querySelectorAll('.score-form').forEach(form => {
      form.onsubmit = async event => {
        event.preventDefault();
        const marks = Number(form.querySelector('input').value);
        try { await callFunction('saveScore', { eventId: form.dataset.event, teamId: form.dataset.team, marks }); }
        catch (err) { alert(errorMessage(err)); }
      };
    });
  };
  onSnapshot(collection(db, 'teams'), snap => { state.teams = snap.docs.map(d => ({ id:d.id, ...d.data() })); draw(); }); onSnapshot(collection(db, 'events'), snap => { state.events = snap.docs.map(d => ({ id:d.id, ...d.data() })); draw(); }); onSnapshot(collection(db, 'scores'), snap => { state.scores = snap.docs.map(d => ({ id:d.id, ...d.data() })); draw(); });
}

export async function mountRoute(path) {
  if (path === '/live') return liveRoute();
  if (path === '/ceremony') return ceremonyRoute();
  if (path === '/judge') {
    chrome('jd.title', 'jd.subtitle', '<div id="judgePortal" class="stack-20"><div class="panel empty"><span class="spinner"></span></div></div>');
    const portal = await import('./judge/portal.js');
    return portal.mountJudgePortal();
  }
  return loginRoute('admin');
}
export function mountNotFound() { chrome('notFound.title', 'notFound.msg', `<a class="btn btn-primary" href="/" data-i18n="notFound.home"></a>`); applyStaticTranslations(); }
