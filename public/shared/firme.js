/**
 * JavaScript modul za upravljanje firmama
 * Sadrži funkcionalnosti za pregled, dodavanje, uređivanje i brisanje firmi
 */

// =============================================================================
// GLOBALNE PROMENLJIVE
// =============================================================================

let allFirms = [];
let filteredFirms = [];
let currentFilter = 'all';
let currentPib = null;
let currentFirmId = null;
let originalStatus = null;

// =============================================================================
// INICIJALIZACIJA
// =============================================================================

document.addEventListener('DOMContentLoaded', function () {
  const currentPage = getCurrentPage();

  switch (currentPage) {
    case 'firme':
      loadFirms();
      setupEventListeners();

      // Čitaj search parametar iz URL-a i postavi ga u search input
      const urlParams = new URLSearchParams(window.location.search);
      const searchQuery = urlParams.get('search');
      if (searchQuery) {
        const searchInput = document.getElementById('searchInput');
        if (searchInput) {
          searchInput.value = searchQuery;
          // Pokreni filter da se primeni search
          setTimeout(() => filterFirms(), 100);
        }
      }

      // Čitaj filter parametar iz URL-a i postavi odgovarajući tab
      const filterQuery = urlParams.get('filter');
      if (filterQuery) {
        // Aktiviraj odgovarajući tab
        const tabs = document.querySelectorAll('.tab-btn');
        tabs.forEach(tab => tab.classList.remove('active'));

        const targetTab = document.querySelector(
          `[data-filter="${filterQuery}"]`
        );
        if (targetTab) {
          targetTab.classList.add('active');
          currentFilter = filterQuery;
          // Pokreni filter kada se firme učitaju
          setTimeout(() => filterFirms(), 200);
        }
      }
      break;
    case 'dodaj-firmu':
      initAddFirmPage();
      break;
    case 'edit-firmu':
      initEditFirmPage();
      break;
  }
});

function getCurrentPage() {
  const path = window.location.pathname;
  if (path.includes('firme.html')) return 'firme';
  if (path.includes('dodaj-firmu.html')) return 'dodaj-firmu';
  if (path.includes('edit-firmu.html')) return 'edit-firmu';
  return null;
}

// =============================================================================
// FIRME PAGE (firme.html)
// =============================================================================

function setupEventListeners() {
  // Search funkcionalnost
  const searchInput = document.getElementById('searchInput');
  if (searchInput) {
    searchInput.addEventListener('input', function (e) {
      filterFirms();
    });
  }

  // Tab filtering
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', function () {
      document
        .querySelectorAll('.tab-btn')
        .forEach(b => b.classList.remove('active'));
      this.classList.add('active');
      currentFilter = this.dataset.filter;
      filterFirms();
    });
  });
}

async function loadFirms() {
  try {
    const loadingSpinner = document.querySelector('.loading-spinner');
    if (loadingSpinner) {
      loadingSpinner.style.display = 'block';
    }

    const response = await fetch('/api/firme', {
      credentials: 'include',
    });
    const data = await response.json();

    allFirms = data.firme || [];
    updateCounts();
    filterFirms();
  } catch (error) {
    console.error('Greška pri učitavanju firmi:', error);
    const container = document.getElementById('firmsContainer');
    if (container) {
      container.innerHTML =
        '<div class="alert alert-danger">Greška pri učitavanju firmi</div>';
    }
  } finally {
    const loadingSpinner = document.querySelector('.loading-spinner');
    if (loadingSpinner) {
      loadingSpinner.style.display = 'none';
    }
  }
}

function updateCounts() {
  const activeFirms = allFirms.filter(f => f.status === 'aktivan');
  const zeroFirms = allFirms.filter(f => f.status === 'nula');

  const totalCount = document.getElementById('totalCount');
  const activeCount = document.getElementById('activeCount');
  const zeroCount = document.getElementById('zeroCount');

  if (totalCount) totalCount.textContent = allFirms.length;
  if (activeCount) activeCount.textContent = activeFirms.length;
  if (zeroCount) zeroCount.textContent = zeroFirms.length;
}

