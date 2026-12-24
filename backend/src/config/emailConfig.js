const diagnostics = require('../utils/diagnostics')(__filename);
// src/config/emailConfig.js
const { mailbox, header } = require('../utils/mailSafety');
const nodemailer = require('nodemailer');

// Email konfiguracija za Gmail sa alias podrškom
const createTransporter = () => {
  if (process.env.SUMMA_LOCAL === 'true') {
    const disabled = async () => {
      throw Object.assign(new Error('Slanje mejlova je isključeno u lokalnom režimu.'), {
        code: 'EMAIL_DISABLED',
      });
    };
    return { sendMail: disabled, verify: disabled, close() {} };
  }
  const transport = nodemailer.createTransport({
    disableFileAccess: true,
    disableUrlAccess: true,
    service: 'gmail',
    auth: {
      user: process.env.EMAIL_USER, // Tvoj Gmail
      pass: process.env.EMAIL_PASS, // App Password ili Gmail lozinka
    },
    // Dozvoli alias adrese u From header-u
    from: process.env.EMAIL_USER,
    // Pool konekcija - maxMessages: 0 = bez limita (ne zatvara konekciju i ne loguje se ponovo)
    pool: true,
    maxConnections: 3,
    maxMessages: 0,
    rateDelta: 1000,
    rateLimit: 2,
  });
  transport.use('compile', (mail, done) => {
    const data = mail.data;
    const address = mailbox(data.to);
    if (!address || data.cc || data.bcc || data.envelope || data.raw ||
        !header(data.subject, 512)) return done(new Error('Neispravna poruka.'));
    data.to = { address };
    done();
  });
  return transport;
};

// Singleton transporter za marketing kampanje (jedan login, jedna konekcija)
let _marketingTransporter = null;
const getMarketingTransporter = () => {
  if (!_marketingTransporter) {
    _marketingTransporter = createTransporter();
  }
  return _marketingTransporter;
};

// Reset singleton (koristiti kada dođe do auth greške)
const resetMarketingTransporter = () => {
  if (_marketingTransporter) {
    _marketingTransporter.close();
    _marketingTransporter = null;
  }
};

// Test konekcije
const testConnection = async () => {
  const transporter = createTransporter();
  try {
    await transporter.verify();
    diagnostics.log('✅ Email konfiguracija je ispravna');
    return true;
  } catch (error) {
    diagnostics.error('Greška u email konfiguraciji');
    return false;
  } finally {
    transporter.close();
  }
};

module.exports = {
  createTransporter,
  getMarketingTransporter,
  resetMarketingTransporter,
  testConnection,
};
