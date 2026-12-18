/* Library view: search, mode filter, date groups and per-deck actions. */
import { getModeLabel } from '../shared/study-config.js';
import { filterDecks, groupDecksByDate } from '../shared/library-utils.js';
import { escapeHtml, icon } from './dom.js';
import { showMenu, initMenus } from './menus.js';

const SHORT_LABEL = { summary: 'Summary', eli5: 'ELI5', notes: 'Outline', flashcards: 'Flashcards' };

function relativeTime(ts) {
  const diff = Date.now() - ts;
  const mins = Math.round(diff / 60000);
  if (mins < 1) return 'Just now';
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.round(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: diff > 300 * 86400000 ? 'numeric' : undefined });
}

function cardCountLabel(deck) {
  const d = deck.data || {};
  if (deck.mode === 'flashcards' && Array.isArray(d.cards)) return `${d.cards.length} cards`;
  if (deck.mode === 'summary' && Array.isArray(d.bullets)) return `${d.bullets.length} points`;
  if (deck.mode === 'notes' && Array.isArray(d.sections)) return `${d.sections.length} sections`;
  return deck.sourceType === 'image' ? 'From image' : 'From text';
}

/**
 * handlers: { getDecks, getActiveId, onOpen(id), onRename(id), onDuplicate(id),
 *             onDelete(id), onStudy(id), onClearAll(), onExport(), onImport(file) }
 */
