'use strict';
const diagnostics = require('../utils/diagnostics')(__filename);

const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isIP } = require('node:net');
const { mailbox } = require('../utils/mailSafety');
const { securityLog } = require('../services/securityLog');
const { createTransporter } = require('../config/emailConfig');

const labels = {
  sessionEnd: 'Prekid druge administratorske prijave',
  login: 'Prijava administratora', logout: 'Odjava administratora',
  resetRequest: 'Zahtjev za reset administratorske lozinke',
  reset: 'Reset administratorske lozinke', password: 'Promjena administratorske lozinke',
  profile: 'Izmjena administratorskog profila', email: 'Promjena mejla administratora',
  userAdd: 'Kreiranje korisnika', userEdit: 'Izmjena korisnika', userDelete: 'Brisanje korisnika',
  role: 'Promjena uloge korisnika', users: 'Pregled korisnika',
  backup: 'Izrada SQL kopije', download: 'Preuzimanje SQL kopije', removal: 'Brisanje SQL kopije',
  backups: 'Pregled SQL kopija', stats: 'Pregled statistike baze', system: 'Sistemske informacije',
  optimize: 'Optimizacija baze', analyze: 'Analiza baze',
  campaign: 'Pokretanje kampanje', broadcast: 'Masovno slanje korisnicima',
  cancel: 'Otkazivanje kampanje', contact: 'Izmjena kontakta', export: 'Izvoz kontakata',
  template: 'Čuvanje šablona', mail: 'Radnja u administraciji mejlova',
  subscription: 'Izmjena pretplata i uplata', reminders: 'Ručna obrada podsjetnika',
  irms: 'Pregled IRMS registra', importCompany: 'Uvoz firme iz IRMS-a',
  payments: 'Pregled uplata', paymentExport: 'Izvoz uplata', subscriptions: 'Pregled pretplata',
  directory: 'Izmjena poslovnog imenika', access: 'Pristup administraciji',
};
const notify = new Set(['sessionEnd', 'login', 'resetRequest', 'reset', 'password', 'profile', 'email',
  'userAdd', 'userDelete', 'role', 'backup', 'download', 'removal', 'campaign', 'broadcast', 'export', 'paymentExport']);
const routes = new Map([
  ['POST /api/admin/security/sessions/revoke', 'sessionEnd'],
  ['POST /api/irms/search-entities', 'irms'], ['POST /api/irms/existing-pibs', 'irms'],
  ['POST /api/irms/import-company', 'importCompany'], ['GET /api/admin/payments/export', 'paymentExport'],
  ['GET /api/email/test-config', 'mail'], ['GET /api/admin/imenik', 'access'],
  ['POST /api/email/broadcast', 'broadcast'], ['POST /api/marketing/campaign', 'campaign'],
  ['POST /api/email-admin/table/launch-campaign', 'campaign'],
  ['GET /logout', 'logout'], ['POST /api/logout', 'logout'],
  ['POST /api/users', 'userAdd'], ['GET /api/users', 'users'],
  ['GET /api/admin/users', 'users'], ['POST /api/admin/contracts/reminders/run', 'reminders'],
  ['GET /api/admin/database/stats', 'stats'], ['GET /api/admin/database/backups', 'backups'],
  ['POST /api/admin/database/backup', 'backup'], ['POST /api/admin/system/info', 'system'],
  ['POST /api/admin/database/analyze', 'analyze'], ['POST /api/admin/database/optimize', 'optimize'],
  ['POST /api/email-admin/export-csv', 'export'], ['POST /api/marketing/save-template', 'template'],
]);

