'use strict';

// No listening socket, live database, customer data or actual credentials.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Writable } = require('node:stream');
const { randomUUID } = require('node:crypto');
const bcrypt = require('bcrypt');
const path = require('node:path');
const fs = require('node:fs/promises');
const os = require('node:os');
const vm = require('node:vm');

Object.assign(process.env, {
  ADMIN_USER_IDS: '1,2,78', DISABLED_USER_IDS: '78', NODE_ENV: 'test',
  DB_USER: 'fixture', DB_PASSWORD: randomUUID(), DB_NAME: 'fixture',
});
const owner = { id: 1, role: 'admin', subscription_status: 'gratis' };
const currentPassword = randomUUID();
const password = bcrypt.hashSync(currentPassword, 4);
const sample = 'CREATE TABLE fixture (id INT);\n';
const calls = [];
let dump, temp;
function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('mysqldump', opts => dump(opts));
stub('../src/utils/logger', { logInfo() {}, logError() {} });
stub('../src/middleware/rateLimiting', { exportConfirmation: (req, res, next) => next() });
stub('../src/config/database', {
  executeQuery(sql, params) {
    assert.match(sql, /^SELECT password FROM users/);
    assert.deepEqual(params, [1, 'admin', 'suspended']);
    return [{ password }];
  },
  pool: {
    execute(sql) {
      calls.push(sql);
      if (sql.includes('VERSION()')) return [[{ version: 'fixture' }]];
      if (sql.includes('COUNT(*)')) return [[{ size_mb: 4, firme: 3 }]];
      return [[{ name: 'demo' }]];
    },
    query(sql) {
      calls.push(sql);
      return [[{ Value: '1', Msg_type: 'status' }]];
    },
  },
});
const { approvedAdmin, permitted } = require('../src/middleware/accountSecurity');
const { createStore, validId } = require('../src/services/sqlBackups');
let router;
test.before(async () => {
  temp = await fs.mkdtemp(path.join(os.tmpdir(), 'summa-owner-'));
  stub('../src/services/sqlBackups', { createStore: () => createStore(temp), validId });
  router = require('../src/routes/adminRoutes');
});
test.after(async () => {
  if (temp) await fs.rm(temp, { recursive: true, force: true });
});

function dispatch(method, url, user, body = {}) {
  return new Promise((resolve, reject) => {
    const req = { method, url, headers: {}, originalUrl: '/api/admin' + url,
      session: { user }, body };
    const chunks = [];
    const res = new Writable({ write(chunk, enc, done) { chunks.push(chunk); done(); } });
    Object.assign(res, {
      code: 200, headers: {},
      status(n) { this.code = n; return this; },
      set(k, v) { this.headers[k] = v; return this; },
      attachment(name) { this.filename = name; },
      json(data) { this.data = data; this.end(); },
    });
    res.on('finish', () => resolve({ code: res.code, data: res.data, headers: res.headers,
      filename: res.filename, file: Buffer.concat(chunks).toString() }));
    router.handle(req, res, err => err ? reject(err) : resolve({ code: 404 }));
  });
}

const base = '/database/backup';
const file = base + '/database_backup_2026-01-02T11-12-13';
const sensitive = [
  ['POST', base], ['DELETE', file], ['POST', file + '/download'],
  ['POST', '/database/optimize'], ['POST', '/database/analyze'], ['POST', '/system/info'],
];

test('Only ID 1 can use admin rights even if a second ID is configured', async () => {
  assert.ok(approvedAdmin('1'));
  for (const id of [2, '2', 78, '01', ['1']]) assert.equal(approvedAdmin(id), false);
  const config = process.env.ADMIN_USER_IDS;
  try {
    delete process.env.ADMIN_USER_IDS;
    assert.equal(approvedAdmin(2), false);
    process.env.ADMIN_USER_IDS = '2';
    assert.equal(permitted(owner), false);
    assert.equal(approvedAdmin(2), false);
  } finally {
    process.env.ADMIN_USER_IDS = config;
  }
  const denied = await dispatch('PUT', '/users/2/role', owner, { currentPassword, role: 'admin' });
  assert.equal(denied.code, 403);
});

