// LUMINA 2K26 — shared UI utilities: toasts, dialogs, escaping, formatting.

import { t, getLang } from './i18n.js';

// ---------------------------------------------------------------------------
// DOM helpers
// ---------------------------------------------------------------------------
export const $ = (selector, root = document) => root.querySelector(selector);
export const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

export function esc(value) {
  if (value === null || value === undefined) return '';
  return String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function debounce(fn, ms = 200) {
  let timer = null;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

export function initials(name) {
  const parts = String(name || '?')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (!parts.length) return '?';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
}

export function toDate(value) {
  if (!value) return null;
  if (value instanceof Date) return value;
  if (typeof value.toDate === 'function') {
    try {
      return value.toDate();
    } catch (_) {
      return null;
    }
  }
  if (typeof value.seconds === 'number') return new Date(value.seconds * 1000);
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function localeTag() {
  return getLang() === 'ta' ? 'ta-IN' : 'en-IN';
}

export function formatDateTime(value) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return (
      new Intl.DateTimeFormat(localeTag(), {
        timeZone: 'Asia/Kolkata',
        day: '2-digit',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: true,
      }).format(d) + ' IST'
    );
  } catch (_) {
    return d.toISOString();
  }
}

export function formatDate(value) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return new Intl.DateTimeFormat(localeTag(), {
      timeZone: 'Asia/Kolkata',
      day: '2-digit',
      month: 'short',
      year: 'numeric',
    }).format(d);
  } catch (_) {
    return d.toISOString().slice(0, 10);
  }
}

export function formatTime(value) {
  const d = toDate(value);
  if (!d) return '—';
  try {
    return (
      new Intl.DateTimeFormat(localeTag(), {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true,
      }).format(d) + ' IST'
    );
  } catch (_) {
    return d.toISOString().slice(11, 19);
  }
}

export function formatRelative(value) {
  const d = toDate(value);
  if (!d) return '—';
  const diff = Math.round((d.getTime() - Date.now()) / 1000);
  try {
    const rtf = new Intl.RelativeTimeFormat(localeTag(), { numeric: 'auto' });
    const abs = Math.abs(diff);
    if (abs < 60) return rtf.format(diff, 'second');
    if (abs < 3600) return rtf.format(Math.round(diff / 60), 'minute');
    if (abs < 86400) return rtf.format(Math.round(diff / 3600), 'hour');
    if (abs < 86400 * 30) return rtf.format(Math.round(diff / 86400), 'day');
    return formatDate(d);
  } catch (_) {
    return formatDate(d);
  }
}

