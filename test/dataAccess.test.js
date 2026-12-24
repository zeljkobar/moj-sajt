// Exercise the routers directly without a listening socket or real customer data.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
process.env.ADMIN_USER_IDS = '1';

let query;
function substitute(modulePath, exports) {
  const id = require.resolve(modulePath);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
substitute('../src/config/database', { executeQuery: (...args) => query(...args) });
substitute('../src/utils/logger', { logWarning() {}, logError() {} });
const proceed = (req, res, next) => next();
substitute('../src/middleware/rateLimiting', { api: proceed, exportConfirmation: proceed });

const contracts = require('../src/routes/contractRoutes');
const vacations = require('../src/routes/godisnjiomdori');
const dismissals = require('../src/routes/otkazRoutes');
const loans = require('../src/routes/pozajmnicaRoutes');
const repayments = require('../src/routes/povracajRoutes');
const decisions = require('../src/routes/odlukaRoutes');
const lenders = require('../src/routes/zajmodavci');
const workers = require('../src/routes/radnikRoutes');
const firms = require('../src/routes/firmeRoutes');

const user = { id: 22, role: 'agencija' };
const fakeContract = { firma_id: 55, radnik_id: 56, datum: '2026-01-01',
  tip_ugovora: 'demo', sadrzaj: 'example', user_id: 88 };

function request(router, method, url, body = {}, account = user) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: '/api' + url, headers: {}, body,
      query: { q: 'Example' }, session: { user: account } };
    const res = { statusCode: 200, status(n) { this.statusCode = n; return this; },
      json(value) { resolve({ status: this.statusCode, value }); } };
    router.handle(req, res, err => reject(err || new Error('Unhandled ' + url)));
  });
}

test('Contract router protects all methods without intercepting unrelated API paths', async () => {
  let calls = 0;
  query = () => { calls++; return []; };
  for (const [method, url] of [['GET','/contracts'], ['GET','/contracts/search'],
    ['GET','/contracts/1'], ['POST','/contracts'], ['PUT','/contracts/1'], ['DELETE','/contracts/1']]) {
    assert.equal((await request(contracts, method, url, {}, null)).status, 401);
  }
  await assert.rejects(request(contracts, 'GET', '/unrelated', {}, null), /Unhandled/);
  assert.equal(calls, 0);
});

