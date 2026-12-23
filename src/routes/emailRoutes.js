const diagnostics = require('../utils/diagnostics')(__filename);
// src/routes/emailRoutes.js
const express = require('express');
const router = express.Router();
const { authorizeMail, audit, allowTest, reject, withBatch } = require('../middleware/mailGuard');
const { mailbox, header } = require('../utils/mailSafety');
const { disabled } = require('../middleware/accountSecurity');
const emailService = require('../services/emailService');
const { testConnection } = require('../config/emailConfig');
const { requireRole, ROLES } = require('../middleware/roleAuth');

// Test email konfiguracije
router.get('/test-config', requireRole([ROLES.ADMIN]), async (req, res) => {
  try {
    const isConnected = await testConnection();

    res.json({
      success: isConnected,
      message: isConnected
        ? 'Email konfiguracija je ispravna'
        : 'Greška u email konfiguraciji',
      config: {
        emailUser: process.env.EMAIL_USER || 'nije definisano',
        hasPassword: !!process.env.EMAIL_PASS,
        appUrl: process.env.APP_URL || 'nije definisano',
      },
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: 'Greška pri testiranju email konfiguracije',
    });
  }
});

// Test welcome email
function testMessage(kind) {
  return async (req, res) => {
    const { email, name, userType } = req.body;
    if (!mailbox(email) || !header(name, 120) ||
        (userType && !['firma', 'agencija'].includes(userType))) {
      return reject(res, 'Provjerite ime i email adresu.');
    }
    try {
      const result = kind === 'welcome'
        ? await emailService.sendWelcomeEmail(email.trim(), name, userType || 'firma')
        : await emailService.sendPasswordResetEmail(email.trim(), name, 'test-token-123456');
      audit(req, kind + '-test', { success: result.success });
      if (!result.success) return reject(res, 'Probna poruka nije poslata.', 502);
      return res.json(result);
    } catch {
      return reject(res, 'Greška pri slanju probne poruke.', 502);
    }
  };
}

router.post('/test-welcome', authorizeMail, allowTest, testMessage('welcome'));
router.post('/test-password-reset', authorizeMail, allowTest, testMessage('reset'));

router.post('/broadcast', authorizeMail, async (req, res) => {
  const { subject, message, userType = 'all' } = req.body;
  if (!header(subject) || typeof message !== 'string' || !message.trim() ||
      message.length > 50000 || !['all','admin','agencija','firma'].includes(userType)) {
    return reject(res, 'Provjerite naslov, poruku i grupu primalaca.');
  }
  const { executeQuery } = require('../config/database');
  const users = await executeQuery(
    `SELECT id, email, ime, prezime FROM users WHERE subscription_status <> 'suspended'
     ${userType === 'all' ? '' : 'AND role = ?'}`, userType === 'all' ? [] : [userType]
  );
  return withBatch(req, res, 'broadcast', users.filter(u => !disabled(u.id)), [subject, message], async rows => {
    req.securityEvent?.('broadcast', 'ok', { count: rows.length });
    const details = [];
    for (const user of rows) {
      const result = await emailService.sendBroadcastEmail(user.email,
        `${user.ime || ''} ${user.prezime || ''}`.trim(), subject, message);
      details.push({ email: user.email, success: result.success, message: result.message });
      if (result.authFailed) break;
    }
    const successCount = details.filter(r => r.success).length;
    const failCount = rows.length - successCount;
    res.json({ success: successCount > 0, message: `Poslato: ${successCount}. Neuspješno: ${failCount}.`,
      totalUsers: rows.length, successCount, failCount, details });
    return { sent: successCount, failed: failCount };
  });
});