export function formatBytes(bytes) {
  const n = Number(bytes);
  if (!Number.isFinite(n) || n <= 0) return '0 B';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export async function copyText(text) {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch (_) {
    /* fall through */
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return ok;
  } catch (_) {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Icons (inline SVG, stroke style)
// ---------------------------------------------------------------------------
const ICONS = {
  spark: '<path d="M12 2.5 14 8.6l6.1 2-6.1 2L12 18.7 10 12.6l-6.1-2 6.1-2L12 2.5Z"/><path d="M19 16.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2Z"/>',
  dashboard: '<rect x="3" y="3" width="7.5" height="9" rx="2"/><rect x="13.5" y="3" width="7.5" height="5.5" rx="2"/><rect x="13.5" y="11.5" width="7.5" height="9.5" rx="2"/><rect x="3" y="15" width="7.5" height="6" rx="2"/>',
  users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
  flag: '<path d="M4 22V4"/><path d="M4 4h13l-2.5 4.5L17 13H4"/>',
  gavel: '<path d="m14 13-7.5 7.5a2.12 2.12 0 0 1-3-3L11 10"/><path d="m16 16 6-6"/><path d="m8 8 6-6"/><path d="m9 7 8 8"/><path d="m21 11-8-8"/>',
  shield: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/><path d="m9 12 2 2 4-4"/>',
  userCheck: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="m16 11 2 2 4-4"/>',
  clipboard: '<rect x="8" y="2" width="8" height="4" rx="1"/><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><path d="m9 14 2 2 4-4"/>',
  trophy: '<path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"/><path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"/><path d="M4 22h16"/><path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"/><path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"/><path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"/>',
  medal: '<circle cx="12" cy="15" r="5"/><path d="M12 13v2.2l1.5 1"/><path d="M8.5 10.5 6 2h5l2 7"/><path d="M15.5 10.5 18 2h-5l-1.2 4"/>',
  chart: '<path d="M3 3v18h18"/><rect x="7" y="11" width="3" height="7" rx="1"/><rect x="12" y="7" width="3" height="11" rx="1"/><rect x="17" y="13" width="3" height="5" rx="1"/>',
  history: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>',
  trash: '<path d="M3 6h18"/><path d="M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/>',
  archive: '<rect x="2" y="4" width="20" height="5" rx="1"/><path d="M4 9v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9"/><path d="M10 13h4"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.38a2 2 0 0 0-.73-2.73l-.15-.09a2 2 0 0 1-1-1.74v-.51a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2Z"/><circle cx="12" cy="12" r="3"/>',
  user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
  bell: '<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>',
  menu: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h16"/>',
  x: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/>',
  moon: '<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>',
  globe: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10Z"/>',
  plus: '<path d="M12 5v14"/><path d="M5 12h14"/>',
  edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4Z"/>',
  search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
  eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/>',
  eyeOff: '<path d="M9.9 4.24A9.12 9.12 0 0 1 12 4c6.5 0 10 8 10 8a18.5 18.5 0 0 1-2.16 3.19"/><path d="M6.61 6.61A13.53 13.53 0 0 0 2 12s3.5 8 10 8a9.74 9.74 0 0 0 5.39-1.61"/><path d="M14.12 14.12a3 3 0 1 1-4.24-4.24"/><path d="m2 2 20 20"/>',
  lock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/>',
  unlock: '<rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 9.9-1"/>',
  check: '<path d="M20 6 9 17l-5-5"/>',
  checkCircle: '<circle cx="12" cy="12" r="10"/><path d="m8.5 12.5 2.5 2.5 4.5-5.5"/>',
  alert: '<path d="M10.29 3.86 1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0Z"/><path d="M12 9v4"/><path d="M12 17h.01"/>',
  info: '<circle cx="12" cy="12" r="10"/><path d="M12 16v-4"/><path d="M12 8h.01"/>',
  download: '<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="m7 10 5 5 5-5"/><path d="M12 15V3"/>',
  file: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h5"/>',
  sheet: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z"/><path d="M14 2v6h6"/><path d="M8 13h8"/><path d="M8 17h8"/><path d="M8 9h2"/>',
  refresh: '<path d="M3 12a9 9 0 0 1 15.5-6.3L21 8"/><path d="M21 3v5h-5"/><path d="M21 12a9 9 0 0 1-15.5 6.3L3 16"/><path d="M3 21v-5h5"/>',
  logout: '<path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="m16 17 5-5-5-5"/><path d="M21 12H9"/>',
  chevronDown: '<path d="m6 9 6 6 6-6"/>',
  chevronRight: '<path d="m9 18 6-6-6-6"/>',
  chevronLeft: '<path d="m15 18-6-6 6-6"/>',
  clock: '<circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/>',
  play: '<path d="m6 3 14 9-14 9V3Z"/>',
  volume: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="M15.5 8.5a5 5 0 0 1 0 7"/><path d="M18.8 5.2a9 9 0 0 1 0 13.6"/>',
  volumeX: '<path d="M11 5 6 9H2v6h4l5 4V5Z"/><path d="m22 9-6 6"/><path d="m16 9 6 6"/>',
  copy: '<rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>',
  external: '<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>',
  arrowLeft: '<path d="m12 19-7-7 7-7"/><path d="M19 12H5"/>',
  arrowRight: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
  send: '<path d="m22 2-7 20-4-9-9-4Z"/><path d="M22 2 11 13"/>',
  filter: '<path d="M22 3H2l8 9.46V19l4 2v-8.54L22 3Z"/>',
  star: '<path d="m12 2 3.09 6.26L22 9.27l-5 4.87 1.18 6.88L12 17.77l-6.18 3.25L7 14.14 2 9.27l6.91-1.01L12 2Z"/>',
  mail: '<rect x="2" y="4" width="20" height="16" rx="2"/><path d="m22 7-10 5L2 7"/>',
  key: '<circle cx="7.5" cy="15.5" r="5.5"/><path d="m21 2-9.6 9.6"/><path d="m15.5 7.5 3 3"/><path d="m18.5 4.5 3 3"/>',
  sparkles: '<path d="m12 3 1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9L12 3Z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8L19 15Z"/><path d="M5 2l.6 1.6L7 4l-1.4.4L5 6l-.6-1.6L3 4l1.4-.4L5 2Z"/>',
  wifiOff: '<path d="m2 2 20 20"/><path d="M8.5 16.5a5 5 0 0 1 7 0"/><path d="M2 8.82a15 15 0 0 1 4.17-2.65"/><path d="M10.66 5c4.01-.36 8.14.9 11.34 3.76"/><path d="M5 12.86a10 10 0 0 1 5-2.7"/><path d="M16.5 20a2.5 2.5 0 0 0-5 0"/><path d="M19.2 13.4a10 10 0 0 0-3.3-2.1"/>',
  wifi: '<path d="M5 12.55a11 11 0 0 1 14.08 0"/><path d="M1.42 9a16 16 0 0 1 21.16 0"/><path d="M8.53 16.11a6 6 0 0 1 6.95 0"/><path d="M12 20h.01"/>',
  crown: '<path d="m2 7 4.5 4L12 4l5.5 7L22 7l-2 12H4L2 7Z"/><path d="M4 19h16"/>',
  layers: '<path d="m12 2 10 5-10 5L2 7l10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>',
  sliders: '<path d="M4 21v-7"/><path d="M4 10V3"/><path d="M12 21v-9"/><path d="M12 8V3"/><path d="M20 21v-5"/><path d="M20 12V3"/><path d="M1 14h6"/><path d="M9 8h6"/><path d="M17 16h6"/>',
  wifi2: '<path d="M12 20h.01"/><path d="M2 8.82a15 15 0 0 1 20 0"/><path d="M5 12.86a10 10 0 0 1 14 0"/><path d="M8.5 16.43a5 5 0 0 1 7 0"/>',
  dot: '<circle cx="12" cy="12" r="4" fill="currentColor" stroke="none"/>',
};

export function icon(name, size) {
  const body = ICONS[name] || ICONS.info;
  const s = size ? ` width="${Number(size)}" height="${Number(size)}"` : '';
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"${s}>${body}</svg>`;
}

/** Replaces `<span data-icon="name">` placeholders in static markup with SVG icons. */
export function hydrateIcons(root = document) {
  root.querySelectorAll('[data-icon]').forEach((el) => {
    el.innerHTML = icon(el.dataset.icon);
  });
}

// ---------------------------------------------------------------------------
// Toasts
// ---------------------------------------------------------------------------
function toastRoot() {
  let root = document.getElementById('toast-root');
  if (!root) {
    root = document.createElement('div');
    root.id = 'toast-root';
    root.className = 'toast-root';
    root.setAttribute('role', 'status');
    root.setAttribute('aria-live', 'polite');
    document.body.appendChild(root);
  }
  return root;
}

export function toast(message, type = 'info', timeout = 4200) {
  const root = toastRoot();
  const el = document.createElement('div');
  el.className = `toast ${type}`;
  const iconName = type === 'success' ? 'checkCircle' : type === 'error' ? 'alert' : type === 'warning' ? 'alert' : 'info';
  el.innerHTML = `<span class="toast-icon">${icon(iconName)}</span><div class="toast-msg"></div><button class="toast-close" aria-label="${esc(t('common.close'))}">${icon('x')}</button>`;
  el.querySelector('.toast-msg').textContent = String(message);
  const remove = () => {
    el.classList.add('leaving');
    setTimeout(() => el.remove(), 190);
  };
  el.querySelector('.toast-close').addEventListener('click', remove);
  root.appendChild(el);
  if (timeout > 0) setTimeout(remove, timeout);
  return remove;
}

// ---------------------------------------------------------------------------
// Modal system
// ---------------------------------------------------------------------------
const openModals = [];

export function openModal({
  title = '',
  subtitle = '',
  body = '',
  footer = '',
  size = '',
  iconName = '',
  iconTone = '',
  onClose = null,
  dismissible = true,
  initialFocus = null,
} = {}) {
  const backdrop = document.createElement('div');
  backdrop.className = 'modal-backdrop';
  const uid = `m${Date.now()}${Math.floor(Math.random() * 1000)}`;
  backdrop.innerHTML = `
    <div class="modal ${size}" role="dialog" aria-modal="true" aria-labelledby="${uid}-title">
      <div class="modal-head">
        <div class="row gap-12" style="min-width:0">
          ${iconName ? `<span class="modal-icon ${iconTone}">${icon(iconName)}</span>` : ''}
          <div style="min-width:0">
            <h3 id="${uid}-title" class="break">${esc(title)}</h3>
            ${subtitle ? `<div class="small muted mt-4">${esc(subtitle)}</div>` : ''}
          </div>
        </div>
        ${dismissible ? `<button type="button" class="icon-btn sm bare" data-modal-close aria-label="${esc(t('common.close'))}">${icon('x')}</button>` : ''}
      </div>
      <div class="modal-body"></div>
      ${footer ? `<div class="modal-foot"></div>` : ''}
    </div>`;
  const modal = backdrop.querySelector('.modal');
  const bodyEl = backdrop.querySelector('.modal-body');
  if (body instanceof Node) bodyEl.appendChild(body);
  else bodyEl.innerHTML = body || '';
  const footEl = backdrop.querySelector('.modal-foot');
  if (footEl) {
    if (footer instanceof Node) footEl.appendChild(footer);
    else footEl.innerHTML = footer;
  }

  const previouslyFocused = document.activeElement;
  let closed = false;
  const close = (result) => {
    if (closed) return;
    closed = true;
    document.removeEventListener('keydown', onKey);
    backdrop.remove();
    const idx = openModals.indexOf(handle);
    if (idx >= 0) openModals.splice(idx, 1);
    if (!openModals.length) document.body.style.overflow = '';
    if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
      try {
        previouslyFocused.focus({ preventScroll: true });
      } catch (_) {}
    }
    if (typeof onClose === 'function') onClose(result);
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && dismissible && openModals[openModals.length - 1] === handle) close(null);
    if (e.key === 'Tab') {
      const focusables = Array.from(
        modal.querySelectorAll('a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]):not([type="hidden"]),select:not([disabled]),[tabindex]:not([tabindex="-1"])')
      ).filter((el) => el.offsetParent !== null);
      if (!focusables.length) return;
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  backdrop.addEventListener('mousedown', (e) => {
    if (e.target === backdrop && dismissible) close(null);
  });
  backdrop.querySelectorAll('[data-modal-close]').forEach((btn) => btn.addEventListener('click', () => close(null)));
  document.addEventListener('keydown', onKey);
  document.body.appendChild(backdrop);
  document.body.style.overflow = 'hidden';

  const handle = { el: modal, backdrop, body: bodyEl, foot: footEl, close };
  openModals.push(handle);
  setTimeout(() => {
    const auto = initialFocus ? modal.querySelector(initialFocus) : null;
    const first = auto || modal.querySelector('.modal-body input:not([type="hidden"]):not([disabled]), .modal-body select, .modal-body textarea, .modal-foot .btn-primary, [data-modal-close]');
    if (first) {
      try {
        first.focus({ preventScroll: true });
      } catch (_) {}
    }
  }, 30);
  return handle;
}

export function confirmDialog({
  title,
  html = '',
  message = '',
  confirmText,
  cancelText,
  tone = 'danger',
  iconName = 'alert',
  dismissible = true,
} = {}) {
  return new Promise((resolve) => {
    let resolved = false;
    const done = (v) => {
      if (!resolved) {
        resolved = true;
        resolve(v);
      }
    };
    const content = html || `<p style="color:var(--text-2);line-height:1.6">${esc(message)}</p>`;
    const m = openModal({
      title,
      size: 'sm',
      iconName,
      iconTone: tone === 'danger' ? 'danger' : tone === 'warn' ? 'warn' : tone === 'success' ? 'success' : '',
      body: content,
      dismissible,
      footer: `<button type="button" class="btn btn-ghost" data-act="cancel">${esc(cancelText || t('common.cancel'))}</button>
               <button type="button" class="btn ${tone === 'danger' ? 'btn-danger' : tone === 'warn' ? 'btn-primary' : 'btn-primary'}" data-act="ok">${esc(confirmText || t('common.confirm'))}</button>`,
      onClose: () => done(false),
    });
    m.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => m.close());
    m.foot.querySelector('[data-act="ok"]').addEventListener('click', () => {
      done(true);
      // Prevent onClose(null) from being observed as false
      m.close('confirmed');
    });
  });
}

/**
 * Prompt for a single value.
 * config: { title, label, hint, type, placeholder, confirmText, tone, validate(value) -> errorKey|null, iconName, minlength }
 */
export function promptDialog({
  title,
  label = '',
  hint = '',
  type = 'text',
  placeholder = '',
  confirmText,
  tone = 'primary',
  iconName = '',
  validate = null,
  autocomplete = 'off',
  extraHtml = '',
} = {}) {
  return new Promise((resolve) => {
    let resolved = false;
    const done = (v) => {
      if (!resolved) {
        resolved = true;
        resolve(v);
      }
    };
    const isPassword = type === 'password';
    const m = openModal({
      title,
      size: 'sm',
      iconName,
      iconTone: tone === 'danger' ? 'danger' : '',
      body: `
        <form id="prompt-form" novalidate autocomplete="${esc(autocomplete)}">
          ${label ? `<label class="field-label" for="prompt-input">${esc(label)}</label>` : ''}
          <div class="input-group" style="margin-top:6px">
            <input class="input ${isPassword ? 'has-action' : ''}" id="prompt-input" name="value" type="${esc(type)}" placeholder="${esc(placeholder)}" autocomplete="${esc(autocomplete)}" />
            ${isPassword ? `<button type="button" class="input-action" data-toggle="1" aria-label="${esc(t('auth.showPassword'))}">${icon('eye')}</button>` : ''}
          </div>
          ${hint ? `<div class="hint" style="margin-top:7px">${esc(hint)}</div>` : ''}
          <div class="field-error small" data-error style="color:var(--danger);margin-top:7px;display:none"></div>
          ${extraHtml || ''}
        </form>`,
      footer: `<button type="button" class="btn btn-ghost" data-act="cancel">${esc(t('common.cancel'))}</button>
               <button type="button" class="btn ${tone === 'danger' ? 'btn-danger' : 'btn-primary'}" data-act="ok" form="prompt-form" type="submit">${esc(confirmText || t('common.save'))}</button>`,
      onClose: () => done(null),
    });
    const input = m.body.querySelector('#prompt-input');
    const errEl = m.body.querySelector('[data-error]');
    const form = m.body.querySelector('#prompt-form');
    if (isPassword) {
      const toggle = m.body.querySelector('[data-toggle]');
      toggle.addEventListener('click', () => {
        const show = input.type === 'password';
        input.type = show ? 'text' : 'password';
        toggle.innerHTML = icon(show ? 'eyeOff' : 'eye');
        toggle.setAttribute('aria-label', t(show ? 'auth.hidePassword' : 'auth.showPassword'));
      });
    }
    const okBtn = m.foot.querySelector('[data-act="ok"]');
    // Button lives in modal-foot (outside form) -> submit manually
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      submit();
    });
    okBtn.addEventListener('click', (e) => {
      e.preventDefault();
      submit();
    });
    function submit() {
      const value = input.value;
      const errKey = validate ? validate(value) : !value.trim() ? 'VALIDATION' : null;
      if (errKey) {
        errEl.textContent = t(`errors.${errKey}`) !== `errors.${errKey}` ? t(`errors.${errKey}`) : t(errKey);
        errEl.style.display = 'block';
        input.classList.add('invalid');
        input.focus();
        return;
      }
      done(value);
      m.close('submitted');
    }
    m.foot.querySelector('[data-act="cancel"]').addEventListener('click', () => m.close());
  });
}