function filterFirms() {
  const searchInput = document.getElementById('searchInput');
  const searchTerm = searchInput ? searchInput.value.toLowerCase() : '';

  // Filter by status
  let firms = allFirms;
  if (currentFilter === 'active') {
    firms = allFirms.filter(f => f.status === 'aktivan');
  } else if (currentFilter === 'zero') {
    firms = allFirms.filter(f => f.status === 'nula');
  }

  // Filter by search term
  if (searchTerm) {
    firms = firms.filter(
      firm =>
        String(firm.naziv || '').toLowerCase().includes(searchTerm) ||
        String(firm.pib || '').includes(searchTerm) ||
        String(firm.adresa || '').toLowerCase().includes(searchTerm) ||
        String(firm.pdvBroj || '').toLowerCase().includes(searchTerm)
    );
  }

  filteredFirms = firms;
  renderFirms();
}

function renderFirms() {
  const container = document.getElementById('firmsContainer');
  const noResults = document.querySelector('.no-results');

  if (!container) return;

  if (filteredFirms.length === 0) {
    container.innerHTML = '';
    if (noResults) noResults.classList.remove('d-none');
    return;
  }

  if (noResults) noResults.classList.add('d-none');

  const firmsHtml = filteredFirms.map(firm => renderFirmRow(firm)).join('');

  container.innerHTML = firmsHtml;

  // Add event listeners directly to each delete button
  const deleteButtons = document.querySelectorAll('.delete-btn');
  deleteButtons.forEach(btn => {
    btn.addEventListener('click', function (e) {
      e.preventDefault();
      e.stopPropagation();

      const pib = this.getAttribute('data-pib');
      const naziv = this.getAttribute('data-naziv');

      if (pib && naziv) {
        deleteFirm(pib, naziv);
      }
    });
  });
}

function renderFirmRow(firm) {
  const statusClass = firm.status === 'aktivan' ? 'active' : 'zero';
  const statusLabel = firm.status === 'aktivan' ? 'Aktivna' : 'Na nuli';
  const safePib = escapeHtml(firm.pib || '-');
  const safeName = escapeHtml(firm.naziv || 'Bez naziva');
  const safeAddress = escapeHtml(firm.adresa || '-');
  const safePdv = escapeHtml(firm.pdvBroj || '-');
  const safeDirector = escapeHtml(firm.direktor_ime_prezime || '-');
  const safeDirectorJmbg = firm.direktor_jmbg
    ? `<small class="client-muted">${escapeHtml(firm.direktor_jmbg)}</small>`
    : '';

  return `
    <tr class="client-row" onclick="viewFirmaDetalji(${SummaDisplay.number(firm.id)})">
      <td class="client-name">
        <strong>${safeName}</strong>
      </td>
      <td>
        <strong>${safePib}</strong>
        <div class="client-muted">PDV: ${safePdv}</div>
      </td>
      <td>${safeAddress}</td>
      <td>
        <strong>${safeDirector}</strong>
        ${safeDirectorJmbg}
      </td>
      <td>
        <span class="status-pill ${SummaDisplay.text(statusClass)}">
          <i class="fas fa-circle"></i>${SummaDisplay.text(statusLabel)}
        </span>
      </td>
      <td onclick="event.stopPropagation();">
        <div class="dropdown">
          <button
            class="action-button dropdown-toggle"
            type="button"
            data-bs-toggle="dropdown"
            aria-expanded="false"
            title="Akcije"
          >
            <i class="fas fa-ellipsis"></i>
          </button>
          <ul class="dropdown-menu dropdown-menu-end">
            <li>
              <button class="dropdown-item" type="button" onclick="viewFirmaDetalji(${SummaDisplay.number(firm.id)})">
                <i class="fas fa-briefcase me-2"></i>Otvori workspace
              </button>
            </li>
            <li>
              <button class="dropdown-item" type="button" onclick="editFirm('${SummaDisplay.argument(firm.pib || '')}')">
                <i class="fas fa-pen me-2"></i>Uredi
              </button>
            </li>
            <li><hr class="dropdown-divider"></li>
            <li>
              <button
                class="dropdown-item text-danger delete-btn"
                type="button"
                data-pib="${escapeAttribute(firm.pib || '')}"
                data-naziv="${escapeAttribute(firm.naziv || '')}"
              >
                <i class="fas fa-trash me-2"></i>Obriši firmu
              </button>
            </li>
          </ul>
        </div>
      </td>
    </tr>
  `;
}

