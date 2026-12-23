'use strict';

function adminText(value) {
  const span = document.createElement('span');
  span.textContent = value ?? '';
  return span.innerHTML.replaceAll('"', '&quot;').replaceAll("'", '&#39;');
}

function confirmAdminPassword(action = "") {
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'border-0 rounded p-4 shadow';
    dialog.innerHTML = `
      <form method="dialog">
        <p class="mb-2" hidden></p>
        <label for="adminConfirmation" class="form-label">Potvrdite administratorsku lozinku</label>
        <input id="adminConfirmation" type="password" autocomplete="current-password"
               class="form-control mb-3" autofocus required />
        <div class="d-flex justify-content-end gap-2">
          <button value="ok" class="btn btn-primary">Potvrdi</button>
          <button value="cancel" formnovalidate class="btn btn-outline-secondary">Otkaži</button>
        </div>
      </form>`;
    const description = dialog.querySelector('p');
    description.textContent = action;
    description.hidden = !action;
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

async function confirmedMailFetch(url, options) {
  const target = new URL(url, location.href);
  if (target.origin !== location.origin || !target.pathname.startsWith('/api/') ||
      !['POST', 'PUT'].includes(options.method)) throw new Error('Neispravno odredište.');
  const multipart = options.body instanceof FormData;
  const body = multipart ? options.body : JSON.parse(options.body);
  const action = options.method === 'PUT' ? 'Izmjena podataka firme'
    : target.pathname.endsWith('/save-template') ? 'Čuvanje novog šablona'
    : target.pathname.endsWith('/export-csv') ? 'Izvoz svih marketinških kontakata'
    : target.pathname.endsWith('/insert-companies') ? 'Uvoz novih kontakata'
    : target.pathname.endsWith('/update-emails') ? 'Grupna izmjena email adresa'
    : multipart ? (body.get('testMode') === 'true' ? 'Probna poruka prvom primaocu' : 'Slanje kampanje iz liste')
    : target.pathname.endsWith('/launch-campaign') ? 'Slanje kampanje za izbor od ' + body.pibs.length + ' firmi'
    : target.pathname.endsWith('/retry-failed') ? 'Ponovno slanje neuspješnih poruka'
    : target.pathname.endsWith('/broadcast') ? 'Masovno slanje korisnicima'
    : target.pathname.includes('/subscription/notify/') ? 'Slanje obavještenja o pretplati'
    : 'Probna poruka za ' + body.email;
  const currentPassword = await confirmAdminPassword(action);
  if (!currentPassword) throw new Error('Radnja je otkazana.');
  if (multipart) body.set('currentPassword', currentPassword);
  else body.currentPassword = currentPassword;
  try {
    const response = await fetch(target, { ...options, credentials: 'same-origin', redirect: 'error',
      body: multipart ? body : JSON.stringify(body) });
    if (!response.ok) {
      const result = await response.json().catch(() => ({}));
      throw new Error(result.error || result.message || 'Zahtjev nije uspio.');
    }
    return response;
  } finally {
    if (multipart) body.delete('currentPassword');
    else delete body.currentPassword;
  }
}
