const diagnostics = require('../utils/diagnostics')(__filename);
const bcrypt = require('bcrypt');
const crypto = require('node:crypto');
const { executeQuery } = require('../config/database');
const emailService = require('./emailService');
const { permitted, validPassword, passwordMessage, validEmail } =
  require('../middleware/accountSecurity');

const digest = token => crypto.createHash('sha256').update(token).digest('hex');
const invalid = res => res.status(400).json({
  message: 'Nevažeći ili istekli token za reset lozinke.',
});

async function requestPasswordReset(req, res) {
  const email = req.body?.email;
  if (!validEmail(email)) {
    return res.status(400).json({ message: 'Neispravna email adresa.' });
  }
  // Jednaka poruka i vrijeme odgovora, nezavisno od naloga i SMTP-a.
  res.json({
    success: true,
    message: 'Ako nalog ispunjava uslove, dobićete link za reset lozinke.',
  });
  try {
    const [user] = await executeQuery(
      'SELECT id, email, ime, prezime, role, subscription_status, password FROM users WHERE email = ?',
      [email]
    );
    if (!permitted(user) || !validEmail(user.email)) return;
    if (user.role === 'admin') req.securityEvent?.('resetRequest', 'ok', { actor: null, target: user.id });
    const token = crypto.randomBytes(32).toString('hex');
    const hash = digest(token);
    const saved = await executeQuery(
      `UPDATE users SET reset_token = ?, reset_token_expires = DATE_ADD(NOW(), INTERVAL 30 MINUTE)
       WHERE id = ? AND BINARY email = ? AND BINARY password = ? AND role = ?
         AND subscription_status <> 'suspended'`,
      [hash, user.id, user.email, user.password, user.role]
    );
    if (saved.affectedRows !== 1) return;
    try {
      await executeQuery(
        'INSERT INTO password_reset_logs (user_id, email, token, ip_address, user_agent) VALUES (?, ?, ?, ?, ?)',
        [user.id, user.email, hash, req.ip || null, (req.get('User-Agent') || '').slice(0, 512)]
      );
      const sent = await emailService.sendPasswordResetEmail(
        user.email, [user.ime, user.prezime].join(' '), token
      );
      if (!sent?.success) throw new Error('SMTP');
    } catch {
      // Zakašnjela greška ne smije poništiti noviji zahtjev.
      await executeQuery(
        'UPDATE users SET reset_token = NULL, reset_token_expires = NULL WHERE id = ? AND reset_token = ?',
        [user.id, hash]
      );
      await executeQuery(
        "UPDATE password_reset_logs SET status = 'expired' WHERE user_id = ? AND token = ? AND status = 'pending'",
        [user.id, hash]
      );
      diagnostics.error('Slanje linka za reset nije uspjelo.');
    }
  } catch {
    diagnostics.error('Greška pri obradi zahtjeva za reset.');
  }
}

async function resetPassword(req, res) {
  const { token, newPassword, confirmPassword } = req.body || {};
  if (typeof token !== 'string' || !/^[0-9a-f]{64}$/.test(token)) return invalid(res);
  if (!validPassword(newPassword)) return res.status(400).json({ message: passwordMessage });
  if (newPassword !== confirmPassword) {
    return res.status(400).json({ message: 'Lozinke se ne poklapaju.' });
  }

  const hash = digest(token);
  const match = `users u JOIN password_reset_logs l
      ON l.user_id = u.id AND l.token = u.reset_token AND BINARY l.email = BINARY u.email`;
  const active = `u.reset_token = ? AND u.reset_token_expires > NOW()
      AND l.status = 'pending' AND l.used_at IS NULL AND u.subscription_status <> 'suspended'`;
  try {
    const [user] = await executeQuery(
      `SELECT u.id, u.role, u.subscription_status FROM ${match} WHERE ${active}`, [hash]
    );
    if (!permitted(user)) return invalid(res);
    const password = await bcrypt.hash(newPassword, 12);
    // Ista naredba provjerava i troši token, uključujući evidenciju.
    const result = await executeQuery(
      `UPDATE ${match}
       SET u.password = ?, u.reset_token = NULL, u.reset_token_expires = NULL,
           l.status = 'used', l.used_at = NOW()
       WHERE ${active} AND u.id = ? AND u.role = ?`,
      [password, hash, user.id, user.role]
    );
    if (!result.affectedRows) return invalid(res);
    if (user.role === 'admin') req.securityEvent?.('reset', 'ok', { actor: null, target: user.id });
    res.json({ success: true, message: 'Lozinka je promijenjena. Prijavite se novom lozinkom.' });
  } catch {
    res.status(500).json({ message: 'Greška pri resetovanju lozinke.' });
  }
}

module.exports = { requestPasswordReset, resetPassword };
