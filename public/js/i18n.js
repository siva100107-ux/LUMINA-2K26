// LUMINA 2K26 — centralized translation system (English + Tamil).
// No interface text should be hardcoded outside the locale dictionaries.

import { en } from './locales/en.js';
import { ta } from './locales/ta.js';

const DICTS = { en, ta };
const STORAGE_KEY = 'lumina.lang';
const SUPPORTED = ['en', 'ta'];

function readStored() {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    return SUPPORTED.includes(v) ? v : 'en';
  } catch (_) {
    return 'en';
  }
}

let current = readStored();

export function getLang() {
  return current;
}

export function getSupportedLangs() {
  return ['en', 'ta'];
}

export function setLang(lang) {
  if (!SUPPORTED.includes(lang) || lang === current) return;
  current = lang;
  try {
    localStorage.setItem(STORAGE_KEY, lang);
  } catch (_) {
    /* private mode */
  }
  document.documentElement.lang = lang;
  document.documentElement.dataset.lang = lang;
  applyStaticTranslations();
  window.dispatchEvent(new CustomEvent('lumina:langchange', { detail: { lang } }));
}

export function toggleLang() {
  setLang(current === 'en' ? 'ta' : 'en');
  return current;
}

export function hasKey(key) {
  return (
    Object.prototype.hasOwnProperty.call(DICTS[current] || {}, key) ||
    Object.prototype.hasOwnProperty.call(en, key)
  );
}

/**
 * Translate a key. Supports `{name}` interpolation.
 * Falls back to English, then to the key itself so missing keys are visible.
 */
export function t(key, vars) {
  let str = DICTS[current] && DICTS[current][key] !== undefined ? DICTS[current][key] : undefined;
  if (str === undefined) str = en[key] !== undefined ? en[key] : key;
  if (vars && typeof str === 'string') {
    str = str.replace(/\{(\w+)\}/g, (m, name) =>
      vars[name] === undefined || vars[name] === null ? m : String(vars[name])
    );
  }
  return str;
}

/** Applies translations to static markup using data-i18n* attributes. */
export function applyStaticTranslations(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    el.textContent = t(el.dataset.i18n);
  });
  root.querySelectorAll('[data-i18n-html]').forEach((el) => {
    el.innerHTML = t(el.dataset.i18nHtml);
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle));
  });
  root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
    el.setAttribute('aria-label', t(el.dataset.i18nAriaLabel));
  });
}

export function initI18n() {
  document.documentElement.lang = current;
  document.documentElement.dataset.lang = current;
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', () => applyStaticTranslations());
  } else {
    applyStaticTranslations();
  }
}

export function allKeys() {
  return { en: Object.keys(en), ta: Object.keys(ta) };
}

export { DICTS };
