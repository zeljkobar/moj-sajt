// Isolated fixtures only. No HTTP listener, database or mail transport.
const test = require('node:test');
const assert = require('node:assert/strict');
const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
process.env.ADMIN_USER_IDS = '1';
process.env.DISABLED_USER_IDS = '987';
process.env.APP_URL = 'https://example.org';
process.env.SESSION_SECRET = crypto.randomBytes(32).toString('hex');

const phrase = crypto.randomBytes(18).toString('hex');
const admin = { id: 1, role: 'admin', username: 'admin', subscription_status: 'gratis',
  email: 'user@example.com', password: bcrypt.hashSync(phrase, 4), ime: 'Demo', prezime: 'Test' };
const firm = { ...admin, role: 'firma', id: 2, username: 'firm' };
let query, deliver;

function substitute(path, exports) {
  const filename = require.resolve(path);
  require.cache[filename] = { id: filename, filename, loaded: true, exports };
}
substitute('../src/config/database', { executeQuery: (...args) => query(...args) });
substitute('../src/config/emailConfig', {
  createTransporter: () => ({ sendMail: mail => deliver(mail) })
});
substitute('../src/utils/logger', { logError() {}, logWarning() {}, logInfo() {} });
const security = require('../src/middleware/accountSecurity');
const users = require('../src/routes/userRoutes');
const admins = require('../src/routes/adminRoutes');
const auth = require('../src/controllers/authController');
const authRoutes = require('../src/routes/authRoutes');
const { requestPasswordReset, resetPassword } = require('../src/services/passwordReset');
const service = require('../src/services/emailService');

test.beforeEach(() => {
  query = () => assert.fail('Unexpected database access');
  deliver = () => assert.fail('Unexpected mail');
});

function session() {
  return {
    regenerate(callback) { this.regenerated = true; callback(); },
    save(callback) { callback(); },
  };
}

function response() {
  return { statusCode: 200, status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; } };
}

// Pass requests through the real routers in memory.
function dispatch(router, method, url, user, body = {}) {
  return new Promise((resolve, reject) => {
    const req = { method, url, originalUrl: '/api' + url, headers: {},
      session: { ...session(), user }, body, ip: '127.0.0.1',
      get: () => undefined, app: { get: () => false } };
    const res = Object.assign(new (require('node:events').EventEmitter)(), response());
    res.json = data => {
      res.emit('finish');
      resolve({ status: res.statusCode, data });
    };
    router.handle(req, res, err => reject(err || new Error('Unhandled route')));
  });
}

test('Account administration requires sign-in and a permitted admin ID', async () => {
  for (const [method, path] of [['GET', '/'], ['POST', '/'], ['GET', '/2'],
    ['PUT', '/2'], ['DELETE', '/2']]) {
    assert.equal((await dispatch(users, method, path)).status, 401);
    for (const user of [firm, { ...admin, id: 3 }, { ...firm, role: 'agencija' }]) {
      assert.equal((await dispatch(users, method, path, user)).status, 403);
    }
  }
  assert.equal((await dispatch(admins, 'GET', '/users', firm)).status, 403);
  query = async () => [ { id: 2 } ];
  assert.equal((await dispatch(users, 'GET', '/', admin)).status, 200);
  assert.equal((await dispatch(users, 'GET', '/current', firm)).status, 200);
});

test('Protected accounts cannot be edited or deleted through generic routes', async () => {
  query = async () => [{ password: admin.password }];
  for (const id of [1, 987]) {
    for (const router of [users, admins]) {
      const path = router === users ? '/' + id : '/users/' + id;
      const r = await dispatch(router, 'DELETE', path, admin, { currentPassword: phrase });
      assert.equal(r.status, 403);
    }
  }
  assert.equal((await dispatch(admins, 'PUT', '/users/1/role', admin)).status, 403);
});

test('Role changes require fresh confirmation and obey the admin allowlist', async () => {
  let writes = 0;
  query = async (sql, args) => {
    if (sql.startsWith('SELECT password')) return [{ password: admin.password }];
    assert.match(sql, /role <> 'admin'/);
    assert.match(sql, /reset_token = NULL/);
    assert.equal(args[0], 'agencija');
    writes++;
    return { affectedRows: 1 };
  };
  const change = body => dispatch(admins, 'PUT', '/users/2/role', admin, body);
  assert.equal((await change({ role: 'agencija' })).status, 403);
  assert.equal((await change({ role: 'admin', currentPassword: phrase })).status, 403);
  assert.equal((await change({ role: 'agencija', currentPassword: phrase })).status, 200);
  assert.equal(writes, 1);
});

