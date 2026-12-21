// Apply saved display preferences before the first paint without requiring
// an inline script (the production CSP intentionally blocks inline scripts).
(() => {
  try {
    const root = document.documentElement;
    const theme = localStorage.getItem('lumina.theme');
    const accent = localStorage.getItem('lumina.accent');
    const lang = localStorage.getItem('lumina.lang');
    if (theme === 'dark' || theme === 'light') root.setAttribute('data-theme', theme);
    if (accent) root.setAttribute('data-accent', accent);
    if (lang) root.setAttribute('lang', lang);
  } catch (_) {
    // Storage can be unavailable in private browsing contexts.
  }
})();
