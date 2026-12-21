// LUMINA 2K26 route entry point. Public routes use read-only mirrors; private
// routes require the existing Firebase Auth + server-side session check.
const path = window.location.pathname.replace(/\/+$/, '') || '/';

if (path === '/') {
  await import('./landing.js');
} else if (['/admin', '/judge', '/live', '/ceremony'].includes(path)) {
  const { mountRoute } = await import('./routes.js');
  await mountRoute(path);
} else {
  const { mountNotFound } = await import('./routes.js');
  mountNotFound();
}
