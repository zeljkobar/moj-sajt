'use strict';
// Direct router tests. No listener, SMTP login, real addresses or database.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const bcrypt = require('bcrypt');
const nodemailer = require('nodemailer');
const originalTransport = nodemailer.createTransport;
Object.assign(process.env, { NODE_ENV: 'test', EMAIL_USER: 'office@example.org',
  ADMIN_USER_IDS: '1', DISABLED_USER_IDS: '78' });
const admin = { id: 1, role: 'admin' };
const currentPassword = require('node:crypto').randomUUID();
const password = bcrypt.hashSync(currentPassword, 4);
const events = [], messages = [], campaigns = [];
let stats, simulate, cancelled;
const nextTick = () => new Promise(resolve => setImmediate(resolve));

function stub(name, exports) {
  const id = require.resolve(name);
  require.cache[id] = { id, filename: id, loaded: true, exports };
}
stub('../src/utils/logger', { logInfo: (_, fields) => events.push(fields) });
stub('../src/middleware/rateLimiting', { exportConfirmation: (req, res, next) => next() });
stub('../src/config/database', {
  async executeQuery(sql, values) {
    if (sql.includes('SELECT password FROM users')) return [{ password }];
    if (sql.includes('AS batches')) return [stats];
    if (sql.includes('INSERT INTO marketing_campaigns')) {
      campaigns.push(values);
      return { insertId: campaigns.length };
    }
    if (sql.includes('SELECT TRIM(pib)')) return [
      { pib: '12345678', naziv: 'Example', email: 'hello@example.org' },
      { pib: '00000001', naziv: 'Same', email: 'HELLO@example.org' },
    ];
    if (sql.includes('SELECT * FROM marketing_campaigns')) {
      return [{ campaign_name: 'Retry', subject: 'Retry', template_name: 'marketing-default.html' }];
    }
    if (sql.includes('SELECT email_address')) return [{ email_address: 'retry@example.org' }];
    if (sql.includes('SELECT cancel_requested')) return [{ cancel_requested: cancelled }];
    if (sql.includes('SELECT id FROM marketing_emails')) return [{ id: 1 }];
    if (sql.includes('SELECT id, email, ime')) return [
      { id: 2, email: 'member@example.org', ime: '<name>' }, { id: 78, email: 'disabled@example.org' },
    ];
    if (sql.includes('COUNT(*) as total')) return [{ total: 1, sent: 1, failed: 0 }];
    if (/^\s*(INSERT|UPDATE)/.test(sql)) return { affectedRows: 1 };
    throw new Error('Unexpected test query');
  },
});

// Run the real mail compilation pipeline against an in-memory transport.
nodemailer.createTransport = options => {
  assert.equal(options.disableFileAccess, true);
  assert.equal(options.disableUrlAccess, true);
  return originalTransport({
    name: 'fixture', version: '1',
    send(mail, done) {
      messages.push(mail.data);
      if (simulate) return simulate(done);
      done(null, { messageId: 'fixture' });
    },
  });
};
const marketing = require('../src/routes/marketingRoutes');
const email = require('../src/routes/emailRoutes');
const adminRoutes = require('../src/routes/adminRoutes');
const Marketing = require('../marketing-email');
const { mailbox, senderAllowed, templateFile } = require('../src/utils/mailSafety');

function post(router, url, body, user = admin, csv) {
  return new Promise((resolve, reject) => {
    const headers = {};
    let data = '';
    if (csv) {
      const boundary = 'fixtureBoundary';
      for (const [name, value] of Object.entries(body)) {
        data += `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`;
      }
      data += `--${boundary}\r\nContent-Disposition: form-data; name="csvFile"; filename="sample.csv"\r\nContent-Type: text/csv\r\n\r\n${csv}\r\n--${boundary}--\r\n`;
      headers['content-type'] = 'multipart/form-data; boundary=' + boundary;
      headers['content-length'] = String(Buffer.byteLength(data));
    }
    const req = Object.assign(Readable.from(data ? [Buffer.from(data)] : []),
      { method: 'POST', url, originalUrl: url, headers, body: csv ? undefined : { ...body },
        events: [], securityEvent(...args) { this.events.push(args); },
        session: { user }, ip: '127.0.0.1' });
    const res = { statusCode: 200, status(code) { this.statusCode = code; return this; },
      json(value) {
        this.headersSent = true;
        resolve({ status: this.statusCode, value, req });
      } };
    router.handle(req, res, err => reject(err || new Error('Unhandled route ' + url)));
  });
}
const table = '/api/email-admin/table/launch-campaign';
const campaign = '/api/marketing/campaign';
const single = '/api/marketing/test';
const list = 'email,firstName\none@example.org,One\ntwo@example.org,Two';
const selected = { pibs: ['12345678'], subject: 'Example', currentPassword };
test.beforeEach(() => {
  simulate = null;
  cancelled = 0;
  stats = { batches: 0 };
  messages.length = 0;
});