// ---------------------------------------------------------------------------
// Buttons / busy state
// ---------------------------------------------------------------------------
export function setBusy(btn, on, label) {
  if (!btn) return;
  if (on) {
    if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
    btn.disabled = true;
    btn.setAttribute('aria-busy', 'true');
    btn.innerHTML = `<span class="spinner"></span><span>${esc(label || '')}</span>`;
  } else {
    btn.disabled = false;
    btn.removeAttribute('aria-busy');
    if (btn.dataset.originalHtml) {
      btn.innerHTML = btn.dataset.originalHtml;
      delete btn.dataset.originalHtml;
    }
  }
}

// ---------------------------------------------------------------------------
// Focus & scroll preservation across re-renders
// ---------------------------------------------------------------------------
export function keepFocus(container, render) {
  const active = document.activeElement;
  let key = null;
  let start = null;
  let end = null;
  if (active && container.contains(active)) {
    key = active.dataset.focusKey || active.id || null;
    if (typeof active.selectionStart === 'number') {
      try {
        start = active.selectionStart;
        end = active.selectionEnd;
      } catch (_) {}
    }
  }
  const scrollY = window.scrollY;
  render();
  if (key) {
    const next = container.querySelector(`[data-focus-key="${cssEscape(key)}"]`) || document.getElementById(key);
    if (next && typeof next.focus === 'function') {
      try {
        next.focus({ preventScroll: true });
        if (start !== null && typeof next.setSelectionRange === 'function') {
          next.setSelectionRange(start, end);
        }
      } catch (_) {}
    }
  }
  if (Math.abs(window.scrollY - scrollY) > 4) window.scrollTo(0, scrollY);
}