// Edit firma function
function editFirm(pib) {
  window.location.href = `/shared/edit-firmu.html?pib=${pib}`;
}

// Delete firma function
async function deleteFirm(pib, naziv) {
  if (!confirm(`Da li ste sigurni da želite da obrišete firmu "${naziv}"?`)) {
    return;
  }

  try {
    console.log('Šalje DELETE zahtev za PIB:', pib);

    // Pokušaj prvo sa DELETE metodom
    let response = await fetch(`/api/firme/${pib}`, {
      method: 'DELETE',
      credentials: 'include', // Dodao credentials za sesiju
    });

    // Ako DELETE ne radi (405), pokušaj sa POST fallback
    if (response.status === 405) {
      console.log('DELETE metoda nije podržana, koristim POST fallback');
      response = await fetch(`/api/firme/${pib}/delete`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include', // Dodao credentials za sesiju
      });
    }

    const result = await response.json();
    console.log('Response:', { status: response.status, result });

    if (response.ok) {
      // Remove firm from local array
      allFirms = allFirms.filter(f => f.pib !== pib);
      updateCounts();
      filterFirms();

      // Show success message
      alert(`Firma "${naziv}" je uspešno obrisana!`);
    } else {
      alert(result.message || 'Greška pri brisanju firme');
    }
  } catch (error) {
    console.error('Error deleting firm:', error);
    alert('Greška pri komunikaciji sa serverom');
  }
}

// =============================================================================
// ADD FIRM PAGE (dodaj-firmu.html)
// =============================================================================

function initAddFirmPage() {
  setupStatusSelection();
  setupIrmsLookup();
  setupFormSubmit();
  
  // Automatski selektuj status iz URL-a ili podrazumevani "aktivan"
  const urlParams = new URLSearchParams(window.location.search);
  const statusParam = urlParams.get('status');
  
  if (statusParam) {
    // Ako je status u URL-u, selektuj ga
    selectStatus(statusParam);
  } else {
    // Default status je "aktivan"
    selectStatus("aktivan");
  }
}

// Funkcija za selektovanje statusa firme
function selectStatus(status) {
  const statusCards = document.querySelectorAll('.status-card');
  const statusInput = document.getElementById('status');
  
  if (!statusCards.length || !statusInput) return;
  
  // Ukloni selected klasu sa svih kartica
  statusCards.forEach(card => card.classList.remove('selected'));
  
  // Pronađi karticu sa odgovarajućim statusom
  const targetCard = Array.from(statusCards).find(card => card.dataset.status === status);
  
  // Ako je pronađena kartica, selektuj je
  if (targetCard) {
    targetCard.classList.add('selected');
    statusInput.value = status;
    console.log(`Status firme postavljen na: ${status}`);
  } else {
    // Ako nije pronađena kartica, selektuj prvu (aktivan)
    statusCards[0].classList.add('selected');
    statusInput.value = statusCards[0].dataset.status;
    console.log(`Status firme postavljen na default: ${statusCards[0].dataset.status}`);
  }
}

function setupStatusSelection() {
  const statusCards = document.querySelectorAll('.status-card');
  const statusInput = document.getElementById('status');

  if (!statusCards.length || !statusInput) return;

  statusCards.forEach(card => {
    card.addEventListener('click', function () {
      // Remove selected class from all cards
      statusCards.forEach(c => c.classList.remove('selected'));

      // Add selected class to clicked card
      this.classList.add('selected');

      // Set hidden input value
      statusInput.value = this.dataset.status;
      console.log(`Status firme promenjen na: ${this.dataset.status}`);
    });
  });
  
  // Automatski postavi "aktivan" status ako nijedan nije izabran
  if (!statusInput.value) {
    const aktivanCard = Array.from(statusCards).find(card => card.dataset.status === 'aktivan');
    if (aktivanCard) {
      aktivanCard.classList.add('selected');
      statusInput.value = 'aktivan';
      console.log('Status firme automatski postavljen na: aktivan');
    }
  }
}

