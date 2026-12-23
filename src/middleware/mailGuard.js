'use strict';

const { createHash } = require('node:crypto');
const { adminOnly, confirmAdmin } = require('./accountSecurity');
const { exportConfirmation } = require('./rateLimiting');
const { executeQuery } = require('../config/database');
const { logInfo } = require('../utils/logger');
const { mailbox } = require('../utils/mailSafety');

function audit(req, event, fields = {}) {
  logInfo('Ručno slanje', { event, userId: req.user.id, ip: req.ip, ...fields });
}

const authorizeMail = [adminOnly, exportConfirmation, async (req, res, next) => {
  let approved = false;
  try {
    await confirmAdmin(req, res, () => { approved = true; });
  } finally {
    if (req.body) delete req.body.currentPassword;
    if (!approved) audit(req, 'confirmation-denied');
  }
  if (approved) next();
}];

function reject(res, message, status = 400) {
  return res.status(status).json({ success: false, error: message, message });
}

const quarter = 15 * 60 * 1000;
const day = 24 * 60 * 60 * 1000;
const limit = Number(process.env.MARKETING_DAILY_LIMIT || 500);
let tests = [];
let broadcasts = [];
let busy = false;
const recent = new Map();

function allowTest(req, res, next) {
  const now = Date.now();
  tests = tests.filter(t => now - t < quarter);
  if (tests.length >= 5) {
    audit(req, 'test-limit');
    return reject(res, 'Dozvoljeno je do 5 probnih slanja za 15 minuta.', 429);
  }
  tests.push(now);
  audit(req, 'test-requested', { count: 1 });
  next();
}

function uniqueRecipients(rows) {
  const seen = new Map();
  for (const row of rows) {
    const email = mailbox(row.email);
    if (email && !seen.has(email.toLowerCase())) seen.set(email.toLowerCase(), { ...row, email });
  }
  return [...seen.values()];
}

// One application process. Hold the reservation until the background job ends,
// including time after the HTTP response. Campaign totals survive restarts.
async function withBatch(req, res, kind, rows, content, send) {
  const recipients = uniqueRecipients(rows);
  const count = recipients.length;
  const note = (event, extra) => audit(req, event, { kind, count, ...extra });
  const stop = (reason, message, code = 429) => {
    note(reason);
    return reject(res, message, code);
  };
  if (!count) return stop('empty', 'Nema ispravnih adresa za slanje.', 400);
  if (busy) return stop('busy', 'Drugo masovno slanje je u toku.', 409);
  busy = true;
  try {
    const now = Date.now();
    for (const [id, t] of recent) if (now - t >= quarter) recent.delete(id);
    const key = createHash('sha256').update(JSON.stringify([
      content, recipients.map(r => r.email.toLowerCase()).sort(),
    ])).digest('hex');
    if (recent.has(key)) return stop('duplicate', 'Isto slanje je već pokrenuto u posljednjih 15 minuta.', 409);
    broadcasts = broadcasts.filter(b => now - b.time < day);
    const [stats] = await executeQuery(`
      SELECT COALESCE(SUM(total_recipients), 0) AS recipients,
             COUNT(CASE WHEN created_at >= NOW() - INTERVAL 15 MINUTE THEN 1 END) AS batches
      FROM marketing_campaigns WHERE created_at >= NOW() - INTERVAL 1 DAY`);
    const batches = Number(stats.batches) + broadcasts.filter(b => now - b.time < quarter).length;
    const total = Number(stats.recipients) + broadcasts.reduce((n, b) => n + b.count, count);
    if (!Number.isSafeInteger(total) || !Number.isSafeInteger(batches) ||
        !Number.isSafeInteger(limit) || limit < 1) throw new Error('Invalid mail quota');
    if (batches >= 3) return stop('batch-limit', 'Dozvoljena su do 3 masovna slanja za 15 minuta.');
    if (total > limit) return stop('recipient-limit', `Prekoračen limit od ${limit} primalaca za 24 sata.`);
    note('accepted');
    if (kind === 'broadcast') broadcasts.push({ time: now, count });
    recent.set(key, now);
    const outcome = await send(recipients);
    note('finished', outcome);
  } catch {
    note('failed');
    if (!res.headersSent) return reject(res, 'Slanje nije završeno. Provjerite status prije ponavljanja.', 503);
  } finally {
    busy = false;
  }
}

module.exports = { authorizeMail, audit, allowTest, reject, uniqueRecipients, withBatch };