function cssEscape(str) {
  if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(str);
  return String(str).replace(/["\\]/g, '\\$&');
}

// ---------------------------------------------------------------------------
// Downloads
// ---------------------------------------------------------------------------
export function downloadBlob(filename, blob) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadText(filename, text, mime = 'application/json') {
  downloadBlob(filename, new Blob([text], { type: `${mime};charset=utf-8` }));
}

// ---------------------------------------------------------------------------
// Notification chime (Web Audio, no external asset needed)
// ---------------------------------------------------------------------------
let audioCtx = null;
export function playChime(kind = 'notify') {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    const now = audioCtx.currentTime;
    const notes = kind === 'success' ? [660, 880] : kind === 'error' ? [330, 247] : [784, 1046.5];
    notes.forEach((freq, i) => {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = kind === 'error' ? 'sawtooth' : 'sine';
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0.0001, now + i * 0.13);
      gain.gain.exponentialRampToValueAtTime(0.09, now + i * 0.13 + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.13 + 0.45);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(now + i * 0.13);
      osc.stop(now + i * 0.13 + 0.5);
    });
  } catch (_) {
    /* audio unavailable */
  }
}

// ---------------------------------------------------------------------------
// Online / offline banner
// ---------------------------------------------------------------------------
export function initOfflineBanner() {
  let banner = null;
  const update = () => {
    if (navigator.onLine === false) {
      if (!banner) {
        banner = document.createElement('div');
        banner.className = 'offline-banner';
        banner.setAttribute('role', 'status');
        banner.innerHTML = `${icon('wifiOff')}<span>${esc(t('common.offline'))}</span>`;
        document.body.appendChild(banner);
      }
    } else if (banner) {
      banner.remove();
      banner = null;
    }
  };
  window.addEventListener('online', update);
  window.addEventListener('offline', update);
  update();
  // Keep the banner label in sync with language changes
  window.addEventListener('lumina:langchange', () => {
    if (banner) banner.querySelector('span').textContent = t('common.offline');
  });
}

export function statusBadge(ok, okKey, badKey) {
  return ok
    ? `<span class="badge badge-success">${icon('check')}${esc(t(okKey))}</span>`
    : `<span class="badge badge-pending">${esc(t(badKey || 'common.pending'))}</span>`;
}

export function loadingBlock(label) {
  return `<div class="empty" style="padding:38px 16px"><span class="spinner lg" style="color:var(--accent)"></span><p>${esc(label || t('common.loading'))}</p></div>`;
}