test('Every database and system operation checks the owner before any side effects', async () => {
  for (const [method, url] of [...sensitive, ['GET', '/security'], ['GET', '/database/stats'], ['GET', base + 's']]) {
    assert.equal((await dispatch(method, url, null)).code, 401);
    for (const user of [{ ...owner, id: 2 }, { ...owner, id: 78 },
      { ...owner, subscription_status: 'suspended' }, { ...owner, role: 'agencija' },
      { id: 4, username: 'admin', role: 'firma' }]) {
      assert.equal((await dispatch(method, url, user, { currentPassword })).code, 403);
    }
  }
  for (const [method, url] of sensitive) {
    for (const body of [{}, { currentPassword: 'incorrect' }]) {
      assert.equal((await dispatch(method, url, owner, body)).code, 403);
    }
  }
  for (const url of ['/system/info', file + '/download']) {
    assert.equal((await dispatch('GET', url, owner)).code, 404);
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(await fs.readdir(temp), []);
});

test('Confirmed owner can create, list, download, maintain and remove a private copy', async () => {
  dump = async ({ connection, dumpToFile }) => {
    assert.equal(connection.database, 'fixture');
    await fs.writeFile(dumpToFile, sample);
  };
  const perform = async (url, method = 'POST') => {
    const res = await dispatch(method, url, owner, { currentPassword });
    assert.equal(res.code, 200, url);
    return res;
  };
  const { data: { filename } } = await perform(base);
  const sql = path.join(temp, filename);
  assert.equal((await fs.stat(sql)).mode & 0o777, 0o600);
  const { data } = await dispatch('GET', base + 's', owner);
  assert.equal(data.length, 1);
  assert.equal(data[0].name, filename);
  const url = base + '/' + data[0].id;
  const downloaded = await perform(url + '/download');
  assert.equal(downloaded.filename, filename);
  assert.equal(downloaded.file, sample);
  assert.match(downloaded.headers['Cache-Control'], /no-store/);
  assert.equal((await dispatch('GET', '/database/stats', owner)).data.firme, 3);
  for (const op of ['optimize', 'analyze']) await perform('/database/' + op);
  assert.ok(calls.includes('OPTIMIZE TABLE `demo`'));
  assert.ok(calls.includes('ANALYZE TABLE `demo`'));
  assert.equal((await perform('/system/info')).data.mysqlVersion, 'fixture');
  await perform(url, 'DELETE');
  assert.deepEqual(await fs.readdir(temp), []);
});

test('Unfinished dumps, links, public files and unknown names are never offered', async () => {
  const store = createStore(temp);
  dump = async ({ dumpToFile }) => {
    await fs.writeFile(dumpToFile, sample);
    assert.equal(await store.create(), null);
    assert.deepEqual(await store.list(), []);
    throw new Error('fixture');
  };
  await assert.rejects(store.create(), /fixture/);
  assert.deepEqual(await fs.readdir(temp), []);
  const existing = path.join(temp, 'other.sql');
  await fs.writeFile(existing, sample, { mode: 0o600 });
  const id = path.basename(file);
  const candidate = path.join(temp, id + '.sql');
  for (const link of [fs.symlink, fs.link]) {
    await link(existing, candidate);
    assert.deepEqual(await store.list(), []);
    await assert.rejects(store.open(id));
    await assert.rejects(store.remove(id));
    await fs.unlink(candidate);
  }
  await fs.writeFile(candidate, sample);
  await fs.chmod(candidate, 0o644);
  await assert.rejects(store.open(id));
  await assert.rejects(store.open('../other'));
  await assert.rejects(store.remove('other'));
  assert.equal(await fs.readFile(existing, 'utf8'), sample);
});

test('Admin UI requests explicit confirmation and sends the password in the body only', async () => {
  const html = await fs.readFile(path.join(__dirname, '../public/shared/admin-database.html'), 'utf8');
  let sent, answer = null;
  const ctx = vm.createContext({
    document: { addEventListener() {} },
    confirmAdminPassword: async () => answer,
    fetch: async (url, opts) => { sent = { url, opts }; return { status: 200 }; },
  });
  for (const [, code] of html.matchAll(/<script>([\s\S]*?)<\/script>/g)) vm.runInContext(code, ctx);
  assert.equal(await ctx.confirmedRequest('system/info', 'demo'), null);
  assert.equal(sent, undefined);
  answer = currentPassword;
  await ctx.confirmedRequest('system/info', 'demo');
  assert.equal(sent.url, '/api/admin/system/info');
  assert.equal(sent.opts.method, 'POST');
  assert.equal(sent.opts.cache, 'no-store');
  assert.equal(sent.opts.redirect, 'error');
  assert.equal(JSON.parse(sent.opts.body).currentPassword, currentPassword);
});
