/* ⌘K / Ctrl+K command palette in a native <dialog>.
   Commands: { id, group, label, keywords?, icon?, hint?, run(), when?() } */
import { icon, escapeHtml, isMac } from './dom.js';
import { openDialog, closeDialog } from './dialogs.js';

function score(command, terms) {
  if (!terms.length) return 1;
  const label = command.label.toLowerCase();
  const hay = `${label} ${(command.keywords || '').toLowerCase()} ${command.group.toLowerCase()}`;
  let total = 0;
  for (const t of terms) {
    if (!hay.includes(t)) return 0;
    total += label.startsWith(t) ? 3 : label.includes(t) ? 2 : 1;
  }
  return total;
}

export function initCommandPalette(getCommands) {
  const dialog = document.getElementById('command-dialog');
  const input = document.getElementById('command-input');
  const list = document.getElementById('command-list');
  if (!dialog || !input || !list) return { open() {} };

  let results = [];
  let active = 0;

  document.querySelectorAll('[data-shortcut-label]').forEach((el) => {
    if (el.dataset.shortcutLabel === 'enter') el.textContent = isMac ? '⌘↵' : 'Ctrl ↵';
    else el.textContent = isMac ? '⌘K' : 'Ctrl K';
  });

  function render() {
    const terms = input.value.toLowerCase().split(/\s+/).filter(Boolean);
    results = getCommands()
      .filter((c) => !c.when || c.when())
      .map((c, i) => ({ c, s: score(c, terms), i }))
      .filter((r) => r.s > 0)
      .sort((a, b) => (terms.length ? b.s - a.s : 0) || a.i - b.i)
      .map((r) => r.c);
    active = Math.min(active, Math.max(results.length - 1, 0));

    if (!results.length) {
      list.innerHTML = `<li class="command-empty" role="presentation">No results for “${escapeHtml(input.value)}”</li>`;
      input.removeAttribute('aria-activedescendant');
      return;
    }

    let html = '';
    let lastGroup = null;
    results.forEach((c, i) => {
      if (c.group !== lastGroup && !terms.length) {
        html += `<li class="command-group" role="presentation">${escapeHtml(c.group)}</li>`;
        lastGroup = c.group;
      }
      html += `<li class="command-item" role="option" id="cmd-${i}" data-index="${i}" aria-selected="${i === active}">
        ${icon(c.icon || 'arrow-right')}<span>${escapeHtml(c.label)}</span>
        ${c.hint ? `<span class="command-item-hint">${escapeHtml(c.hint)}</span>` : ''}
      </li>`;
    });
    list.innerHTML = html;
    input.setAttribute('aria-activedescendant', `cmd-${active}`);
  }

  function setActive(i) {
    active = (i + results.length) % results.length;
    list.querySelectorAll('.command-item').forEach((el) => {
      el.setAttribute('aria-selected', String(Number(el.dataset.index) === active));
    });
    input.setAttribute('aria-activedescendant', `cmd-${active}`);
    const el = list.querySelector(`[data-index="${active}"]`);
    if (el) el.scrollIntoView({ block: 'nearest' });
  }

  function run(i) {
    const command = results[i];
    if (!command) return;
    closeDialog(dialog);
    // Let the dialog close (and focus return) before running.
    requestAnimationFrame(() => command.run());
  }

  function open() {
    input.value = '';
    active = 0;
    render();
    openDialog(dialog);
    input.focus();
  }

  input.addEventListener('input', () => {
    active = 0;
    render();
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (results.length) setActive(active + 1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (results.length) setActive(active - 1);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(active);
    }
  });

  list.addEventListener('click', (e) => {
    const item = e.target.closest('.command-item');
    if (item) run(Number(item.dataset.index));
  });
  list.addEventListener('mousemove', (e) => {
    const item = e.target.closest('.command-item');
    if (item && Number(item.dataset.index) !== active) setActive(Number(item.dataset.index));
  });

  document.addEventListener('keydown', (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (dialog.open) closeDialog(dialog);
      else open();
    }
  });

  document.getElementById('command-trigger')?.addEventListener('click', open);
  document.querySelectorAll('[data-command-open]').forEach((el) => el.addEventListener('click', open));

  return { open };
}