// Pomoćna funkcija za selektovanje statusa firme
function selectStatus(status) {
  const statusCards = document.querySelectorAll('.status-card');
  const statusInput = document.getElementById('status');
  
  if (!statusCards.length || !statusInput) return;
  
  // Resetuj sve selekcije
  statusCards.forEach(card => card.classList.remove('selected'));
  
  // Nađi karticu sa traženim statusom
  const targetCard = Array.from(statusCards).find(card => card.dataset.status === status);
  
  if (targetCard) {
    // Selektuj odgovarajuću karticu
    targetCard.classList.add('selected');
    // Postavi hidden input value
    statusInput.value = status;
    console.log(`Status firme postavljen na: ${status}`);
  } else {
    // Ako nije pronađen traženi status, podrazumevano uzmi prvi
    statusCards[0].classList.add('selected');
    statusInput.value = statusCards[0].dataset.status;
    console.log(`Status firme postavljen na default: ${statusCards[0].dataset.status}`);
  }
}

function setupFormSubmit() {
  const form = document.getElementById('firmForm');
  if (!form) return;

  form.addEventListener('submit', async function (e) {
    e.preventDefault();

    const formData = new FormData(form);
    const data = {
      naziv: formData.get('naziv'),
      pib: formData.get('pib'),
      adresa: formData.get('adresa'),
      grad: formData.get('grad'),
      pdvBroj: formData.get('pdvBroj'),
      ziro_racun: formData.get('ziroRacun'),
      telefon: formData.get('telefon'),
      email: formData.get('email'),
      direktor_ime_prezime: formData.get('direktorImePrezime'),
      direktor_jmbg: formData.get('direktorJmbg'),
      status: formData.get('status'),
    };

    // Validation
    if (!data.status) {
      showError('Molimo izaberite status firme');
      return;
    }

    try {
      // Koristi uvek isti endpoint za dodavanje firmi, bez obzira na status
      const endpoint = '/api/firme';

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include', // Dodao credentials za sesiju
        body: JSON.stringify(data),
      });

      const result = await response.json();

      if (response.ok) {
        showSuccess(`Firma "${data.naziv}" je uspešno dodana!`);
        form.reset();
        document
          .querySelectorAll('.status-card')
          .forEach(c => c.classList.remove('selected'));

        // Redirect to firms list after 2 seconds
        setTimeout(() => {
          // Detekcija domena za ispravni redirect
          const host = window.location.hostname;
          const urlParams = new URLSearchParams(window.location.search);
          const domain = urlParams.get('domain');
          const isMojradnik = host.includes('mojradnik.me') || domain === 'mojradnik';
          
          if (isMojradnik) {
            window.location.href = '/mojradnik/dashboard.html';
          } else {
            window.location.href = '/shared/firme.html';
          }
        }, 2000);
      } else {
        console.error('Server error:', result);
        showError(result.message || `Greška pri dodavanju firme (${response.status}): ${JSON.stringify(result)}`);
      }
    } catch (error) {
      console.error('Error:', error);
      showError(`Greška pri komunikaciji sa serverom: ${error.message}`);
    }
  });
}

// =============================================================================
// EDIT FIRM PAGE (edit-firmu.html)
// =============================================================================

function initEditFirmPage() {
  console.log('initEditFirmPage pozvana');
  const urlParams = new URLSearchParams(window.location.search);
  currentPib = urlParams.get('pib');
  currentFirmId = urlParams.get('id') || urlParams.get('firmaId');
  console.log('PIB iz URL-a:', currentPib);
  console.log('ID iz URL-a:', currentFirmId);

  if (!currentPib && !currentFirmId) {
    console.error('PIB ili ID firme nije specificiran u URL-u');
    showError('PIB ili ID firme nije specificiran');
    return;
  }

  loadFirmData();
  setupStatusSelection();
  setupIrmsLookup();
  setupEditFormSubmit();
}