function action(req) {
  const url = req.path.toLowerCase().replace(/\/$/, '');
  const key = req.method + ' ' + url;
  if (routes.has(key)) return [routes.get(key)];
  if (key.startsWith('GET /api/email-admin/download-clean-file/')) return ['export'];
  if (key.startsWith('GET /api/admin/payments')) return ['payments'];
  if (url.startsWith('/api/admin/subscription/')) {
    const target = url.match(/\/(?:users|notify|history|info)\/(\d+)$/)?.[1];
    return [req.method === 'GET' ? 'subscriptions' : 'subscription', target];
  }
  const user = url.match(/^\/api\/(?:admin\/)?users\/(\d+)(\/role|\/details)?$/);
  if (user) {
    const name = user[2] === '/role' ? 'role' :
      ({ GET: 'users', DELETE: 'userDelete', PUT: 'userEdit' })[req.method];
    if (name) return [name, user[1]];
  }
  if (/^\/api\/admin\/database\/backup\/[^/]+\/download$/.test(url)) return ['download'];
  if (/^DELETE \/api\/admin\/database\/backup\/[^/]+$/.test(key)) return ['removal'];
  if (url.startsWith('/api/marketing/cancel-campaign/')) return ['cancel'];
  if (key.startsWith('PUT /api/email-admin/table/company/')) return ['contact'];
  if (!['GET', 'HEAD'].includes(req.method)) {
    if (url.startsWith('/api/admin/imenik/')) return ['directory'];
    if (/^\/api\/(?:marketing|email-admin|email)\//.test(url)) return ['mail'];
  }
  return [];
}

const number = value => Number.isSafeInteger(Number(value)) && Number(value) > 0 ? Number(value) : undefined;

function smtpSettings() {
  // Never use the profile, request body, reset address or a campaign recipient.
  const address = mailbox(process.env.EMAIL_USER);
  if (process.env.NODE_ENV === 'production' && address && process.env.EMAIL_PASS) return address;
}

let transporter;
function deliver(address, row, repeated) {
  transporter ||= createTransporter();
  const when = new Date(row.time).toLocaleString('sr-Latn-ME', { timeZone: 'Europe/Podgorica' });
  const title = repeated ? 'Više odbijenih pokušaja pristupa' : labels[row.event];
  return transporter.sendMail({
    from: address, to: address, subject: 'Summa Summarum | ' + title,
    text: [
      title, repeated && 'Najmanje tri odbijena pokušaja u posljednjih 15 minuta.',
      repeated && 'Posljednja radnja je ' + labels[row.event].toLowerCase() + '.',
      row.outcome === 'aborted' && 'Prenos je prekinut. Dio podataka je možda već poslat.',
      row.actor && 'Nalog ID ' + row.actor,
      'Vrijeme u Crnoj Gori ' + when, 'IP adresa ' + (row.ip || 'nepoznata'),
      row.target && 'Ciljni nalog ID ' + row.target,
      row.role && 'Nova uloga ' + row.role,
      row.campaign && 'Kampanja ID ' + row.campaign,
      row.count && 'Broj primalaca ' + row.count,
      '', 'Ako ne prepoznajete ovu aktivnost, odmah provjerite nalog i evidenciju u meniju Administrator → Bezbjednost.',
    ].filter(Boolean).join('\n'),
  });
}

function createSecurity({ log, settings = smtpSettings, send = deliver, now = Date.now }) {
  const failures = [];
  let lastWarning = -Infinity;
  let pending = 0;

  function record(...args) {
    try {
      capture(...args);
    } catch {
      diagnostics.error('Bezbjednosni događaj nije zabilježen.');
    }
  }

  function capture(req, event, outcome = 'ok', extra = {}) {
    if (!Object.hasOwn(labels, event)) return;
    const ts = now();
    const row = {
      id: randomUUID(), time: new Date(ts).toISOString(), event, outcome,
      ip: isIP(req.ip) ? req.ip : null,
      actor: number(extra.actor), target: number(extra.target),
      campaign: number(extra.campaign), count: number(extra.count),
      role: event === 'role' && outcome === 'ok' && ['firma', 'agencija'].includes(extra.role)
        ? extra.role : undefined,
    };
    let repeated = false;
    if (outcome === 'denied') {
      failures.push(ts);
      if (failures.length > 3) failures.shift();
      const windowMs = 15 * 60 * 1000;
      if (failures.length === 3 && ts - failures[0] <= windowMs && ts - lastWarning >= windowMs) {
        repeated = true;
        lastWarning = ts;
      }
    }
    const alert = repeated || (event === 'download' && outcome === 'aborted') || (outcome === 'ok' && notify.has(event));
    const address = alert && settings();
    row.alert = !alert ? 'none' : !address ? 'unconfigured' : pending >= 20 ? 'busy' : 'pending';
    log.write(row);
    if (row.alert !== 'pending') return;
    // Independent transport. Never delay login, retry a business action or send a campaign again.
    pending++;
    const finish = delivery => {
      pending--;
      log.write({ id: row.id, delivery, time: new Date(now()).toISOString() });
    };
    Promise.resolve().then(() => send(address, row, repeated)).then(
      result => finish(result?.accepted?.length ? 'accepted' : 'failed'),
      () => finish('failed')
    );
  }

  function observe(req, res, next) {
    const [event, target] = action(req);
    let recorded = false;
    // Called at the actual state change, including resets after the HTTP response.
    req.securityEvent = (name, outcome, details) => {
      recorded = true;
      record(req, name, outcome, { actor: req.user?.id, ...details });
    };
    const guarded = /^\/api\/(?:admin|marketing|email-admin|email)(?:\/|$)/i.test(req.path);
    const profile = /^\/api\/users\/(profile|change-password)\/?$/i.exec(req.path);
    if (event || guarded || profile) {
      const complete = aborted => {
        if (recorded) return;
        recorded = true;
        // refreshSession populates req.user later, after the origin check.
        const actor = req.user?.id;
        const owner = String(actor) === '1' && req.user?.role === 'admin';
        if (profile && !owner) return;
        const code = res.statusCode;
        const denied = [401, 403, 429].includes(code);
        if (!denied && (!owner || (!event && !profile))) return;
        const name = profile ? (profile[1].toLowerCase() === 'profile' ? 'profile' : 'password') : event;
        if (event === 'logout' && !owner) return;
        const outcome = aborted ? 'aborted' : denied ? 'denied' : code >= 400 ? 'failed' : 'ok';
        // Campaign and profile success can only be reported by their controllers (e.g. skip previews).
        if (outcome === 'ok' && (profile || ['campaign', 'broadcast'].includes(event))) return;
        record(req, name || 'access', outcome, { actor, target, role: req.body?.role });
      };
      res.once('finish', () => complete(false));
      res.once('close', () => complete(true));
    }
    next();
  }

  async function overview(req, res) {
    res.set('Cache-Control', 'private, no-store');
    try {
      const { events, incomplete } = await log.recent();
      const visible = events.filter(row => Object.hasOwn(labels, row.event));
      res.json({
        configured: Boolean(settings()), incomplete: incomplete || visible.length !== events.length,
        events: visible.map(({ time, event, outcome, actor, target, ip, campaign, count, role, alert }) =>
          ({ time, event, label: labels[event], outcome, actor, target, ip, campaign, count, role, alert })),
      });
    } catch {
      res.status(503).json({ error: 'Evidencija trenutno nije dostupna.' });
    }
  }
  return { observe, overview };
}

module.exports = { createSecurity, ...createSecurity({
  log: securityLog(path.join(__dirname, '../../logs')),
}) };
