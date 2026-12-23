'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { registry } = require('../src/services/adminSessions');
const database = require.resolve('../src/config/database');
require.cache[database] = { id: database, loaded: true, exports: {} };
const { sameOrigin } = require('../src/middleware/accountSecurity');

function fakeRedis() {
  const keys = new Map();
  return {
    async set(key, value, options) {
      if (options.XX && !keys.has(key) || options.NX && keys.has(key)) return null;
      keys.set(key, value);
      return 'OK';
    },
    async get(key) { return keys.get(key) ?? null; },
    async del(key) { return Number(keys.delete(key)); },
    async *scanIterator() { yield Array.from(keys.keys()); },
  };
}

for (const mode of ['memory', 'redis']) {
  test('Owner can revoke another login without disclosing cookies or affecting this one - ' + mode, async () => {
    const sessions = registry(mode === 'redis' ? fakeRedis() : null);
    const make = stamp => ({ session: { accountStamp: stamp }, ip: '127.0.0.1', sessionID: 'private-cookie' });
    const a = make('secret-stamp'), b = make('secret-stamp'), c = make('obsolete');
    for (const req of [a, b, c]) await sessions.register(req);
    const list = await sessions.list(a.session);
    assert.equal(list.length, 2);
    assert.equal(list.filter(s => s.current).length, 1);
    assert.doesNotMatch(JSON.stringify(list), /secret-stamp|private-cookie|obsolete/);
    assert.equal(await sessions.active(b.session), true);
    assert.equal(await sessions.remove(list.find(s => !s.current).id), true);
    assert.equal(await sessions.active(b.session), false);
    assert.equal(await sessions.active(a.session), true);
    assert.equal(await sessions.active({ ...a.session, accountStamp: 'changed' }), false);
    assert.equal((await sessions.list(a.session)).length, 1);
  });
}

test('An unavailable Redis never authorizes a remembered session', async () => {
  const sessions = registry({ get: async () => { throw new Error('unavailable'); } });
  await assert.rejects(sessions.active({ ownerHandle: 'a'.repeat(32) }), /unavailable/);
});

test('Writes must originate at the same production host', t => {
  const old = process.env.NODE_ENV;
  t.after(() => { if (old) process.env.NODE_ENV = old; else delete process.env.NODE_ENV; });
  process.env.NODE_ENV = 'production';
  for (const host of ['summasummarum.me', 'mojradnik.me', 'prijaviradnika.com']) {
    const valid = 'https://' + host;
    for (const [headers, expected] of [[{ origin: valid }, true], [{ referer: valid + '/forma' }, true],
      [{ 'sec-fetch-site': 'same-origin' }, true], [{}, false], [{ origin: 'null' }, false],
      [{ origin: 'http://' + host }, false], [{ origin: valid, 'sec-fetch-site': 'cross-site' }, false]]) {
      let allowed = false;
      sameOrigin({ method: 'POST', protocol: 'https', get: k => ({ host, ...headers })[k] },
        { status(code) { assert.equal(code, 403); return { json() {} }; } }, () => { allowed = true; });
      assert.equal(allowed, expected);
    }
  }
});

const root = path.join(__dirname, '..', 'public');
test('Markup, links and names in callbacks preserve separate contexts', () => {
  const context = vm.createContext({ URL, location: { href: 'https://example.org/' } });
  vm.runInContext(fs.readFileSync(path.join(root, 'shared/safe-display.js'), 'utf8'), context);
  const d = context.SummaDisplay;
  assert.equal(d.text('Čelik & "Co" <A>'), 'Čelik &amp; &quot;Co&quot; &lt;A&gt;');
  assert.equal(d.url('/firma?a=1&b=2'), '/firma?a=1&amp;b=2');
  assert.equal(d.url('file:///tmp/sample'), '#');
  const name = "O'Neil & Željko";
  assert.equal(vm.runInContext("'" + d.argument(name) + "'", context), name);
  assert.equal(d.number('unknown'), '0');
});

test('First-party scripts parse and pages load display helpers before use', () => {
  for (const name of fs.readdirSync(root, { recursive: true })) {
    if (!/\.(html|js)$/.test(name) || name.endsWith('.min.js')) continue;
    const code = fs.readFileSync(path.join(root, name), 'utf8');
    if (name.endsWith('.js')) {
      if (!/^\s*(?:export|import)\s/m.test(code)) new vm.Script(code, { filename: name });
      continue;
    }
    if (code.includes('SummaDisplay.')) assert.ok(code.includes('/shared/safe-display.js'), name);
    for (const [, attrs, body] of code.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
      if (/\bsrc\s*=|type\s*=\s*["'](?:application\/|module|text\/(?!javascript))/i.test(attrs)) continue;
      new vm.Script(body, { filename: name });
    }
  }
});

test('Production diagnostics do not print the contents of database errors', t => {
  const previous = process.env.NODE_ENV;
  t.after(() => { if (previous) process.env.NODE_ENV = previous; else delete process.env.NODE_ENV; });
  process.env.NODE_ENV = 'production';
  const lines = [];
  t.mock.method(console, 'error', (...args) => lines.push(args.join(' ')));
  const report = require('../src/utils/diagnostics')('fixture.js');
  report.error('private address', Object.assign(new Error('private SQL'), { code: 'ER_DUP_ENTRY' }));
  assert.equal(lines.length, 1);
  assert.match(lines[0], /ER_DUP_ENTRY/);
  assert.doesNotMatch(lines[0], /private/);
});
