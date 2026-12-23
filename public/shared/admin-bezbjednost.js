'use strict';

(() => {
  const body = document.getElementById('securityEvents');
  const status = document.getElementById('securityStatus');
  const refresh = document.getElementById('securityRefresh');
  const filter = document.getElementById('securityFilter');
  const when = new Intl.DateTimeFormat('sr-Latn-ME', {
    timeZone: 'Europe/Podgorica', dateStyle: 'medium', timeStyle: 'medium',
  });
  const outcomes = { ok: 'Uspješno', denied: 'Odbijeno', failed: 'Greška', aborted: 'Prekinuto' };
  const alerts = { none: '—', accepted: 'SMTP prihvatio', failed: 'Slanje nije uspjelo',
    pending: 'Čeka potvrdu', unconfigured: 'SMTP nije podešen', busy: 'Red je pun' };
  const missed = row => ['failed', 'unconfigured', 'busy'].includes(row.alert);
  let rows = [];

  function render() {
    body.replaceChildren();
    for (const row of rows) {
      if (filter.value === 'denied' && row.outcome === 'ok') continue;
      if (filter.value === 'alerts' && row.alert === 'none') continue;
      if (filter.value === 'missed' && !missed(row)) continue;
      const tr = body.insertRow();
      tr.insertCell().textContent = when.format(new Date(row.time));
      const activity = tr.insertCell();
      activity.textContent = row.label;
      const detail = [row.target && 'Za ID ' + row.target, row.role,
        row.campaign && 'Kampanja ' + row.campaign, row.count && 'Primalaca ' + row.count]
        .filter(Boolean).join(' · ');
      if (detail) {
        const note = document.createElement('div');
        note.className = 'small text-body-secondary';
        note.textContent = detail;
        activity.append(note);
      }
      tr.insertCell().textContent = row.actor ? 'ID ' + row.actor : '—';
      tr.insertCell().textContent = row.ip || '—';
      const badge = document.createElement('span');
      badge.className = 'badge text-bg-' + (row.outcome === 'ok' ? 'success' : 'danger');
      badge.textContent = outcomes[row.outcome] || 'Nepoznato';
      tr.insertCell().append(badge);
      const alert = tr.insertCell();
      if (missed(row)) alert.className = 'text-danger fw-semibold';
      alert.textContent = alerts[row.alert] || '—';
    }
    if (!body.rows.length) {
      const cell = body.insertRow().insertCell();
      cell.colSpan = 6;
      cell.className = 'text-center text-body-secondary py-4';
      cell.textContent = 'Nema aktivnosti za ovaj prikaz.';
    }
  }

  const sessions = document.getElementById('ownerSessions');
  const notice = document.getElementById('sessionStatus');

  async function revoke(id, button) {
    button.disabled = true;
    try {
      const currentPassword = await confirmAdminPassword('Prekini izabranu prijavu');
      if (!currentPassword) return;
      const response = await fetch('/api/admin/security/sessions/revoke', {
        method: 'POST', credentials: 'same-origin', redirect: 'error',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, currentPassword }),
      });
      if (!response.ok) {
        notice.textContent = response.status === 403 ? 'Provjeri lozinku.' : 'Prekid nije potvrđen. Osvježi pregled.';
        return;
      }
      await load();
    } catch {
      notice.textContent = 'Prekid nije potvrđen. Osvježi pregled.';
    } finally { button.disabled = false; }
  }

  async function loadSessions() {
    sessions.replaceChildren();
    try {
      const response = await fetch('/api/admin/security/sessions', { cache: 'no-store', redirect: 'error' });
      if (!response.ok) throw new Error();
      for (const entry of (await response.json()).sessions) {
        const tr = sessions.insertRow();
        tr.insertCell().textContent = when.format(entry.started);
        tr.insertCell().textContent = when.format(entry.last);
        const device = tr.insertCell();
        device.className = 'text-break small';
        device.textContent = entry.host + ' · ' + entry.device;
        tr.insertCell().textContent = entry.ip;
        const cell = tr.insertCell();
        if (entry.current) cell.textContent = 'Ova prijava';
        else {
          const button = document.createElement('button');
          button.type = 'button';
          button.className = 'btn btn-outline-danger btn-sm';
          button.textContent = 'Prekini prijavu';
          button.addEventListener('click', () => revoke(entry.id, button));
          cell.append(button);
        }
      }
      notice.textContent = 'Prekid druge prijave važi od njenog sljedećeg zahtjeva. Ova prijava ostaje aktivna.';
    } catch { notice.textContent = 'Pregled prijava trenutno nije dostupan.'; }
  }

  async function load() {
    const loading = loadSessions();
    refresh.disabled = true;
    try {
      const response = await fetch('/api/admin/security', {
        credentials: 'same-origin', cache: 'no-store', redirect: 'error',
      });
      if (!response.ok) throw new Error();
      const result = await response.json();
      rows = result.events;
      const warnings = [];
      if (!result.configured) warnings.push('Slanje upozorenja nije podešeno.');
      if (rows.some(missed)) warnings.push('U evidenciji ima neposlatih upozorenja.');
      if (result.incomplete) warnings.push('Dio evidencije nije dostupan.');
      status.className = 'alert ' + (warnings.length ? 'alert-warning' : 'alert-info');
      status.textContent = warnings.join(' ') || 'Slanje upozorenja je podešeno. Ishod slanja vidiš uz svaku aktivnost.';
      render();
    } catch {
      rows = [];
      body.replaceChildren();
      status.className = 'alert alert-danger';
      status.textContent = 'Evidencija nije dostupna. Provjeri prijavu i pokušaj ponovo.';
    } finally {
      await loading;
      refresh.disabled = false;
    }
  }

  refresh.addEventListener('click', load);
  filter.addEventListener('change', render);
  load();
})();