test('Contract reads scope both joins, group search terms and minimise list data', async () => {
  const calls = [];
  query = (sql, args) => { calls.push({ sql, args }); return []; };
  assert.equal((await request(contracts, 'GET', '/contracts')).status, 200);
  assert.equal((await request(contracts, 'GET', '/contracts/search')).status, 200);
  assert.equal((await request(contracts, 'GET', '/contracts/15')).status, 404);
  for (const { sql, args } of calls) {
    assert.match(sql, /f.user_id = \?/);
    assert.match(sql, /r.firma_id = f.id/);
    assert.ok(args.includes(22));
  }
  assert.doesNotMatch(calls[0].sql, /jmbg|sadrzaj|dodatni_podaci|u\.\*/);
  assert.match(calls[1].sql, /f.user_id = \? AND \(/);
  assert.match(calls[2].sql, /radnik_jmbg/);
});

test('Contract writes use session identity and check the old and new relationships', async () => {
  const calls = [];
  query = (sql, args) => { calls.push({ sql, args }); return { affectedRows: 0 }; };
  for (const [method, url] of [['POST','/contracts'], ['PUT','/contracts/5'], ['DELETE','/contracts/5']]) {
    assert.equal((await request(contracts, method, url, fakeContract)).status, 404);
  }
  for (const { args } of calls) {
    assert.ok(args.includes(22));
    assert.ok(!args.includes(88));
  }
  assert.match(calls[0].sql, /SELECT f.id, r.id/);
  assert.match(calls[1].sql, /target.user_id = f.user_id/);
  assert.match(calls[1].sql, /worker.firma_id = target.id/);
  assert.match(calls[2].sql, /f.user_id = \?/);
  assert.equal((await request(contracts, 'POST', '/contracts', { ...fakeContract, firma_id: [55] })).status, 400);
  assert.equal((await request(contracts, 'GET', '/contracts/3x')).status, 400);
  assert.equal(calls.length, 3);
});

test('Company and employee detail and renewal use the owner even if a role is forged', async () => {
  const calls = [];
  query = (sql, args) => { calls.push({ sql, args }); return sql.includes('UPDATE') ? {affectedRows: 0} : []; };
  for (const router of [firms, workers]) {
    const result = await request(router, 'GET', '/id/123', {}, { ...user, role: 'admin' });
    assert.equal(result.status, 404);
  }
  assert.equal((await request(workers, 'GET', '/firma/70')).status, 200);
  assert.equal((await request(workers, 'POST', '/produzi-ugovor',
    { radnik_id: 123, novi_datum_prestanka: '2027-02-01' })).status, 404);
  for (const {sql, args} of calls) {
    assert.match(sql, /user_id = \?/);
    assert.equal(args.at(-1), 22);
  }
  assert.equal(calls.length, 4);
});

test('Leave, dismissal and loan routes stop before reading or changing unrelated records', async () => {
  for (const [router, method, url, body] of [
    [vacations, 'POST', '/plan/sync', {firma_id: 55}], [vacations, 'GET', '/plan/55'],
    [vacations, 'PUT', '/55/approve'], [vacations, 'DELETE','/55'],
    [dismissals, 'GET','/radnik/55'], [dismissals, 'GET','/firma/55'],
    [dismissals, 'POST','/', {radnik_id: 55}], [dismissals, 'DELETE','/55'],
    [repayments, 'GET','/pozajmica/55'], [repayments, 'POST','/', {pozajmica_id: 55}],
    [repayments, 'PUT','/55'], [repayments, 'DELETE','/55'],
    [decisions, 'GET','/povracaj/55'], [loans, 'DELETE','/55'], [lenders, 'GET','/55/zajmodavci']
  ]) {
    const calls = [];
    query = (sql, args) => { calls.push({sql,args}); return []; };
    assert.equal((await request(router, method, url, body, null)).status, 401, url);
    assert.equal((await request(router, method, url, body)).status, 404, url);
    assert.equal(calls.length, 1);
    assert.match(calls[0].sql, /^SELECT 1 .*f.user_id = \?/);
    assert.equal(calls[0].args[1], 22);
  }
});

test('Loans require a party at the exact company and fail closed on database errors', async () => {
  const { loanParty } = require('../src/middleware/ownership');
  const session = { user };
  const body = { firma_id: 66, zajmodavac_id: 55 };
  let args, status;
  const res = {status(n) { status = n; return this; }, json() {}};
  query = (sql, values) => { args = values; return []; };
  await loanParty({ method: 'POST', session, body }, res, assert.fail);
  assert.deepEqual(args, [55, 66, 22]);
  assert.equal(status, 404);
  query = () => { throw new Error('database unavailable'); };
  await loanParty({ method: 'POST', session, body }, res, assert.fail);
  assert.equal(status, 500);
});

test('Manual SQL exports require a fresh password, a permitted admin and a generated filename', async () => {
  const admins = require('../src/routes/adminRoutes');
  const admin = { id: 1, role: 'admin' };
  const base = '/database/backup';
  const file = base + '/database_backup_2026-01-02T11-12-13';
  const download = file + '/download';
  const { confirmAdmin } = require('../src/middleware/accountSecurity');
  const routes = admins.stack.filter(layer => layer.route).map(layer => layer.route);
  assert.ok(!routes.some(route => route.path.endsWith('/download') && route.methods.get));
  let confirmations = 0;
  query = () => { confirmations++; return []; };
  for (const [method, url] of [['POST',base], ['POST',download], ['DELETE',file]]) {
    assert.equal((await request(admins, method, url)).status, 403);
    assert.equal((await request(admins, method, url, {}, admin)).status, 403);
    assert.equal((await request(admins, method, url, { currentPassword: 'fixture' }, admin)).status, 403);
  }
  assert.equal(confirmations, 3);
  assert.equal((await request(admins, 'POST', base + '/unrelated/download', {}, admin)).status, 404);
  const guarded = routes.filter(route => route.path.startsWith(base) && route.stack.some(m => m.handle === confirmAdmin));
  assert.equal(guarded.length, 3);
});

const source = name => fs.readFileSync(path.join(__dirname, '../public/shared', name), 'utf8');

test('JPR uses identifiers and fills personal fields only from a matching worker', async () => {
  const worker = {id: 52, firma_id: 12, ime: 'Example', prezime: 'Test', jmbg: '0000000000000'};
  const document = { addEventListener() {} };
  const window = {location:{search: '?firmaId=12&radnikId=52'}};
  const context = vm.createContext({ window, document, URLSearchParams, fetch: async url => ({
    ok: url === '/api/radnici/id/52', json: async () => worker,
  }) });
  vm.runInContext(source('jpr-shared-script.js'), context);
  assert.equal(await context.getJprWorker(), worker);
  window.location.search = '?firmaId=13&radnikId=52';
  assert.equal(await context.getJprWorker(), null);
  window.location.search = '?firmaId=12&radnikJmbg=0000000000000';
  assert.equal(await context.getJprWorker(), null);
  const helpers = source('firma-detalji.js').split('// INICIJALIZACIJA')[0];
  vm.runInContext(helpers, context);
  for (const link of [context.createJPRUrlForRadnik, context.createJPRUrlForOdjavu]) {
    const url = link({id:12}, worker);
    assert.match(url, /firmaId=12&radnikId=52/);
    assert.doesNotMatch(url, /Example|Test|0000000000000/);
  }
});

test('Company workers use the existing dismissal, including when the contract still runs', async t => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`
    CREATE TABLE firme (id INTEGER, user_id INTEGER, naziv, adresa, pib, pdvBroj, direktor_ime_prezime);
    CREATE TABLE radnici (id INTEGER, firma_id INTEGER, ime, prezime, jmbg, grad, adresa, pozicija_id,
      datum_zaposlenja, visina_zarade, tip_radnog_vremena, tip_ugovora, datum_prestanka, napomene, status, subota);
    CREATE TABLE pozicije (id INTEGER, naziv, opis_poslova, user_id INTEGER);
    CREATE TABLE pozicije_templates (id INTEGER, naziv, opis_poslova);
    CREATE TABLE ugovori (radnik_id INTEGER, firma_id INTEGER, vrsta_ugovora);
    CREATE TABLE otkazi (id INTEGER, radnik_id INTEGER, user_id INTEGER, tip_otkaza, datum_otkaza, razlog_otkaza, created_at);
    INSERT INTO firme (id, user_id) VALUES (14,22), (15,88);
    INSERT INTO radnici (id, firma_id, ime, status, datum_prestanka, pozicija_id) VALUES
      (51,14,'Former','aktivan',date('now','+7 days'),'template_3'),
      (52,14,'Current','aktivan',date('now','+10 days'),'custom_5'),
      (53,15,'Other','otkazan',NULL,'custom_5');
    INSERT INTO pozicije_templates VALUES (3,'Example',NULL);
    INSERT INTO otkazi VALUES
      (71,51,22,'istek_ugovora','2024-01-01',NULL,'2024-01-01'),
      (72,51,22,'sporazumni_raskid','2025-04-02','Test','2025-04-02'),
      (73,53,22,'istek_ugovora','2025-01-01',NULL,'2025-01-01');
  `);
  query = (sql, args) => db.prepare(sql).all(...args);
  const result = await request(workers, 'GET', '/firma/14');
  assert.equal(result.status, 200);
  assert.equal(result.value.length, 2);
  const former = result.value.find(row => row.id === 51);
  assert.equal(former.otkaz_id, 72);
  assert.equal(former.moze_obrisati_otkaz, 1);
  assert.equal((await request(dismissals, 'GET', '/radnik/51')).value.otkaz.id, 72);
  assert.equal((await request(dismissals, 'GET', '/firma/14')).value.data[0].pozicija_naziv, 'Example');
  assert.equal((await request(dismissals, 'GET', '/72')).value.otkaz.razlog_otkaza, 'Test');
  assert.equal((await request(dismissals, 'GET', '/73')).status, 404);
  assert.equal((await request(dismissals, 'GET', '/72', {}, {id:88, role:'admin'})).status, 404);

  // A different author must not make the worker active or expose the document.
  const other = await request(workers, 'GET', '/firma/15', {}, {id:88, role:'firma'});
  assert.equal(other.value[0].ima_otkaz, 1);
  assert.equal(other.value[0].otkaz_id, null);
  assert.equal((await request(dismissals, 'GET', '/73', {}, {id:88, role:'firma'})).status, 404);
  const admin = {id:1, role:'admin'};
  assert.equal((await request(dismissals, 'GET', '/73', {}, admin)).status, 404);
  db.exec('UPDATE firme SET user_id = 1 WHERE id = 15');
  const legacy = await request(workers, 'GET', '/firma/15', {}, admin);
  assert.equal(legacy.value[0].otkaz_id, 73);
  assert.equal(legacy.value[0].moze_obrisati_otkaz, 0);
  assert.equal((await request(dismissals, 'GET', '/73', {}, admin)).status, 200);
  assert.equal((await request(dismissals, 'DELETE', '/73', {}, admin)).status, 404);

  const elements = {};
  const document = { addEventListener() {}, getElementById(id) { return elements[id] ??= {}; } };
  const window = {location: {search: '?id=14', host: 'localhost'}};
  const context = vm.createContext({document, window, URLSearchParams, URL,
    location: {href:'http://localhost/'}, fetch: async url => {
    assert.equal(url, '/api/radnici/firma/14');
    return {ok:true, json: async () => result.value};
  }});
  vm.runInContext(source('safe-display.js'), context);
  const script = source('firma-detalji.html').split('<script>')[1].split('</script>')[0];
  vm.runInContext(script, context);
  await context.loadWorkers();
  assert.equal(elements.countActiveWorkers.textContent, 1);
  assert.equal(elements.countFormerWorkers.textContent, 1);
  assert.equal(elements.countExpiringWorkers.textContent, 1);
  assert.match(elements.workersTable.innerHTML, /Current/);
  assert.doesNotMatch(elements.workersTable.innerHTML + elements.workList.innerHTML +
    elements.workersPreview.innerHTML, /Former/);
  vm.runInContext("workerFilter = 'former'; renderWorkers()", context);
  assert.match(elements.workersTable.innerHTML, /Former/);
  assert.match(elements.workersTable.innerHTML, /Sporazumni raskid/);
  assert.match(elements.workersTable.innerHTML, /sporazumni-raskid\.html\?radnikId=51&amp;firmaId=14&amp;otkazId=72/);
  assert.doesNotMatch(elements.workersTable.innerHTML, /Current|openTerminationModal|Ističe za/);
  assert.equal(context.isFormerWorker({ status: 'otkazan' }), true);
  assert.doesNotMatch(context.workerActions({id:55, status:'otkazan'}), /openTerminationModal|otkazId=/);
});

