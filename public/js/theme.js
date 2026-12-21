// LUMINA 2K26 — theme & accent management. Default: premium dark theme.

const THEME_KEY = 'lumina.theme';
const ACCENT_KEY = 'lumina.accent';
const THEMES = ['dark', 'light'];
export const ACCENTS = [
  { id: 'gold', labelKey: 'theme.accentGold' },
  { id: 'violet', labelKey: 'theme.accentViolet' },
  { id: 'cyan', labelKey: 'theme.accentCyan' },
  { id: 'rose', labelKey: 'theme.accentRose' },
  { id: 'emerald', labelKey: 'theme.accentEmerald' },
];

function read(key, allowed, fallback) {
  try {
    const v = localStorage.getItem(key);
    return allowed.includes(v) ? v : fallback;
  } catch (_) {
    return fallback;
  }
}

export function getTheme() {
  return read(THEME_KEY, THEMES, 'dark');
}

export function getAccent() {
  return read(ACCENT_KEY, ACCENTS.map((a) => a.id), 'gold');
}

function apply(theme, accent) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.dataset.accent = accent;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#07070d' : '#f6f3ee');
}

export function initTheme() {
  apply(getTheme(), getAccent());
  return { theme: getTheme(), accent: getAccent() };
}

export function setTheme(theme) {
  const next = THEMES.includes(theme) ? theme : 'dark';
  try {
    localStorage.setItem(THEME_KEY, next);
  } catch (_) {}
  apply(next, getAccent());
  window.dispatchEvent(new CustomEvent('lumina:themechange', { detail: { theme: next, accent: getAccent() } }));
  return next;
}

export function toggleTheme() {
  const next = getTheme() === 'dark' ? 'light' : 'dark';
  return setTheme(next);
}

export function setAccent(accent) {
  const next = ACCENTS.some((a) => a.id === accent) ? accent : 'gold';
  try {
    localStorage.setItem(ACCENT_KEY, next);
  } catch (_) {}
  apply(getTheme(), next);
  window.dispatchEvent(new CustomEvent('lumina:themechange', { detail: { theme: getTheme(), accent: next } }));
  return next;
}
