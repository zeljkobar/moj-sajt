'use strict';

// Exercise the actual multipart routes with in-memory database fixtures. No listener or SMTP.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const XLSX = require('xlsx');
const { readWorkbook, readCsv } = require('../src/services/spreadsheet');
const { readFile } = require('../src/services/contactFiles');

function excel(rows) {
  const book = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(book, XLSX.utils.json_to_sheet(rows), 'Firme');
  return XLSX.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

Object.assign(process.env, { NODE_ENV: 'test', ADMIN_USER_IDS: '1' });
const password = randomUUID();
const hash = bcrypt.hashSync(password, 4);
const admin = { id: 1, role: 'admin' };
const writes = [];
let failAt;
function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('../src/utils/logger', { logInfo() {} });
stub('../src/middleware/rateLimiting', { exportConfirmation: (req, res, next) => next() });
stub('../src/config/database', {
  async executeQuery(sql) {
    if (sql.includes('SELECT password')) return [{ password: hash }];
    if (sql.includes('SELECT DISTINCT TRIM')) return [{ pib: '01234567' }];
    throw new Error('Unexpected query');
  },
  async getConnection() {
    return {
      beginTransaction() { writes.push('begin'); },
      async execute(sql, args) {
        if (sql.startsWith('SELECT id')) return [[{ id: 2 }]];
        if (writes.length === failAt) throw new Error('private database error');
        writes.push(args);
      },
      commit() { writes.push('commit'); },
      rollback() { writes.push('rollback'); },
      release() { writes.push('release'); },
    };
  },
});
const router = require('../src/routes/marketingRoutes');
const session = { user: admin };
const csv = ['csvFile', 'test.csv', 'text/csv', 'pib,email\n1234567,one@example.org'];
const sheet = ['excelFile', 'firme.XLSX', 'application/octet-stream', excel([
  { PIB: '1234567', Naziv: 'Čelik, DOO' }, { PIB: '1234567', Naziv: 'Dva' },
  { PIB: '2234567', Naziv: 'Treći' },
])];

function request(route, files = [], options = {}) {
  const url = route.startsWith('/') ? route : '/api/email-admin/' + route;
  const boundary = randomUUID();
  const chunks = [];
  for (const [name, filename, type, bytes] of files) {
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="' + name +
      '"; filename="' + filename + '"\r\nContent-Type: ' + type + '\r\n\r\n'), Buffer.from(bytes), Buffer.from('\r\n'));
  }
  if (options.password) {
    chunks.push(Buffer.from('--' + boundary + '\r\nContent-Disposition: form-data; name="currentPassword"\r\n\r\n' +
      options.password + '\r\n'));
  }
  chunks.push(Buffer.from('--' + boundary + '--\r\n'));
  const headers = files.length ? {
    'content-type': 'multipart/form-data; boundary=' + boundary,
    'content-length': String(chunks.reduce((size, chunk) => size + chunk.length, 0)),
  } : {};
  const req = Object.assign(Readable.from(chunks), {
    headers, method: options.get ? 'GET' : 'POST', url, originalUrl: url,
    session: options.session || session, sessionID: options.id || 'current', ip: '127.0.0.1',
    body: files.length ? undefined : {},
  });
  return new Promise((resolve, reject) => {
    const res = {
      code: 200, headers: {},
      set(k, v) { this.headers[k] = v; return this; },
      status(code) { this.code = code; return this; },
      attachment(name) { this.name = name; return this; },
      json(body) { this.send(body); },
      send(body) { resolve({ code: this.code, body, name: this.name, headers: this.headers }); },
    };
    router.handle(req, res, err => reject(err || new Error('Unhandled route')));
  });
}

test.beforeEach(() => { writes.length = 0; failAt = 0; });

test('Only the verified owner can upload. A database write also needs fresh confirmation', async () => {
  for (const route of ['check-new-pibs', 'join-files', 'insert-companies', 'update-emails', '/api/marketing/campaign']) {
    assert.equal((await request(route, [sheet], { session: {} })).code, 401);
    assert.equal((await request(route, [sheet], { session: { user: { id: 78, role: 'admin' } } })).code, 403);
  }
  assert.equal((await request('update-emails', [csv], { password: 'incorrect' })).code, 403);
  assert.deepEqual(writes, []);
});

test('Reject wrong field, extension, MIME, content, excess parts and over-size files', async () => {
  for (const files of [[csv], [sheet, sheet],
    [['excelFile', '../contacts.xlsx', sheet[2], sheet[3]]],
    [['excelFile', 'empty.xlsx', sheet[2], Buffer.alloc(0)]],
    [['excelFile', 'contacts.csv', 'text/csv', csv[3]]],
    [['excelFile', 'f.xlsx', 'text/html', sheet[3]]],
    [['excelFile', 'f.xlsx', 'application/octet-stream', csv[3]]],
    [['excelFile', 'f.xlsx', 'application/octet-stream', sheet[3].subarray(0, 50)]]]) {
    assert.equal((await request('check-new-pibs', files)).code, 400);
  }
  assert.equal((await request('join-files', [sheet])).code, 400);
  assert.equal((await request('update-emails', [[...csv.slice(0, 3), Buffer.alloc(10 * 1024 * 1024 + 1)]],
    { password })).code, 413);
  assert.deepEqual(writes, []);
});

