'use strict';

function adminText(value) {
  const span = document.createElement('span');
  span.textContent = value ?? '';
  return span.innerHTML;
}

function confirmAdminPassword() {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'border-0 rounded p-4 shadow';
    dialog.innerHTML = `
      <form method="dialog">
        <label for="adminConfirmation" class="form-label">Potvrdite administratorsku lozinku</label>
        <input id="adminConfirmation" type="password" autocomplete="current-password"
               class="form-control mb-3" autofocus required />
        <div class="d-flex justify-content-end gap-2">
          <button value="ok" class="btn btn-primary">Potvrdi</button>
          <button value="cancel" formnovalidate class="btn btn-outline-secondary">Otkaži</button>
        </div>
      </form>`;
    const input = dialog.querySelector('input');
    dialog.addEventListener('close', () => {
      const value = dialog.returnValue === 'ok' ? input.value : null;
      input.value = '';
      dialog.remove();
      resolve(value);
    }, { once: true });
    document.body.appendChild(dialog);
    dialog.showModal();
  });
}
