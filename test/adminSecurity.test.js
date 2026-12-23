'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { securityLog } = require('../src/services/securityLog');

const messages = [];
const address = 'office@example.org';
require('../src/config/emailConfig').createTransporter = () => ({
  async sendMail(mail) {
    messages.push(mail);
    return { accepted: [address] };
  },
});
const { createSecurity } = require('../src/middleware/adminSecurity');
const owner = { id: 1, role: 'admin', email: 'profile@example.org' };

async function setup(t, options = {}, bytes) {
  messages.length = 0;
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'summa-audit-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const log = securityLog(dir, bytes);
  const audit = createSecurity({ log, settings: () => address, ...options });
  function visit(method, route, code = 200, user = owner, hook, aborted = false) {
    const req = { path: route, method, ip: '192.0.2.1', body: {
      currentPassword: 'private-phrase', role: 'agencija', email: 'other@example.org',
    } };
    const res = new EventEmitter();
    res.statusCode = code;
    audit.observe(req, res, () => {
      req.user = user;
      hook?.(req);
      if (!aborted) res.emit('finish');
      res.emit('close');
    });
  }
  async function overview() {
    await new Promise(resolve => setImmediate(resolve));
    const res = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      set(name, value) { assert.equal(name, 'Cache-Control'); assert.match(value, /no-store/); },
      json(body) { this.body = body; },
    };
    await audit.overview({}, res);
    return { code: res.statusCode, ...res.body };
  }
  return { log, dir, visit, overview };
}

test('Only a fixed mailbox receives alerts. One event per action and no raw inputs', async t => {
  const { dir, visit, overview } = await setup(t);
  visit('POST', '/api/admin/system/info');
  visit('PUT', '/api/admin/users/42/role');
  visit('POST', '/api/admin/database/backup');
  visit('POST', '/api/admin/database/backup/private-name/download');
  visit('DELETE', '/api/admin/database/backup/private-name');
  visit('POST', '/api/marketing/campaign', 200, owner, req => req.securityEvent('campaign', 'ok',
    { campaign: 7, count: 2000, subject: 'private-subject', token: 'private-token' }));
  visit('POST', '/api/marketing/campaign'); // Preview, no campaign created
  visit('GET', '/api/admin/security');
  visit('GET', '/api/users/current', 200, { id: 23, role: 'firma' });
  const { events, incomplete } = await overview();
  assert.equal(incomplete, false);
  assert.deepEqual(events.map(r => r.event), ['campaign', 'removal', 'download', 'backup', 'role', 'system']);
  assert.equal(events[0].count, 2000);
  assert.equal(events[4].target, 42);
  assert.equal(events[4].role, 'agencija');
  assert.equal(events[5].alert, 'none');
  assert.ok(events.every(r => r.actor === 1 && r.ip === '192.0.2.1' && r.label));
  assert.ok(events.slice(0, 5).every(r => r.alert === 'accepted'));
  assert.equal(messages.length, 5);
  assert.ok(messages.every(m => m.to === address && m.from === address));
  const file = path.join(dir, 'admin-security.log');
  assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
  assert.doesNotMatch((await fs.readFile(file, 'utf8')) + JSON.stringify([messages, events]),
    /private-|profile@|other@|currentPassword/);
});

test('Blocked attempts are recorded individually with one warning per 15 minutes', async t => {
  let time = Date.now();
  const { visit, overview } = await setup(t, { now: () => time });
  const deny = () => visit('GET', '/api/admin/security', 401, null);
  deny();
  visit('POST', '/api/login', 400, null, req => req.securityEvent('login', 'denied', { target: 1 }));
  assert.equal((await overview()).events.length, 2);
  assert.equal(messages.length, 0);
  for (let i = 0; i < 8; i++) deny();
  assert.equal((await overview()).events.length, 10);
  assert.equal(messages.length, 1);
  assert.match(messages[0].text, /tri odbijena/);
  time += 16 * 60 * 1000;
  deny();
  deny();
  assert.equal((await overview()).events[0].alert, 'none');
  deny();
  assert.equal((await overview()).events[0].alert, 'accepted');
  assert.equal(messages.length, 2);
});

test('Failed and interrupted transfers are distinguished, including SMTP failure', async t => {
  const { visit, overview } = await setup(t, { send() { throw new Error('private-smtp-error'); } });
  const download = '/api/admin/database/backup/private-name/download';
  visit('POST', download, 404);
  visit('POST', download, 200, owner, null, true);
  const result = await overview();
  assert.equal(result.code, 200);
  assert.deepEqual(result.events.map(r => [r.outcome, r.alert]), [['aborted', 'failed'], ['failed', 'none']]);
  assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test('No credentials, no outgoing mail. Rotation retains five files and reports corrupt lines', async t => {
  const { visit, overview, dir } = await setup(t, { settings: () => null }, 310);
  for (let i = 2; i <= 10; i++) visit('DELETE', '/api/users/' + i);
  const result = await overview();
  assert.equal(result.configured, false);
  assert.equal(messages.length, 0);
  assert.equal((await fs.readdir(dir)).length, 5);
  assert.deepEqual(result.events.map(r => r.target), [10, 9, 8, 7, 6]);
  assert.ok(result.events.every(r => r.alert === 'unconfigured'));
  const file = path.join(dir, 'admin-security.log');
  await fs.appendFile(file, 'incomplete');
  assert.equal((await overview()).incomplete, true);
  await fs.chmod(file, 0o644);
  assert.deepEqual(await overview(), { code: 503, error: 'Evidencija trenutno nije dostupna.' });
});

test('Recent history is bounded and survives reopening', async t => {
  const { visit, overview, dir } = await setup(t);
  for (let i = 1; i <= 205; i++) visit('GET', '/api/admin/users/' + i + '/details');
  assert.equal((await overview()).events.length, 200);
  const { events } = await securityLog(dir).recent();
  assert.equal(events.length, 200);
  assert.equal(events[0].target, 205);
  assert.equal(events.at(-1).target, 6);
  assert.equal(messages.length, 0);
});