test('Every manual delivery and template creation requires fresh confirmation', async () => {
  for (const [router, path] of [
    [marketing, '/api/email-admin/export-csv'], [marketing, '/api/email-admin/insert-companies'],
    [marketing, '/api/email-admin/update-emails'], [marketing, single], [marketing, table], [marketing, '/api/marketing/save-template'],
    [marketing, '/api/marketing/campaigns/3/retry-failed'], [email, '/broadcast'],
    [email, '/test-welcome'], [email, '/test-password-reset'],
    [adminRoutes, '/subscription/notify/2'], [adminRoutes, '/contracts/reminders/run'],
  ]) {
    assert.equal((await post(router, path, {})).status, 403, path);
  }
  assert.equal((await post(marketing, campaign, { testMode: 'false' }, admin, list)).status, 403);
  assert.equal((await post(marketing, table, { ...selected, currentPassword: 'wrong' })).status, 403);
  assert.equal((await post(marketing, table, selected, null)).status, 401);
  for (const account of [{ id: 2, role: 'admin' }, { id: 1, role: 'firma' }]) {
    assert.equal((await post(marketing, table, selected, account)).status, 403);
  }
  assert.equal(messages.length + campaigns.length, 0);
});

test('Only a single address, safe headers, local HTML templates and configured aliases', async () => {
  assert.ok(mailbox('person+mail@example.org'));
  assert.ok(senderAllowed('podrska@mojradnik.me'));
  assert.equal(templateFile('dir/sample.html'), false);
  for (const field of [{ senderEmail: 'other@example.org' }, { subject: 'title\nsecond' },
    { senderName: ['Name'] }, { template: 'file.txt' }, { email: 'one@example.org, two@example.org' }]) {
    const result = await post(marketing, single, { currentPassword, email: 'to@example.org', ...field });
    assert.equal(result.status, 400);
    assert.equal(result.req.body.currentPassword, undefined);
  }
  await assert.rejects(require('../src/config/emailConfig').createTransporter()
    .sendMail({ to: ['one@example.org','two@example.org'], subject: 'Test' }));
  assert.equal(messages.length, 0);
});

test('Table selection deduplicates and blocks another batch until delivery completes', async () => {
  let release;
  simulate = done => { release = () => done(null, { messageId: 'fixture' }); };
  const result = await post(marketing, table, selected);
  assert.equal(result.value.total, 1);
  assert.equal(campaigns.at(-1)[3], admin.id);
  await nextTick();
  assert.equal((await post(email, '/broadcast', { currentPassword, subject: 'News', message: 'Test' })).status, 409);
  release();
  await nextTick();
  assert.equal((await post(marketing, table, selected)).status, 409);
  assert.equal(messages.length, 1);
  assert.ok(events.some(e => e.event === 'finished' && e.sent === 1));
});

test('Batch frequency includes recent campaigns and fails closed when the count is unavailable', async () => {
  for (const [batches, status] of [[3, 429], [undefined, 503], [null, 503]]) {
    stats = { batches };
    assert.equal((await post(marketing, table, { ...selected, subject: 'Quota' })).status, status);
  }
  assert.equal(messages.length, 0);
});

test('A campaign with 1000 recipients can run after two previous campaigns', async t => {
  stats = { batches: 2 };
  const addresses = Array.from({ length: 1000 }, (_, i) => 'member' + i + '@example.org');
  const csv = ['email', ...addresses, addresses[0]].join('\n');
  t.mock.method(Marketing.prototype, 'sleep', async () => {});
  const result = await post(marketing, campaign, { currentPassword, testMode: 'false' }, admin, csv);
  assert.equal(result.status, 200);
  assert.equal(result.value.campaign.total, addresses.length);
  assert.deepEqual(result.req.events, [['campaign', 'ok', {
    campaign: result.value.campaign.id, count: addresses.length,
  }]]);
  await nextTick();
  assert.deepEqual(messages.map(mail => mail.to.address), addresses);
});

test('CSV preview sends only the first message and full campaign keeps chosen template and alias', async () => {
  const fields = { currentPassword, template: 'marketing-default.html', senderEmail: 'fakture@mojradnik.me' };
  const preview = await post(marketing, campaign, { ...fields, testMode: 'true' }, admin, list);
  assert.equal(preview.value.recipient, 'one@example.org');
  assert.equal(messages.length, 1);
  const full = await post(marketing, campaign, { ...fields, testMode: 'false' }, admin,
    'email,firstName\ntest@example.org,<Name>\nTEST@example.org,Duplicate');
  assert.equal(full.value.campaign.recipients, 1);
  await nextTick();
  assert.equal(messages.length, 2);
  assert.equal(messages[1].from.address, fields.senderEmail);
  assert.equal(campaigns.at(-1)[4], fields.template);
  assert.doesNotMatch(messages[1].html, /<Name>/);
});