test('All three dismissal documents use the saved date and reject unavailable or mismatched records', async () => {
  for (const [page, field] of [
    ['sporazumni-raskid', 'datumRaskida'],
    ['istek-ugovora', 'datumResenja'],
    ['jednostrani-raskid-od-strane-radnika', 'datumOtkaza'],
  ]) {
    const responses = {
      '/api/radnici/id/51': {id:51, firma_id:14, datum_zaposlenja:'2024-01-01'},
      '/api/firme/id/14': {id:14},
      '/api/pozicije': [],
      '/api/otkazi/72': {success:true, otkaz:{id:72, radnik_id:51, firma_id:14,
        datum_otkaza:'2025-04-02', razlog_otkaza:'Example reason'}},
    };
    const elements = {};
    const alerts = [];
    let load;
    const document = {
      addEventListener(event, handler) { if (event === 'DOMContentLoaded') load = handler; },
      getElementById(id) { return elements[id] ??= {}; },
      querySelectorAll(selector) { return [this.getElementById(selector.slice(1))]; },
      querySelector() { return null; },
    };
    const window = {location:{search:'?radnikId=51&firmaId=14&otkazId=72'}, addEventListener() {}};
    const context = vm.createContext({document, window, URLSearchParams, alert: msg => alerts.push(msg),
      fetch: async url => ({ok: !!responses[url], json: async () => responses[url]})});
    const html = source(page + '.html');
    assert.match(html, /src="\/shared\/components\/otkaz-dokument.js"/);
    vm.runInContext(source('components/otkaz-dokument.js'), context);
    vm.runInContext(html.split('<script>')[1].split('</script>')[0], context);
    await load();
    assert.deepEqual(alerts, [], page + ': ' + alerts.join());
    assert.match(elements[field].textContent, /2025/, page);
    if (page === 'sporazumni-raskid') assert.equal(elements.razlogRaskida.textContent, 'Example reason');
    delete elements[field];
    responses['/api/otkazi/72'].otkaz.radnik_id = 52;
    await load();
    assert.equal(alerts.length, 1);
    delete responses['/api/otkazi/72'];
    await load();
    assert.equal(alerts.length, 2);
    assert.equal(elements[field]?.textContent, undefined);
  }
});
