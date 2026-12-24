const crypto = require('node:crypto');
const bcrypt = require('bcrypt');
const { executeQuery } = require('../config/database');

const { forRequest } = require('../services/adminSessions');
const localKey = crypto.randomBytes(32);
const ids = name => (process.env[name] || '').split(',').map(v => v.trim());
const disabled = id => ids('DISABLED_USER_IDS').includes(String(id));
const validId = id => ['string', 'number'].includes(typeof id) && /^[1-9]\d{0,9}$/.test(String(id)) &&
  Number(id) <= 2147483647;

// Only the original owner may use the admin role. Configuration can revoke
// access but cannot grant it to another ID, even in development or tests.
function approvedAdmin(id) {
  if (!validId(id) || String(id) !== '1' || disabled(id)) return false;
  if (!process.env.ADMIN_USER_IDS) return ['test', 'development'].includes(process.env.NODE_ENV);
  return ids('ADMIN_USER_IDS').includes('1');
}

function permitted(user) {
  if (!user || !validId(user.id) || disabled(user.id) ||
      user.subscription_status === 'suspended') return false;
  return user.role === 'admin' ? approvedAdmin(user.id)
    : ['agencija', 'firma'].includes(user.role);
}

// Samo u serverskom skladištu sesija. Ne izlaži otisak kroz check-auth.
function stamp(user) {
  return crypto.createHmac('sha256', process.env.SESSION_SECRET || localKey)
    .update(JSON.stringify(['session-v1', user.id, user.username, user.email,
      user.role, user.password])).digest('hex');
}

async function startSession(req, account) {
  const { password, ...user } = account;
  const sessions = forRequest(req);
  await sessions.remove(req.session?.ownerHandle);
  await new Promise((resolve, reject) =>
    req.session.regenerate(err => err ? reject(err) : resolve()));
  req.session.user = user;
  req.session.accountStamp = stamp(account);
  if (user.role === 'admin') await sessions.register(req);
  await new Promise((resolve, reject) =>
    req.session.save(err => err ? reject(err) : resolve()));
  return user;
}

// Izvršava se prije svih rutera, uključujući stranice i stare API adrese.
async function refreshSession(req, res, next) {
  const session = req.session;
  if (!session?.user) return next();
  const { id } = session.user;
  try {
    const [current] = validId(id) && session.accountStamp
      ? await executeQuery(
        'SELECT id, username, email, role, password, subscription_status FROM users WHERE id = ?',
        [id]) : [];
    if (!permitted(current) || String(current.id) !== String(id) || session.accountStamp !== stamp(current) ||
        (current.role === 'admin' && !await forRequest(req).active(session))) {
      await forRequest(req).remove(session.ownerHandle);
      delete session.user;
      delete session.accountStamp;
      return session.regenerate(err => err ? next(err) : next());
    }
    const { password, ...fields } = current;
    Object.assign(session.user, fields);
    req.user = session.user;
  } catch {
    return res.status(503).json({ message: 'Provjera naloga trenutno nije dostupna.' });
  }
  next();
}

function adminOnly(req, res, next) {
  const user = req.session?.user;
  if (!user) return res.status(401).json({ error: 'Prijava je obavezna.' });
  if (user.role !== 'admin' || !permitted(user)) {
    return res.status(403).json({ error: 'Potreban je pristup administratora.' });
  }
  req.user = user;
  next();
}

// Provjera trenutne lozinke za osjetljive promjene iz admin panela.
async function confirmAdmin(req, res, next) {
  const pw = req.body?.currentPassword;
  const deny = () => res.status(403).json({ error: 'Potvrdite lozinku administratora.' });
  if (typeof pw !== 'string' || !pw || Buffer.byteLength(pw) > 72 || req.user?.role !== 'admin' ||
      !approvedAdmin(req.user.id)) return deny();
  const [admin] = await executeQuery(
    'SELECT password FROM users WHERE id = ? AND role = ? AND subscription_status <> ?',
    [req.user.id, 'admin', 'suspended']
  );
  if (!admin || !(await bcrypt.compare(pw, admin.password))) return deny();
  next();
}

function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  let origin = req.get('origin');
  if (!origin && req.get('referer')) {
    try { origin = new URL(req.get('referer')).origin; } catch { origin = 'invalid'; }
  }
  const site = req.get('sec-fetch-site');
  // Next rewrites /api to the loopback API and preserves the browser's Origin.
  const localFrontend = process.env.SUMMA_LOCAL === 'true' &&
    process.env.NODE_ENV !== 'production' &&
    ['http://localhost:3001', 'http://127.0.0.1:3001'].includes(origin);
  if ((process.env.NODE_ENV === 'production' && !origin && site !== 'same-origin') ||
      (site && !['same-origin', 'none'].includes(site)) ||
      (origin && !localFrontend && origin !== req.protocol + '://' + req.get('host'))) {
    return res.status(403).json({ message: 'Zahtjev mora doći sa istog sajta.' });
  }
  next();
}

const validPassword = password => typeof password === 'string' &&
  Array.from(password).length >= 12 && Buffer.byteLength(password) <= 72 &&
  password.trim().length > 0;
const passwordMessage = 'Lozinka mora imati najmanje 12 znakova i najviše 72 bajta.';
const validEmail = email => typeof email === 'string' && email.length <= 100 &&
  /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\]+\.[^\s@<>,;:"\\]+$/.test(email);

function validateAccountInput(req, res, next) {
  if (!req.body || Array.isArray(req.body) || typeof req.body !== 'object' ||
      Object.entries(req.body).some(([k, v]) => v != null &&
        typeof v !== 'string' && !(k === 'termsAccepted' && typeof v === 'boolean')) ||
      (typeof req.body.username === 'string' && req.body.username.trim().toLowerCase() === 'admin') ||
      ['role', 'subscription_status', 'created_by_admin', 'reset_token'].some(
        key => Object.hasOwn(req.body, key)) ||
      ['username', 'ime', 'prezime', 'phone', 'telefon'].some(
        key => /[<>\x00-\x1f]/.test(req.body[key] || '')) ||
      ('email' in req.body && !validEmail(req.body.email))) {
    return res.status(400).json({ message: 'Neispravni podaci naloga.' });
  }
  next();
}

function requireNewPassword(req, res, next) {
  if (!validPassword(req.body.password)) {
    return res.status(400).json({ message: passwordMessage, msg: passwordMessage });
  }
  next();
}

module.exports = { confirmAdmin, approvedAdmin, permitted, disabled, validId, startSession,
  refreshSession, adminOnly, sameOrigin, validateAccountInput, requireNewPassword,
  validPassword, passwordMessage, validEmail };
