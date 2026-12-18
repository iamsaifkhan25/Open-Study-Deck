/* Shared behaviour for the content pages (about, privacy, terms, contact,
   projects, 404, 500): theme, header state, dialogs and the footer year. */
import { initTheme } from './ui/theme.js';
import { initDialogs } from './ui/dialogs.js';

function init() {
  initTheme();
  initDialogs();
  const header = document.getElementById('site-header');
  if (header) header.classList.add('is-scrolled');
  document.querySelectorAll('[data-current-year]').forEach((el) => {
    el.textContent = String(new Date().getFullYear());
  });
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
else init();