test('Login rotates the session, never returns the password, and preserves domain rules', async () => {
  for (const [account, domainType, code] of [
    [admin, 'summasummarum', 200], [firm, 'mojradnik', 200],
    [firm, 'prijaviradnika', 200], [firm, 'summasummarum', 403],
    [{ ...firm, role: 'agencija' }, 'summasummarum', 200],
    [{ ...firm, subscription_status: 'expired' }, 'mojradnik', 403],
    [{ ...admin, id: 987 }, 'summasummarum', 401],
    [{ ...admin, subscription_status: 'suspended' }, 'summasummarum', 401],
  ]) {
    query = async () => [account];
    const req = { session: session(), domainType, body: { username: account.username, password: phrase } };
    const res = response();
    const events = [];
    req.securityEvent = (...args) => events.push(args);
    await auth.login(req, res);
    if (account === admin) assert.deepEqual(events, [['login', 'ok', { actor: 1 }]]);
    else if (account.id === 1) assert.deepEqual(events, [['login', 'denied', { actor: null, target: 1 }]]);
    else assert.deepEqual(events, []);
    assert.equal(res.statusCode, code);
    if (code === 200) {
      assert.ok(req.session.regenerated && req.session.accountStamp);
      assert.equal(res.body.user.password, undefined);
      assert.equal(res.body.user.accountStamp, undefined);
    }
  }
});

test('Old sessions stop working after credential, email, role or suspension changes', async () => {
  for (const patch of [{ password: 'changed' }, { email: 'updated@example.com' },
      { role: 'firma' }, { subscription_status: 'suspended' }]) {
    const req = { session: session() };
    await security.startSession(req, admin);
    query = async () => [{ ...admin, ...patch }];
    await security.refreshSession(req, response(), err => assert.ifError(err));
    assert.equal(req.session.user, undefined);
  }
});

test('Session checks fail closed on database error', async () => {
  const req = { session: session() };
  await security.startSession(req, admin);
  const res = response();
  await security.refreshSession(req, res, () => assert.fail());
  assert.equal(res.statusCode, 503);
});

