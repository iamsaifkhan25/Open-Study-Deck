/* Positions popover menus under their trigger and adds arrow-key navigation.
   Works with popovertarget buttons and with showMenu(menu, anchor). */

const anchors = new WeakMap();
let resizeBound = false;

function place(menu, anchor) {
  const r = anchor.getBoundingClientRect();
  const width = menu.offsetWidth;
  const height = menu.offsetHeight;
  const gap = 6;
  let left = r.right - width;
  if (left < 8) left = Math.min(r.left, window.innerWidth - width - 8);
  let top = r.bottom + gap;
  if (top + height > window.innerHeight - 8 && r.top - gap - height > 8) top = r.top - gap - height;
  menu.style.position = 'fixed';
  menu.style.left = `${Math.max(8, left)}px`;
  menu.style.top = `${Math.max(8, top)}px`;
}

function items(menu) {
  return Array.from(menu.querySelectorAll('.menu-item:not(:disabled):not([hidden])'));
}

export function showMenu(menu, anchor) {
  anchors.set(menu, anchor);
  if (menu.matches(':popover-open')) menu.hidePopover();
  menu.showPopover();
}

export function initMenus(root = document) {
  root.querySelectorAll('.menu[popover]').forEach((menu) => {
    if (menu.dataset.menuReady) return;
    menu.dataset.menuReady = '1';

    menu.addEventListener('toggle', (event) => {
      const anchor = anchors.get(menu) || document.querySelector(`[popovertarget="${menu.id}"]`);
      if (anchor) anchor.setAttribute('aria-expanded', String(event.newState === 'open'));
      if (event.newState === 'open') {
        if (anchor) place(menu, anchor);
        const first = menu.querySelector('.menu-item[aria-checked="true"]') || items(menu)[0];
        first?.focus({ preventScroll: true });
      } else {
        anchors.delete(menu);
      }
    });

    menu.addEventListener('keydown', (e) => {
      const list = items(menu);
      const i = list.indexOf(document.activeElement);
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        list[(i + 1) % list.length]?.focus();
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        list[(i - 1 + list.length) % list.length]?.focus();
      } else if (e.key === 'Home') {
        e.preventDefault();
        list[0]?.focus();
      } else if (e.key === 'End') {
        e.preventDefault();
        list[list.length - 1]?.focus();
      } else if (e.key === 'Tab') {
        menu.hidePopover();
      }
    });

    // Picking an item closes the menu and returns focus to the trigger.
    menu.addEventListener('click', (e) => {
      if (!e.target.closest('.menu-item')) return;
      const anchor = anchors.get(menu) || document.querySelector(`[popovertarget="${menu.id}"]`);
      menu.hidePopover();
      anchor?.focus?.({ preventScroll: true });
    });
  });

  if (resizeBound) return;
  resizeBound = true;
  window.addEventListener('resize', () => {
    document.querySelectorAll('.menu[popover]').forEach((m) => {
      if (m.matches(':popover-open')) m.hidePopover();
    });
  });
}
