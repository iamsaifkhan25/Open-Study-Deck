/* Native <dialog> helpers: open/close by id, light-dismiss on backdrop,
   declarative [data-open-dialog="id"] / [data-close-dialog] triggers. */

const openers = new WeakMap();

export function openDialog(id, opener = document.activeElement) {
  const dialog = typeof id === 'string' ? document.getElementById(id) : id;
  if (!dialog || dialog.open) return dialog;
  openers.set(dialog, opener);
  dialog.showModal();
  dialog.dispatchEvent(new CustomEvent('dialog:open'));
  return dialog;
}

export function closeDialog(id) {
  const dialog = typeof id === 'string' ? document.getElementById(id) : id;
  if (dialog && dialog.open) dialog.close();
}

export function initDialogs() {
  document.addEventListener('click', (event) => {
    const openTrigger = event.target.closest('[data-open-dialog]');
    if (openTrigger) {
      event.preventDefault();
      openDialog(openTrigger.dataset.openDialog, openTrigger);
      return;
    }
    const closeTrigger = event.target.closest('[data-close-dialog]');
    if (closeTrigger) {
      closeDialog(closeTrigger.closest('dialog'));
    }
  });

  document.querySelectorAll('dialog').forEach((dialog) => {
    // Close when the backdrop (the dialog element itself) is clicked.
    dialog.addEventListener('mousedown', (event) => {
      if (event.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      const inside = event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom;
      if (!inside) dialog.close();
    });
    dialog.addEventListener('close', () => {
      const opener = openers.get(dialog);
      if (opener && typeof opener.focus === 'function' && opener.isConnected) opener.focus();
      dialog.dispatchEvent(new CustomEvent('dialog:close'));
    });
  });
}
