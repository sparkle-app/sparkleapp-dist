/**
 * Synchronous theme initializer (loaded in <head> to prevent FOUC under strict CSP without 'unsafe-inline').
 */
try {
  const persistUi = localStorage.getItem('sparkle_ui_persist') === '1';
  const raw = persistUi ? (localStorage.getItem('color-scheme') || 'light') : 'light';
  const theme = raw === 'dark' ? 'dark' : 'light';
  const meta = document.querySelector('meta[name="color-scheme"]');
  if (meta) meta.content = theme;
  document.documentElement.setAttribute('data-theme', theme);
} catch {
  document.documentElement.setAttribute('data-theme', 'light');
}
