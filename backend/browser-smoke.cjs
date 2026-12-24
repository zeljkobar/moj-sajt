// Isolated browser test. No SQL connections, real credentials, email or scheduled jobs.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createRequire } = require('node:module');
const { resolve } = require('node:path');
const frontend = createRequire(resolve(__dirname, '../frontend/package.json'));
const { chromium } = frontend('playwright-core');
const password = randomUUID();
Object.assign(process.env, {
  NODE_ENV: 'test',
  SUMMA_LOCAL: 'true',
  PORT: '3101',
  SESSION_SECRET: randomUUID(),
});
const account = {
  id: 31,
  username: 'test_agencija',
  ime: 'Ana',
  role: 'agencija',
  email: 'demo@example.org',
  subscription_status: 'gratis',
  password: require('bcrypt').hashSync(password, 4),
};
const id = require.resolve('./src/config/database');
require.cache[id] = {
  id,
  filename: id,
  loaded: true,
  exports: {
    async executeQuery(sql, params) {
      if (/FROM users/.test(sql)) return [account];
      if (/GROUP BY status/.test(sql))
        return [
          { status: 'aktivan', count: 11 },
          { status: 'nula', count: 1 },
        ];
      if (/as ukupno_radnici/i.test(sql)) return [{ aktivni_radnici: 37 }];
      if (/COUNT\(\*\) as count/.test(sql)) return [{ count: 3 }];
      if (/FROM firme/.test(sql))
        return [
          'Adria',
          'Boka',
          'Crna Gora',
          'Čempres',
          'Delta',
          'Eho',
          'Forum',
          'Gora',
          'Horizont',
          'Jadran',
          'Kamen',
          'Lavanda',
        ].map((naziv, i) => ({
          id: i + 1,
          naziv: naziv + ' DOO',
          pib: '000000' + (i + 10),
          status: i === 3 ? 'nula' : 'aktivan',
          grad: ['Bar', 'Budva', 'Kotor'][i % 3],
        }));
      throw Error('Unexpected fixture query');
    },
  },
};
(async () => {
  let next, api, browser;
  try {
    api = require('./app').listen(3101, '127.0.0.1');
    await once(api, 'listening');
    next = spawn(
      process.execPath,
      [
        'node_modules/next/dist/bin/next',
        'start',
        '-H',
        '127.0.0.1',
        '-p',
        '3001',
      ],
      {
        cwd: '../frontend',
        env: { ...process.env, NODE_ENV: 'production' },
        stdio: 'inherit',
      }
    );
    browser = await chromium.launch({ channel: 'chrome', headless: true });
    for (let i = 0; i < 40; i++) {
      assert.equal(next.exitCode, null);
      try {
        if ((await fetch('http://127.0.0.1:3001/prijava')).ok) break;
      } catch {}
      if (i === 39) throw Error('Next did not start');
      await new Promise(r => setTimeout(r, 250));
    }
    const p = await browser.newPage({ viewport: { width: 1380, height: 850 } });
    p.setDefaultTimeout(7000);
    p.on('response', r => {
      if (r.url().includes('/api/'))
        console.log('API', r.status(), r.url().split('/').pop());
    });
    p.on('pageerror', err =>
      console.log('pageerror', err.message.slice(0, 160))
    );
    await p.goto('http://127.0.0.1:3001/dashboard');
    await p.waitForURL('**/prijava');
    await p.waitForLoadState('networkidle');
    await p.screenshot({ path: '../frontend/.next/login-preview.png' });
    await p.setViewportSize({ width: 375, height: 740 });
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    await p.getByLabel('Korisničko ime').fill(account.username);
    await p.locator('#password').fill(password);
    await p.getByRole('button', { name: 'Prijavi se' }).click();
    await p.waitForURL('**/dashboard');
    await p.getByText('Čempres DOO').waitFor();
    await p.waitForLoadState('networkidle');
    assert.ok(await p.evaluate(() => document.body.scrollWidth <= innerWidth));
    await p.setViewportSize({ width: 1380, height: 850 });
    await p.screenshot({ path: '../frontend/.next/dashboard-preview.png' });
    await p.getByLabel('Sljedeća stranica').click();
    await p.getByText('Lavanda DOO').waitFor();
    await p.getByLabel('Pretraži firme').fill('cempres');
    await p.getByText('Čempres DOO').waitFor();
    assert.equal(await p.locator('tbody tr').count(), 1);
    await p.getByLabel('Status firme').selectOption('aktivan');
    await p.getByText('Nema firmi koje odgovaraju pretrazi.').waitFor();
    await p.getByRole('button', { name: 'Odjava' }).click();
    await p.waitForURL('**/prijava');
    assert.equal(
      (
        await (
          await p.request.get('http://127.0.0.1:3001/api/check-auth')
        ).json()
      ).authenticated,
      false
    );
    console.log('Browser flow OK');
  } finally {
    await browser?.close();
    next?.kill('SIGTERM');
    api?.close();
  }
})()
  .then(() => process.exit(0))
  .catch(e => {
    console.error(e.message);
    process.exit(1);
  });
