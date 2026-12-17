/* Toast notifications with optional action button. */
import { icon } from './dom.js';

const ICONS = { success: 'check-circle', error: 'x-circle', warning: 'alert', info: 'info' };
const MAX_VISIBLE = 3;

function container() {
  let el = document.getElementById('toast-container');
  if (!el) {
    el = document.createElement('div');
    el.id = 'toast-container';
    el.className = 'toast-container';
    el.setAttribute('aria-live', 'polite');
    document.body.appendChild(el);
  }
  return el;
}

function dismiss(toast) {
  if (!toast.isConnected || toast.classList.contains('is-leaving')) return;
  toast.classList.add('is-leaving');
  const remove = () => toast.remove();
  toast.addEventListener('animationend', remove, { once: true });
  setTimeout(remove, 400);
}

/**
 * showToast('Saved', 'success', 4000, { action: { label: 'Undo', onClick } })
 * Errors get role="alert" so screen readers announce them immediately.
 */
export function showToast(message, type = 'info', duration = 4000, options = {}) {
  const root = container();
  const toast = document.createElement('div');
  toast.className = `toast toast-${type}`;
  toast.setAttribute('role', type === 'error' ? 'alert' : 'status');

  const iconWrap = document.createElement('span');
  iconWrap.className = 'toast-icon';
  iconWrap.innerHTML = icon(ICONS[type] || 'info');

  const content = document.createElement('div');
  content.className = 'toast-content';
  content.textContent = message;

  toast.append(iconWrap, content);

  if (options.action && options.action.label) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn btn-ghost btn-sm toast-action';
    btn.textContent = options.action.label;
    btn.addEventListener('click', () => {
      try {
        options.action.onClick();
      } finally {
        dismiss(toast);
      }
    });
    toast.append(btn);
  }

  root.appendChild(toast);
  const visible = Array.from(root.children).filter((t) => !t.classList.contains('is-leaving'));
  if (visible.length > MAX_VISIBLE) dismiss(visible[0]);

  let timer = setTimeout(() => dismiss(toast), duration);
  toast.addEventListener('pointerenter', () => clearTimeout(timer));
  toast.addEventListener('pointerleave', () => {
    timer = setTimeout(() => dismiss(toast), 1500);
  });
  return toast;
}