test('Excel reads text and shared strings, refuses formulas and macro-enabled workbooks', async () => {
  const book = XLSX.utils.book_new();
  const tab = XLSX.utils.aoa_to_sheet([['PIB', 'Naziv'], [1234567, 'Društvo']]);
  XLSX.utils.book_append_sheet(book, tab, 'Lista');
  const render = bookType => XLSX.write(book, { type: 'buffer', bookType, compression: true, bookSST: true });
  assert.equal((await readWorkbook(render('xlsx')))[1][1], 'Društvo');
  await assert.rejects(readWorkbook(render('xlsm')));
  tab.B2 = { t: 'n', f: '1+1', v: 2 };
  await assert.rejects(readWorkbook(render('xlsx')));
});

test('New PIB export is private, contains only new companies and no server path', async () => {
  const result = await request('check-new-pibs', [sheet]);
  assert.equal(result.code, 200);
  assert.equal(result.body.stats.newPibs, 1);
  assert.equal(result.body.stats.outputFile, undefined);
  const url = result.body.downloadUrl;
  assert.equal((await request(url, [], { get: true, id: 'other' })).code, 404);
  assert.equal((await request(url, [], { get: true, session: {} })).code, 401);
  const download = await request(url, [], { get: true });
  assert.equal(download.headers['Cache-Control'], 'private, no-store');
  assert.equal(download.name, 'NOVI.xlsx');
  assert.deepEqual((await readWorkbook(download.body)).slice(1), [['02234567', 'Treći']]);
});

test('Join and deduplicate preserve quoted cells, international names and padded PIBs', async () => {
  const contacts = [...csv.slice(0, 3), '\uFEFFpib;email;telefon\r\n01234567;one@example.org;+382123456'];
  const join = await request('join-files', [sheet, contacts]);
  assert.equal(join.body.stats.joinedRecords, 3);
  assert.equal((await request('remove-duplicates', [], { id: 'other' })).code, 409);
  const result = await request('remove-duplicates');
  assert.equal(result.body.stats.duplicatesRemoved, 1);
  const download = await request(result.body.downloadUrl, [], { get: true });
  const rows = readCsv(download.body);
  const imported = await readFile(
    { format: 'csv', buffer: download.body }, 'email');
  assert.equal(imported[0].telefon, '+382123456');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[1].slice(0, 4), ['01234567', 'Čelik, DOO', 'one@example.org', "'+382123456"]);
});

test('Exports keep formula-like company names as text in both Excel and CSV', async () => {
  const file = [...sheet.slice(0, 3), excel([{ PIB: '2234567', Naziv: '=1+1' }])];
  const checked = await request('check-new-pibs', [file]);
  const workbook = await request(checked.body.downloadUrl, [], { get: true });
  assert.equal((await readWorkbook(workbook.body))[1][1], '=1+1');
  const joined = await request('join-files', [file, csv]);
  const exported = await request(joined.body.downloadUrl, [], { get: true });
  assert.equal(readCsv(exported.body)[1][1], "'=1+1");
});

test('Both XLSX and CSV inserts work. Invalid rows cause no partial database writes', async () => {
  const upload = async file => request('insert-companies', [['dataFile', ...file.slice(1)]], { password });
  for (const file of [sheet, [...csv.slice(0, 3), 'pib,naziv\n2234567,"Treći, DOO"']]) {
    writes.length = 0;
    const result = await upload(file);
    assert.equal(result.body.stats.inserted, 1);
    assert.equal(writes[1][0], '02234567');
    assert.deepEqual(writes.slice(2), ['commit', 'release']);
  }
  writes.length = 0;
  for (const data of ['pib,email\n1234567,a@example.org\nbad,b@example.org',
    'pib,email\n1234567,a@example.org\u0000', 'pib,email,email\n1234567,x,y',
    'pib,email\n1234567,wrong', sheet[3]]) {
    assert.equal((await request('update-emails', [[...csv.slice(0, 3), data]], { password })).code, 400);
  }
  assert.deepEqual(writes, []);
  assert.equal((await request('update-emails', [csv], { password })).body.stats.updated, 1);
  assert.equal(writes[1][1], 'one@example.org');
  writes.length = 0;
  failAt = 2;
  const failed = await request('update-emails', [[...csv.slice(0, 3), csv[3] + '\n2234567,b@example.org']], { password });
  assert.equal(failed.code, 500);
  assert.doesNotMatch(JSON.stringify(failed.body), /private database/);
  assert.deepEqual(writes.slice(-2), ['rollback', 'release']);
});