function setupIrmsLookup() {
  const lookupBtn = document.getElementById('irmsLookupBtn');
  const pibInput = document.getElementById('pib');

  if (!lookupBtn || !pibInput) return;

  lookupBtn.addEventListener('click', function () {
    lookupIrmsCompany();
  });

  pibInput.addEventListener('keydown', function (event) {
    if (event.key === 'Enter' && document.getElementById('irmsLookupBtn')) {
      event.preventDefault();
      lookupIrmsCompany();
    }
  });
}

async function lookupIrmsCompany() {
  const pibInput = document.getElementById('pib');
  const lookupBtn = document.getElementById('irmsLookupBtn');
  const statusEl = document.getElementById('irmsLookupStatus');
  const pib = String(pibInput?.value || '').trim();

  if (!/^\d{8}$/.test(pib)) {
    setIrmsStatus('PIB mora imati tačno 8 cifara.', 'error');
    return;
  }

  setIrmsStatus('Pretražujem IRMS registar...', 'loading');
  if (lookupBtn) lookupBtn.disabled = true;

  try {
    const extensionResult = await lookupIrmsThroughBrowser(pib).catch(error => {
      if (error?.message === 'IRMS_EXTENSION_NOT_AVAILABLE') return null;
      throw error;
    });

    if (extensionResult) {
      fillFirmFormFromIrms(extensionResult);
      setIrmsStatus('Podaci su povučeni iz IRMS registra.', 'success');
      return;
    }

    const response = await fetch('/api/irms/search', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      credentials: 'include',
      body: JSON.stringify({ pib }),
    });

    const result = await response.json();

    if (!response.ok) {
      setIrmsStatus(result.message || 'Podaci nisu pronađeni u IRMS-u.', 'error');
      return;
    }

    fillFirmFormFromIrms(result.data || {});
    setIrmsStatus('Podaci su povučeni iz IRMS registra.', 'success');
  } catch (error) {
    console.error('IRMS lookup error:', error);
    setIrmsStatus('Greška pri komunikaciji sa IRMS servisom.', 'error');
  } finally {
    if (lookupBtn) lookupBtn.disabled = false;
  }
}

function lookupIrmsThroughBrowser(pib) {
  const requestId = `irms-${Date.now()}-${Math.random().toString(36).slice(2)}`;

  return new Promise((resolve, reject) => {
    let lookupStarted = false;
    const probeTimeout = window.setTimeout(
      () => finish(new Error('IRMS_EXTENSION_NOT_AVAILABLE')),
      500
    );
    const lookupTimeout = window.setTimeout(
      () => finish(new Error('IRMS pretraga je istekla. Pokušajte ponovo.')),
      60000
    );

    function cleanup() {
      window.clearTimeout(probeTimeout);
      window.clearTimeout(lookupTimeout);
      window.removeEventListener('message', onMessage);
    }

    function finish(error, data) {
      cleanup();
      if (error) reject(error);
      else resolve(data);
    }

    function onMessage(event) {
      if (event.source !== window || event.origin !== window.location.origin) return;

      if (event.data?.type === 'SUMMA_IRMS_EXTENSION_READY' && !lookupStarted) {
        lookupStarted = true;
        window.clearTimeout(probeTimeout);
        window.postMessage(
          { type: 'SUMMA_IRMS_LOOKUP', requestId, pib },
          window.location.origin
        );
        return;
      }

      if (event.data?.requestId !== requestId) return;
      if (event.data?.type === 'SUMMA_IRMS_RESULT' && event.data.data) {
        finish(null, event.data.data);
      } else if (event.data?.type === 'SUMMA_IRMS_ERROR') {
        finish(new Error(event.data.message || 'IRMS pretraga nije uspjela.'));
      }
    }

    window.addEventListener('message', onMessage);
    window.postMessage(
      { type: 'SUMMA_IRMS_EXTENSION_PROBE' },
      window.location.origin
    );
  });
}

