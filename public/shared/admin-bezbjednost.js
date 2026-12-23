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

  async function load() {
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
      refresh.disabled = false;
    }
  }

  refresh.addEventListener('click', load);
  filter.addEventListener('change', render);
  load();
})();