// Get email filter data (cities, business codes, etc.)
router.get('/filters', requireRole([ROLES.ADMIN]), async (req, res) => {
  try {
    const { executeQuery } = require('../config/database');

    // Get unique cities
    const citiesQuery = `
      SELECT DISTINCT grad as city, COUNT(*) as count 
      FROM emails 
      WHERE grad IS NOT NULL AND grad != '' 
      GROUP BY grad 
      ORDER BY count DESC, grad ASC
    `;

    // Get unique business codes (kd)
    const businessCodesQuery = `
      SELECT DISTINCT kd as code, COUNT(*) as count 
      FROM emails 
      WHERE kd IS NOT NULL AND kd != '' 
      GROUP BY kd 
      ORDER BY count DESC
    `;

    // Get statistics for ranges
    const statsQuery = `
      SELECT 
        MIN(CAST(broj_zaposlenih AS UNSIGNED)) as minEmployees,
        MAX(CAST(broj_zaposlenih AS UNSIGNED)) as maxEmployees,
        MIN(CAST(prihod AS DECIMAL(15,2))) as minRevenue,
        MAX(CAST(prihod AS DECIMAL(15,2))) as maxRevenue,
        COUNT(*) as totalEmails
      FROM emails 
      WHERE broj_zaposlenih IS NOT NULL 
        AND prihod IS NOT NULL
        AND broj_zaposlenih != ''
        AND prihod != ''
    `;

    const [cities, businessCodes, stats] = await Promise.all([
      executeQuery(citiesQuery),
      executeQuery(businessCodesQuery),
      executeQuery(statsQuery),
    ]);

    res.json({
      success: true,
      data: {
        cities: cities || [],
        businessCodes: businessCodes || [],
        stats: stats[0] || {
          minEmployees: 0,
          maxEmployees: 1000,
          minRevenue: 0,
          maxRevenue: 100000000,
          totalEmails: 0,
        },
      },
    });
  } catch (error) {
    diagnostics.error('Error fetching filter data:', error);
    res.status(500).json({
      success: false,
      message: 'Greška pri učitavanju podataka za filtere',
      error: error.message,
    });
  }
});

// Search emails with filters
router.post('/search', requireRole([ROLES.ADMIN]), async (req, res) => {
  try {
    const { executeQuery } = require('../config/database');
    const {
      cities = [],
      businessCodes = [],
      employeeRange = [0, 1000],
      revenueRange = [0, 100000000],
      includeEmployeeFilter = true,
      includeRevenueFilter = true,
      onlyNeverEmailed = false,
      onlyWithEmail = true,
    } = req.body;

    let whereConditions = [];
    let queryParams = [];

    // Filter by cities
    if (cities.length > 0) {
      const cityPlaceholders = cities.map(() => '?').join(',');
      whereConditions.push(`grad IN (${cityPlaceholders})`);
      queryParams.push(...cities);
    }

    // Filter by business codes
    if (businessCodes.length > 0) {
      const codePlaceholders = businessCodes.map(() => '?').join(',');
      whereConditions.push(`kd IN (${codePlaceholders})`);
      queryParams.push(...businessCodes);
    }

    // Filter by employee range
    if (includeEmployeeFilter && employeeRange && employeeRange.length === 2) {
      whereConditions.push(`CAST(broj_zaposlenih AS UNSIGNED) BETWEEN ? AND ?`);
      queryParams.push(employeeRange[0], employeeRange[1]);
    }

    // Filter by revenue range
    if (includeRevenueFilter && revenueRange && revenueRange.length === 2) {
      whereConditions.push(`CAST(prihod AS DECIMAL(15,2)) BETWEEN ? AND ?`);
      queryParams.push(revenueRange[0], revenueRange[1]);
    }

    // Only companies with valid email addresses
    if (onlyWithEmail) {
      whereConditions.push(
        `email IS NOT NULL AND email != '' AND email LIKE '%@%'`
      );
    }

    // Filter by email send history
    if (onlyNeverEmailed) {
      whereConditions.push(
        `id NOT IN (SELECT DISTINCT emails_id FROM marketing_emails WHERE emails_id IS NOT NULL)`
      );
    }

    const whereClause =
      whereConditions.length > 0
        ? `WHERE ${whereConditions.join(' AND ')}`
        : '';

    // Count query
    const countQuery = `
      SELECT COUNT(*) as total
      FROM emails 
      ${whereClause}
    `;

    // Sample or full query based on request
    const { getAllResults = false } = req.body;
    const limitClause = getAllResults ? '' : 'LIMIT 5';

    const resultQuery = `
      SELECT id, naziv as companyName, email, grad as city, 
             kd as businessCode, broj_zaposlenih as employees, 
             prihod as revenue
      FROM emails 
      ${whereClause}
      ORDER BY prihod DESC
      ${limitClause}
    `;

    const [countResult, emailResults] = await Promise.all([
      executeQuery(countQuery, queryParams),
      executeQuery(resultQuery, queryParams),
    ]);

    const totalCount = countResult[0].total;

    const responseData = {
      totalCount,
      filters: {
        cities,
        businessCodes,
        employeeRange,
        revenueRange,
        includeEmployeeFilter,
        includeRevenueFilter,
        onlyNeverEmailed,
        onlyWithEmail,
      },
    };

    if (getAllResults) {
      responseData.allEmails = emailResults || [];
    } else {
      responseData.sampleEmails = emailResults || [];
    }

    res.json({
      success: true,
      data: responseData,
    });
  } catch (error) {
    diagnostics.error('Error searching emails:', error);
    res.status(500).json({
      success: false,
      message: 'Greška pri pretraživanju email adresa',
      error: error.message,
    });
  }
});

module.exports = router;