test('Profile update is scoped to the signed-in ID and needs the current password', async () => {
  let writes = 0;
  query = async (sql, args) => {
    if (sql.startsWith('SELECT password')) return [firm];
    if (sql.startsWith('SELECT id')) return [];
    assert.match(sql, /WHERE id = \? AND BINARY password/);
    assert.equal(args[6], firm.id);
    assert.match(sql, /reset_token_expires/);
    writes++;
    return { affectedRows: 1 };
  };
  const body = { ime: 'First', prezime: 'Last', email: 'new@example.com', currentPassword: 'wrong' };
  const req = { body, session: session() };
  await security.startSession(req, firm);
  const ctrl = require('../src/controllers/userController');
  const failed = response();
  await ctrl.updateProfile(req, failed);
  assert.equal(failed.statusCode, 400);
  body.currentPassword = phrase;
  const ok = response();
  await ctrl.updateProfile(req, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(req.session.user.email, body.email);
  assert.equal(writes, 1);
});

test('Reset delivery goes to the saved address, only a digest is stored', async t => {
  let actual, saved, logged;
  query = async (sql, args) => {
    if (sql.startsWith('SELECT')) return [firm];
    if (sql.startsWith('INSERT')) logged = args[2];
    else { saved = args[0]; assert.match(sql, /INTERVAL 30 MINUTE/); }
    return { affectedRows: 1 };
  };
  t.mock.method(service, 'sendPasswordResetEmail', async (email, name, token) => {
    actual = { email, token };
    return { success: true };
  });
  const req = { body: { email: 'USER@example.com' }, get() {} };
  const res = response();
  await requestPasswordReset(req, res);
  assert.equal(actual.email, firm.email);
  assert.equal(saved, crypto.createHash('sha256').update(actual.token).digest('hex'));
  assert.equal(logged, saved);
  for (const rows of [[], [{ ...firm, id: 987 }], [{ ...admin, id: 4 }],
    [{ ...admin, subscription_status: 'suspended' }]]) {
    query = async () => rows;
    const other = response();
    await requestPasswordReset(req, other);
    assert.deepEqual(other.body, res.body);
  }
  assert.equal(service.sendPasswordResetEmail.mock.callCount(), 1);
});

test('Only owner reset requests and a completed password change trigger owner notifications', async t => {
  const events = [];
  const securityEvent = (...args) => events.push(args);
  let token;
  t.mock.method(service, 'sendPasswordResetEmail', async (to, name, value) => {
    token = value;
    return { success: true };
  });
  const req = { body: { email: admin.email }, get() {}, securityEvent };
  query = async () => [];
  await requestPasswordReset(req, response());
  assert.deepEqual(events, []);
  query = async sql => sql.startsWith('SELECT') ? [admin] : { affectedRows: 1 };
  await requestPasswordReset(req, response());
  assert.deepEqual(events, [['resetRequest', 'ok', { actor: null, target: 1 }]]);
  const newPassword = phrase + 'new';
  const change = { body: { token, newPassword, confirmPassword: newPassword }, securityEvent };
  const res = response();
  await resetPassword(change, res);
  assert.equal(res.statusCode, 200);
  query = async () => [];
  await resetPassword(change, response());
  assert.deepEqual(events.slice(1), [['reset', 'ok', { actor: null, target: 1 }]]);
});

test('Password reset atomically consumes a pending token even with concurrent submissions', async () => {
  let used = false;
  const token = crypto.randomBytes(32).toString('hex');
  const digest = crypto.createHash('sha256').update(token).digest('hex');
  const password = phrase + 'new';
  query = async (sql, args) => {
    assert.match(sql, /BINARY l.email = BINARY u.email/);
    assert.match(sql, /reset_token_expires > NOW\(\)/);
    assert.match(sql, /l.status = 'pending'/);
    if (sql.startsWith('SELECT')) return [firm];
    assert.match(sql, /UPDATE users u JOIN password_reset_logs/);
    assert.match(sql, /u.reset_token = NULL/);
    assert.deepEqual(args.slice(1), [digest, firm.id, firm.role]);
    if (used) return { affectedRows: 0 };
    used = true;
    return { affectedRows: 2 };
  };
  const attempt = async () => {
    const res = response();
    await resetPassword({ body: { token, newPassword: password, confirmPassword: password } }, res);
    return res.statusCode;
  };
  assert.deepEqual((await Promise.all([attempt(), attempt()])).sort(), [200, 400]);
  query = async () => [];
  assert.equal(await attempt(), 400);
});

test('Reset message uses a trusted HTTPS origin and keeps the token out of the URL query', async () => {
  process.env.APP_URL = 'https://example.org';
  let message;
  deliver = async mail => { message = mail; return { messageId: 'fixture' }; };
  const token = crypto.randomBytes(32).toString('hex');
  await service.sendPasswordResetEmail(firm.email, 'Test', token);
  assert.ok(message.html.includes('https://example.org/reset-password.html#token=' + token));
  assert.ok(!message.html.includes('?token='));
});

test('Origin checks reject cross-site changes and allow the same origin', () => {
  for (const origin of ['https://example.org', 'https://other.example.org']) {
    const req = { method: 'PUT', protocol: 'https', get: k => ({ origin, host: 'example.org' })[k] };
    let allowed = false;
    security.sameOrigin(req, response(), () => { allowed = true; });
    assert.equal(allowed, origin === 'https://example.org');
  }
});

test('New password policy counts UTF-8 bytes for bcrypt', () => {
  assert.ok(security.validPassword('ž'.repeat(36)));
  assert.ok(!security.validPassword('ž'.repeat(37)));
  assert.ok(!security.validPassword('a'.repeat(11)));
});

test('Admin can log in but registration cannot claim the reserved name or role', async () => {
  query = async () => [admin];
  const result = await dispatch(authRoutes, 'POST', '/login', null, {
    username: admin.username, password: phrase,
  });
  assert.equal(result.status, 200);
  assert.equal(result.data.user.id, admin.id);
  for (const body of [{ username: 'Admin' }, { role: 'admin' }, { userType: 'admin' }]) {
    const rejection = await dispatch(authRoutes, 'POST', '/register', null,
      { ...body, password: phrase });
    assert.equal(rejection.status, 400);
  }
});

test('Existing agency and company registration forms are accepted', async () => {
  for (const userType of ['firma', 'agencija']) {
    let assigned;
    query = async (sql, args) => {
      if (sql.startsWith('SELECT username')) return [];
      assigned = args.at(-1);
      return { insertId: 123 };
    };
    deliver = async () => ({ messageId: 'fixture' });
    const result = await dispatch(authRoutes, 'POST', '/register', null, {
      username: 'demo_test', email: 'new@example.com', phone: '01234567',
      ime: 'Test', prezime: 'Korisnik', password: phrase, passwordConfirm: phrase,
      jmbg: '0000000000000', address: null, userType,
    });
    assert.equal(result.status, 200);
    assert.equal(assigned, userType);
  }
});

test('Login distinguishes unavailable storage from an unknown account', async () => {
  const req = {body: {username:'sample', password:phrase}};
  query = async () => { throw new Error('Private database detail'); };
  const failed = response();
  await auth.login(req, failed);
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failed.body.message, /Private database detail/);
  query = async () => [];
  const unknown = response();
  await auth.login(req, unknown);
  assert.equal(unknown.statusCode, 401);
});