function fillFirmFormFromIrms(company) {
  const firstDirector = Array.isArray(company.directors)
    ? company.directors.find(d => d.fullName) || company.directors[0]
    : null;

  const fields = {
    naziv: company.name || company.legalName || company.shortName,
    adresa: company.address,
    grad: company.city,
    telefon: company.phone,
    email: company.email,
    direktorImePrezime: firstDirector?.fullName,
  };

  Object.entries(fields).forEach(([fieldId, value]) => {
    const input = document.getElementById(fieldId);
    const cleanValue = String(value || '').trim();
    if (input && cleanValue) {
      input.value = cleanValue;
    }
  });
}

function setIrmsStatus(message, type) {
  const statusEl = document.getElementById('irmsLookupStatus');
  if (!statusEl) return;

  statusEl.textContent = message;
  statusEl.classList.remove(
    'irms-status-success',
    'irms-status-error',
    'irms-status-loading'
  );

  if (type) {
    statusEl.classList.add(`irms-status-${type}`);
  }
}

async function loadFirmData() {
  try {
    const firmEndpoint = currentPib
      ? `/api/firme/${encodeURIComponent(currentPib)}`
      : `/api/firme/id/${encodeURIComponent(currentFirmId)}`;

    console.log('Učitavam podatke firme:', {
      pib: currentPib,
      id: currentFirmId,
      endpoint: firmEndpoint,
    });

    const response = await fetch(firmEndpoint, {
      credentials: 'include',
    });

    if (response.status === 401) {
      // Korisnik nije ulogovan - preusmeri na početnu sa porukom
      alert('Niste ulogovani. Molimo prijavite se prvo.');
      window.location.href = '/';
      return;
    }

    if (!response.ok) {
      throw new Error('Firma nije pronađena');
    }

    const data = await response.json();
    console.log('Podaci primljeni:', data);

    // Backend vraća { firma: {...} }
    const firm = data.firma || data;
    console.log('Firma objekat:', firm);
    console.log('Telefon iz baze:', firm.telefon);
    console.log('Email iz baze:', firm.email);
    console.log('Grad iz baze:', firm.grad);

    currentPib = firm.pib || currentPib;
    currentFirmId = firm.id || currentFirmId;

    // Populate form
    const nazivInput = document.getElementById('naziv');
    const pibInput = document.getElementById('pib');
    const adresaInput = document.getElementById('adresa');
    const gradInput = document.getElementById('grad');
    const pdvBrojInput = document.getElementById('pdvBroj');
    const ziroRacunInput = document.getElementById('ziroRacun');
    const telefonInput = document.getElementById('telefon');
    const emailInput = document.getElementById('email');
    const direktorImeInput = document.getElementById('direktorImePrezime');
    const direktorJmbgInput = document.getElementById('direktorJmbg');
    const statusInput = document.getElementById('status');

    if (nazivInput) nazivInput.value = firm.naziv || '';
    if (pibInput) pibInput.value = firm.pib || '';
    if (adresaInput) adresaInput.value = firm.adresa || '';
    if (gradInput) gradInput.value = firm.grad || '';
    if (pdvBrojInput) pdvBrojInput.value = firm.pdvBroj || '';
    if (ziroRacunInput) ziroRacunInput.value = firm.ziro_racun || '';
    if (telefonInput) telefonInput.value = firm.telefon || '';
    if (emailInput) emailInput.value = firm.email || '';
    if (direktorImeInput)
      direktorImeInput.value = firm.direktor_ime_prezime || '';
    if (direktorJmbgInput) direktorJmbgInput.value = firm.direktor_jmbg || '';

    // Set status
    originalStatus = firm.status;
    if (statusInput) statusInput.value = firm.status;

    // Select appropriate status card
    const statusCard = document.querySelector(`[data-status="${firm.status}"]`);
    if (statusCard) {
      statusCard.classList.add('selected');
    }

    // Show form, hide loading
    const loadingMessage = document.getElementById('loadingMessage');
    const formContainer = document.getElementById('formContainer');

    if (loadingMessage) loadingMessage.style.display = 'none';
    if (formContainer) formContainer.style.display = 'block';
  } catch (error) {
    console.error('Error loading firm:', error);
    showError('Greška pri učitavanju podataka o firmi');

    const loadingMessage = document.getElementById('loadingMessage');
    if (loadingMessage) loadingMessage.style.display = 'none';
  }
}