export function createLibraryView(handlers) {
  const list = document.getElementById('history-list');
  const toolbar = document.getElementById('library-toolbar');
  const search = document.getElementById('library-search');
  const count = document.getElementById('library-count');
  const clearBtn = document.getElementById('clear-history-btn');
  const exportBtn = document.getElementById('library-export-btn');
  const importBtn = document.getElementById('library-import-btn');
  const importInput = document.getElementById('library-import-input');
  const filterChips = Array.from(document.querySelectorAll('[data-library-filter]'));

  const state = { query: '', mode: 'all' };

  // One shared action menu for every card.
  const menu = document.createElement('div');
  menu.className = 'menu';
  menu.id = 'library-card-menu';
  menu.setAttribute('popover', '');
  menu.setAttribute('role', 'menu');
  menu.innerHTML = `
    <button type="button" class="menu-item" role="menuitem" data-act="open">${icon('studio')}Open in studio</button>
    <button type="button" class="menu-item" role="menuitem" data-act="study">${icon('play')}Study flashcards</button>
    <button type="button" class="menu-item" role="menuitem" data-act="rename">${icon('pencil')}Rename</button>
    <button type="button" class="menu-item" role="menuitem" data-act="duplicate">${icon('copy')}Duplicate</button>
    <hr class="menu-sep">
    <button type="button" class="menu-item" role="menuitem" data-act="delete">${icon('trash')}Delete</button>`;
  document.body.appendChild(menu);
  initMenus(document);
  let menuDeckId = null;

  menu.addEventListener('click', (e) => {
    const item = e.target.closest('[data-act]');
    if (!item || !menuDeckId) return;
    const id = menuDeckId;
    const act = item.dataset.act;
    // Run after the menu has closed and restored focus.
    setTimeout(() => {
      if (act === 'open') handlers.onOpen(id);
      if (act === 'study') handlers.onStudy(id);
      if (act === 'rename') handlers.onRename(id);
      if (act === 'duplicate') handlers.onDuplicate(id);
      if (act === 'delete') handlers.onDelete(id);
    }, 0);
  });

  function cardHtml(deck, activeId) {
    return `
      <article class="library-card${deck.id === activeId ? ' is-active' : ''}" data-id="${escapeHtml(deck.id)}" data-mode="${escapeHtml(deck.mode)}">
        <div class="library-card-top">
          <span class="badge" data-mode="${escapeHtml(deck.mode)}">${escapeHtml(SHORT_LABEL[deck.mode] || getModeLabel(deck.mode))}</span>
          <button type="button" class="btn btn-ghost btn-icon btn-sm library-card-menu-btn" data-menu-for="${escapeHtml(deck.id)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for ${escapeHtml(deck.title)}">
            ${icon('more')}
          </button>
        </div>
        <button type="button" class="library-card-open" data-open="${escapeHtml(deck.id)}">
          <h4 class="library-card-title">${escapeHtml(deck.title)}</h4>
          <span class="library-card-meta">${escapeHtml(deck.subtitle || '')}</span>
        </button>
        <div class="library-card-footer">
          <span>${escapeHtml(cardCountLabel(deck))}</span>
          <time datetime="${new Date(deck.timestamp).toISOString()}">${escapeHtml(relativeTime(deck.timestamp))}</time>
        </div>
      </article>`;
  }

  function render() {
    const decks = handlers.getDecks();
    const activeId = handlers.getActiveId();
    const hasDecks = decks.length > 0;

    toolbar.hidden = !hasDecks;
    clearBtn.hidden = !hasDecks;
    exportBtn.hidden = !hasDecks;
    count.textContent = hasDecks ? `${decks.length} ${decks.length === 1 ? 'deck' : 'decks'}.` : '';

    if (!hasDecks) {
      list.innerHTML = `
        <div class="library-empty">
          <span class="empty-icon">${icon('library')}</span>
          <h3>No decks yet</h3>
          <p>Generate your first deck in the studio — it will be saved here, in this browser, automatically.</p>
          <a href="#studio" class="btn btn-primary btn-sm">Open the studio</a>
        </div>`;
      return;
    }

    const filtered = filterDecks(decks, state);
    if (!filtered.length) {
      list.innerHTML = `
        <div class="library-empty">
          <span class="empty-icon">${icon('search')}</span>
          <h3>No matching decks</h3>
          <p>Try a different search or filter.</p>
          <button type="button" class="btn btn-secondary btn-sm" data-reset-filters>Clear filters</button>
        </div>`;
      return;
    }

    list.innerHTML = groupDecksByDate(filtered).map((group) => `
      <section class="library-group" aria-label="${escapeHtml(group.label)}">
        <h3 class="library-group-title">${escapeHtml(group.label)}</h3>
        <div class="library-grid">${group.decks.map((d) => cardHtml(d, activeId)).join('')}</div>
      </section>`).join('');
  }

  list.addEventListener('click', (e) => {
    const menuBtn = e.target.closest('[data-menu-for]');
    if (menuBtn) {
      menuDeckId = menuBtn.dataset.menuFor;
      const deck = handlers.getDecks().find((d) => d.id === menuDeckId);
      menu.querySelector('[data-act="study"]').hidden = !deck || deck.mode !== 'flashcards';
      showMenu(menu, menuBtn);
      return;
    }
    const open = e.target.closest('[data-open]');
    if (open) {
      handlers.onOpen(open.dataset.open);
      return;
    }
    if (e.target.closest('[data-reset-filters]')) {
      state.query = '';
      state.mode = 'all';
      search.value = '';
      syncChips();
      render();
    }
  });

  function syncChips() {
    filterChips.forEach((chip) => chip.setAttribute('aria-pressed', String(chip.dataset.libraryFilter === state.mode)));
  }

  let searchTimer;
  search.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      state.query = search.value;
      render();
    }, 120);
  });

  filterChips.forEach((chip) => chip.addEventListener('click', () => {
    state.mode = chip.dataset.libraryFilter;
    syncChips();
    render();
  }));

  clearBtn.addEventListener('click', () => handlers.onClearAll());
  exportBtn.addEventListener('click', () => handlers.onExport());
  const pickFile = () => importInput.click();
  importBtn.addEventListener('click', pickFile);
  document.querySelectorAll('[data-action="library-import"]').forEach((b) => b.addEventListener('click', pickFile));
  document.querySelectorAll('[data-action="library-export"]').forEach((b) => b.addEventListener('click', () => handlers.onExport()));
  importInput.addEventListener('change', () => {
    const file = importInput.files && importInput.files[0];
    importInput.value = '';
    if (file) handlers.onImport(file);
  });

  return {
    render,
    setActive(id) {
      list.querySelectorAll('.library-card').forEach((card) => card.classList.toggle('is-active', card.dataset.id === id));
    }
  };
}
