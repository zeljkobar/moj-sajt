'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
process.env.SUMMA_LOCAL = 'true';
const { databaseOptions, sessionCookieName } = require('../src/config/runtime');
const mail = require('../src/config/emailConfig');

test('local development requires the isolated database account and socket', () => {
  const env = {
    SUMMA_LOCAL: 'true', DB_HOST: '127.0.0.1', DB_SOCKET: '/tmp/mysql.sock',
    DB_NAME: 'summaweb_dev', DB_USER: 'summaweb_dev_app', DB_PASSWORD: 'fixture',
  };
  assert.equal(databaseOptions(env).socketPath, env.DB_SOCKET);
  assert.equal(sessionCookieName, 'summa.dev.sid');
  for (const change of [
    { DB_HOST: 'remote.invalid' }, { DB_USER: 'root' }, { DB_NAME: 'other' },
    { DB_SOCKET: '' }, { DB_PASSWORD: '' }, { NODE_ENV: 'production' },
  ]) {
    assert.throws(() => databaseOptions({ ...env, ...change }), /Lokalni režim/);
  }
  const normal = databaseOptions({ ...env, SUMMA_LOCAL: 'false', DB_HOST: 'other.invalid' });
  assert.equal(normal.host, 'other.invalid');
  assert.equal(normal.socketPath, undefined);
});

test('local transactional and marketing mail cannot connect or report delivery', async t => {
  t.after(mail.resetMarketingTransporter);
  for (const transport of [mail.createTransporter(), mail.getMarketingTransporter()]) {
    await assert.rejects(transport.verify(), { code: 'EMAIL_DISABLED' });
    await assert.rejects(transport.sendMail({}), { code: 'EMAIL_DISABLED' });
  }
});