function setupEditFormSubmit() {
  const form = document.getElementById('firmForm');
  if (!form) {
    console.error("Form 'firmForm' nije pronađen na stranici");
    return;
  }

  console.log('Form za edit je pronađen i setup je završen');

  form.addEventListener('submit', async function (e) {
    e.preventDefault();
    console.log('Form submit event pokrennut');

    const formData = new FormData(form);
    const data = {
      naziv: formData.get('naziv'),
      pib: formData.get('pib'),
      adresa: formData.get('adresa'),
      grad: formData.get('grad'),
      pdvBroj: formData.get('pdvBroj'),
      ziro_racun: formData.get('ziroRacun'),
      telefon: formData.get('telefon'),
      email: formData.get('email'),
      direktor_ime_prezime: formData.get('direktorImePrezime'),
      direktor_jmbg: formData.get('direktorJmbg'),
      status: formData.get('status'),
    };

    console.log('Podaci iz forme:', data);

    if (!data.status) {
      showError('Molimo izaberite status firme');
      return;
    }

    try {
      console.log(`Šalje PUT zahtev za PIB: ${currentPib}`);

      // Pokušaj prvo sa PUT metodom
      let response = await fetch(`/api/firme/${currentPib}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
        },
        credentials: 'include',
        body: JSON.stringify(data),
      });

      // Ako PUT ne radi (405), pokušaj sa POST fallback
      if (response.status === 405) {
        console.log('PUT metoda nije podržana, koristim POST fallback');
        response = await fetch(`/api/firme/${currentPib}/edit`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
          },
          credentials: 'include',
          body: JSON.stringify(data),
        });
      }

      const result = await response.json();
      console.log('Response:', { status: response.status, result });

      if (response.ok) {
        showSuccess(`Firma "${data.naziv}" je uspešno ažurirana!`);

        setTimeout(() => {
          window.location.href = '/shared/firme.html';
        }, 2000);
      } else {
        showError(result.message || 'Greška pri ažuriranju firme');
      }
    } catch (error) {
      console.error('Error:', error);
      showError('Greška pri komunikaciji sa serverom');
    }
  });
}

// =============================================================================
// UTILITY FUNCTIONS
// =============================================================================

function showSuccess(message) {
  const successDiv = document.getElementById('successMessage');
  const successText = document.getElementById('successText');

  if (successDiv && successText) {
    successText.textContent = message;
    successDiv.style.display = 'block';

    // Hide error message if visible
    const errorDiv = document.getElementById('errorMessage');
    if (errorDiv) errorDiv.style.display = 'none';

    // Scroll to top
    window.scrollTo(0, 0);
  }
}

function showError(message) {
  const errorDiv = document.getElementById('errorMessage');
  const errorText = document.getElementById('errorText');

  if (errorDiv && errorText) {
    errorText.textContent = message;
    errorDiv.style.display = 'block';

    // Hide success message if visible
    const successDiv = document.getElementById('successMessage');
    if (successDiv) successDiv.style.display = 'none';

    // Scroll to top
    window.scrollTo(0, 0);
  }
}

// =============================================================================
// GLOBAL EXPORTS (for onclick handlers in HTML)
// =============================================================================

// Make functions globally available for onclick handlers
window.editFirm = editFirm;
window.deleteFirm = deleteFirm; // =============================================================================
// RADNICI FUNKCIJE
// =============================================================================

// Funkcija za pregled radnika po firmi
function viewRadnici(firmaId) {
  window.location.href = `/shared/firma-detalji.html?id=${firmaId}&tab=radnici`;
}

// Funkcija za pregled detalja firme
function viewFirmaDetalji(firmaId) {
  window.location.href = `/shared/firma-detalji.html?id=${firmaId}`;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function escapeAttribute(value) {
  return escapeHtml(value).replaceAll('`', '&#096;');
}
