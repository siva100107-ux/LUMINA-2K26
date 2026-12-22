// LUMINA 2K26 — landing page: live counts from public mirror collections.

import { initI18n, t, getLang, toggleLang } from './i18n.js';
import { initTheme, getTheme, toggleTheme } from './theme.js';
import { $, icon, esc, hydrateIcons, initOfflineBanner } from './ui.js';
import { db } from './firebase.js';
import { collection, doc, onSnapshot } from '/vendor/firebase/firebase-firestore.js';
import { buildLiveStandings, formatMarks, round2 } from './lib/scoring.js';

initI18n();
initTheme();
hydrateIcons();
initOfflineBanner();

const state = {
  teams: [],
  events: [],
  scores: [],
  meta: null,
  settings: { competitionName: 'LUMINA 2K26', leaderboardVisible: true },
  results: null,
  ready: { teams: false, events: false, scores: false, meta: false, settings: false, results: false },
  errors: {},
};

function paintThemeButton() {
  const btn = $('#themeBtn');
  if (btn) btn.innerHTML = icon(getTheme() === 'dark' ? 'sun' : 'moon');
  btn?.setAttribute('aria-label', t('theme.toggle'));
}

function paintLangButton() {
  const label = $('#langLabel');
  if (label) label.textContent = getLang() === 'en' ? 'தமிழ்' : 'English';
}

function renderStats() {
  $('#statTeams').textContent = state.errors.teams
    ? t('landing.dataUnavailable')
    : state.ready.teams
      ? String(state.teams.length)
      : t('common.loading');
  $('#statEvents').textContent = state.errors.events
    ? t('landing.dataUnavailable')
    : state.ready.events
      ? String(state.events.filter((e) => e.active !== false).length)
      : t('common.loading');
  const statusEl = $('#statStatus');
  const pill = $('#finalStatusPill');
  if (state.errors.results) {
    statusEl.textContent = t('landing.dataUnavailable');
    statusEl.style.color = 'var(--danger)';
    statusEl.style.fontSize = '0.92rem';
    pill.innerHTML = `${icon('alert')}<span>${esc(t('landing.liveDataError'))}</span>`;
    pill.className = 'pill-note danger';
  } else if (state.ready.results) {
    if (state.results && state.results.published) {
      statusEl.textContent = t('landing.releasedTag');
      statusEl.style.color = 'var(--success)';
      pill.innerHTML = `${icon('checkCircle')}<span>${esc(t('pub.releasedBadge', { v: state.results.version || 1 }))}</span>`;
      pill.className = 'pill-note success';
    } else {
      statusEl.textContent = t('landing.pendingTag');
      statusEl.style.color = 'var(--muted)';
      statusEl.style.fontSize = '0.92rem';
      pill.innerHTML = `<span class="live-dot"></span><span>${esc(t('landing.pendingTag'))}</span>`;
      pill.className = 'pill-note';
    }
  }
  $('#pulseTitle').textContent = state.settings.competitionName || 'LUMINA 2K26';
}

function renderPulse() {
  const rowsEl = $('#pulseRows');
  const { rows } = buildLiveStandings({ teams: state.teams, events: state.events, scores: state.scores });
  if (!state.ready.teams || !state.ready.events) {
    rowsEl.innerHTML = `<div class="empty" style="padding:20px 8px"><span class="spinner" style="color:var(--accent)"></span><p>${esc(t('common.loading'))}</p></div>`;
    return;
  }
  if (!rows.length || !state.events.length) {
    rowsEl.innerHTML = `<div class="empty" style="padding:22px 8px"><span class="empty-icon">${icon('trophy')}</span><p>${esc(t('pub.emptyDesc'))}</p></div>`;
    return;
  }
  if (state.settings.leaderboardVisible === false) {
    rowsEl.innerHTML = `<div class="empty" style="padding:22px 8px"><span class="empty-icon">${icon('eyeOff')}</span><p>${esc(t('pub.hiddenTitleMsg'))}</p></div>`;
    return;
  }
  const max = Math.max(1, ...rows.map((r) => r.total));
  rowsEl.innerHTML = rows
    .slice(0, 4)
    .map((r, i) => {
      const color = r.color ? esc(r.color) : 'var(--accent)';
      const pct = Math.max(4, Math.round((r.total / max) * 100));
      return `<div class="pulse-row ${i === 0 ? 'lead' : ''}">
        <span class="pulse-rank">${esc(String(r.rank))}</span>
        <div style="min-width:0">
          <div class="pulse-name"><span class="color-dot" style="background:${color};display:inline-block;margin-right:6px"></span>${esc(r.name)}</div>
          <div class="pulse-bar"><i style="width:${pct}%"></i></div>
        </div>
        <div class="pulse-total">${esc(formatMarks(round2(r.total)))}</div>
      </div>`;
    })
    .join('');
}

function renderAll() {
  paintThemeButton();
  paintLangButton();
  hydrateIcons();
  renderStats();
  renderPulse();
  const setupLink = $('#setupLink');
  if (setupLink && state.ready.meta) {
    setupLink.hidden = !(state.meta && state.meta.setupComplete !== true);
  }
}

$('#themeBtn')?.addEventListener('click', () => {
  toggleTheme();
  paintThemeButton();
});
$('#langBtn')?.addEventListener('click', () => {
  toggleLang();
  paintLangButton();
  renderStats();
  renderPulse();
});
window.addEventListener('lumina:langchange', () => {
  paintLangButton();
  renderStats();
  renderPulse();
});

// ---- Real-time public data (read-only mirrors) ----
function sub(name, ref, handler) {
  let receivedServerSnapshot = false;
  const timeout = window.setTimeout(() => {
    if (receivedServerSnapshot) return;
    state.errors[name] = new Error(`Timed out waiting for the ${name} live-data connection.`);
    state.ready[name] = true;
    console.error(`[landing] Unable to confirm ${name} from Firebase. Check the Firestore connection.`);
    renderAll();
  }, 10_000);

  onSnapshot(
    ref,
    (snap) => {
      handler(snap);
      // Firestore can immediately return an empty cached snapshot while its
      // network connection is down. Do not present that as a real empty DB.
      if (!snap.metadata.fromCache) {
        receivedServerSnapshot = true;
        window.clearTimeout(timeout);
        delete state.errors[name];
        state.ready[name] = true;
      }
      renderAll();
    },
    (err) => {
      window.clearTimeout(timeout);
      state.errors[name] = err;
      console.error(`[landing] Unable to load ${name}`, err);
      state.ready[name] = true;
      renderAll();
    }
  );
}

sub('teams', collection(db, 'publicTeams'), (snap) => {
  state.teams = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
});
sub('events', collection(db, 'publicEvents'), (snap) => {
  state.events = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
});
sub('scores', collection(db, 'publicScores'), (snap) => {
  state.scores = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
});
sub('settings', doc(db, 'publicSettings/app'), (snap) => {
  if (snap.exists()) state.settings = { ...state.settings, ...snap.data() };
});
sub('meta', doc(db, 'publicMeta/app'), (snap) => {
  state.meta = snap.exists() ? snap.data() : null;
});
sub('results', doc(db, 'publicFinalResults/current'), (snap) => {
  state.results = snap.exists() ? snap.data() : null;
});

renderAll();