test('Retry records the actual administrator and only dispatches failed rows', async () => {
  const result = await post(marketing, '/api/marketing/campaigns/4/retry-failed', { currentPassword });
  assert.ok(result.value.newCampaignId);
  await nextTick();
  assert.equal(campaigns.at(-1)[3], admin.id);
  assert.equal(messages[0].to.address, 'retry@example.org');
});

test('Broadcast skips disabled users and escapes text', async () => {
  const result = await post(email, '/broadcast', { currentPassword, subject: 'News', message: 'A < B' });
  assert.equal(result.value.successCount, 1);
  assert.equal(messages[0].to.address, 'member@example.org');
  assert.match(messages[0].html, /A &lt; B/);
  assert.match(messages[0].html, /&lt;name&gt;/);
});

test('Cancellation, unavailable state and SMTP authentication failure stop the queue', async () => {
  const service = new Marketing();
  const rows = [{ email: 'first@example.org' }, { email: 'second@example.org' }];
  cancelled = 1;
  await service.sendBulkMarketingEmailsBackground(rows, 0, 1);
  assert.equal(messages.length, 0);
  cancelled = 0;
  service.checkCampaignCancelled = async () => { throw new Error('offline'); };
  await service.sendBulkMarketingEmailsBackground(rows, 0, 2);
  assert.equal(messages.length, 0);
  simulate = done => done(Object.assign(new Error('fixture'), { code: 'EAUTH' }));
  await new Marketing().sendBulkMarketingEmailsBackground(rows, 0, 3);
  assert.equal(messages.length, 1);
});

test('Test routes share a budget and the audit trail contains no addresses or passwords', async () => {
  const fields = { currentPassword, name: 'Test', email: 'test@example.org' };
  let blocked = false;
  for (const path of ['/test-welcome', '/test-password-reset', single, single, single, single]) {
    const result = await post(path === single ? marketing : email, path, fields);
    if (result.status === 429) { blocked = true; break; }
    assert.equal(result.value.success, true);
  }
  assert.ok(blocked);
  assert.ok(!JSON.stringify(events).includes(currentPassword));
  assert.ok(!JSON.stringify(events).includes('@'));
});

test('An accepted message with unconfirmed database status is never marked for retry', async () => {
  const service = new Marketing();
  let retried = false, stopped = false;
  service.markEmailAsSent = async () => { throw new Error('write unavailable'); };
  service.markEmailAsFailed = async () => { retried = true; };
  service.setCampaignFailed = async () => { stopped = true; };
  await service.sendBulkMarketingEmailsBackground([
    { email: 'first@example.org' }, { email: 'second@example.org' },
  ], 0, 4);
  assert.equal(messages.length, 1);
  assert.equal(stopped, true);
  assert.equal(retried, false);
});

test('Confirmation stays on the local API and is removed from multipart data after use', async () => {
  const vm = require('node:vm');
  const fs = require('node:fs');
  const source = fs.readFileSync(require.resolve('../public/shared/confirm-admin.js'), 'utf8');
  const context = vm.createContext({ URL, FormData, location: new URL('https://local.example.org') });
  vm.runInContext(source, context);
  let calls = 0;
  context.confirmAdminPassword = async () => currentPassword;
  context.fetch = async (url, options) => {
    calls++;
    assert.equal(url.origin, context.location.origin);
    assert.equal(options.redirect, 'error');
    const value = options.body instanceof FormData ? options.body.get('currentPassword')
      : JSON.parse(options.body).currentPassword;
    assert.equal(value, currentPassword);
    return { ok: true };
  };
  const form = new FormData();
  form.set('testMode', 'true');
  const json = { method: 'POST', body: JSON.stringify({ email: 'test@example.org' }) };
  await context.confirmedMailFetch(campaign, { method: 'POST', body: form });
  assert.equal(form.has('currentPassword'), false);
  await context.confirmedMailFetch(single, json);
  assert.ok(!json.body.includes(currentPassword));
  await assert.rejects(context.confirmedMailFetch('https://other.example.org/api/test', json));
  context.confirmAdminPassword = async () => null;
  await assert.rejects(context.confirmedMailFetch(single, json));
  assert.equal(calls, 2);
});

test('CSV keeps quoted names and skips multi-address cells. Invalid input never starts a batch', async () => {
  const csv = 'email,first,last,company\n"person@example.org",First,Last,"Example, ""ME"""\n"one@example.org,two@example.org",Name';
  const rows = new Marketing().loadEmailListFromCSV(Buffer.from(csv));
  assert.equal(rows.length, 1);
  assert.equal(rows[0].companyName, 'Example, "ME"');
  const bad = await post(marketing, campaign, { currentPassword, testMode: 'false' }, admin, 'email\n"broken');
  assert.equal(bad.status, 400);
  assert.equal(messages.length, 0);
});
