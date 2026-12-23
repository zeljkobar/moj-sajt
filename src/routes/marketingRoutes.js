const diagnostics = require('../utils/diagnostics')(__filename);
const express = require('express');
const fs = require('fs');
const path = require('path');
const { adminOnly } = require('../middleware/accountSecurity');
const { contactUpload } = require('../middleware/contactUpload');
const { readFile, saveResult, getResult, csvCell, generate } = require('../services/contactFiles');
const { joinCompanies, uniqueCompanies, importCompanies } = require('../services/contactImport');
const { executeQuery } = require('../config/database');
const { authMiddleware } = require('../middleware/auth');
const { requireRole, ROLES } = require('../middleware/roleAuth');
const MarketingEmailService = require('../../marketing-email');
const { searchByPIB } = require('../services/irmsApiClient');

const { authorizeMail, audit, allowTest, reject, withBatch } = require('../middleware/mailGuard');
const { mailbox, header, senderAllowed, templateFile } = require('../utils/mailSafety');
const router = express.Router();
const ROOT_DIR = path.join(__dirname, '..', '..');
const irmsUpdateJobs = new Map();

const EMAIL_TABLE_FILTER_FIELDS = [
  'id',
  'pib',
  'naziv',
  'oblik_organizacije',
  'grad',
  'kd',
  'email',
  'telefon',
  'broj_zaposlenih',
  'prihod',
  'datum_registracije',
  'created_at',
  'updated_at',
  'mail_knjigovodje',
];

function buildEmailTableWhereClause(source = {}, options = {}) {
  const prefix = options.prefix || 'filter_';
  const whereConditions = [];
  const queryParams = [];

  EMAIL_TABLE_FILTER_FIELDS.forEach(field => {
    const prefixed = source[`${prefix}${field}`];
    const direct = source[field];
    const rawValue = prefixed !== undefined ? prefixed : direct;
    const value = String(rawValue || '').trim();

    if (!value) return;

    if (value.toLowerCase() === '=prazno') {
      whereConditions.push(
        `(${field} IS NULL OR TRIM(CAST(${field} AS CHAR)) = '')`
      );
      return;
    }

    if (value.toLowerCase() === '=ima') {
      whereConditions.push(
        `(${field} IS NOT NULL AND TRIM(CAST(${field} AS CHAR)) != '')`
      );
      return;
    }

    if (field === 'id') {
      whereConditions.push('CAST(id AS CHAR) LIKE ?');
      queryParams.push(`%${value}%`);
      return;
    }

    whereConditions.push(`COALESCE(CAST(${field} AS CHAR), '') LIKE ?`);
    queryParams.push(`%${value}%`);
  });

  const whereClause =
    whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : '';

  return { whereClause, queryParams };
}

function normalizeText(value) {
  return String(value || '').trim();
}

function normalizeCity(cityRaw) {
  const city = normalizeText(cityRaw);
  if (!city) return '';
  return city.split(',')[0].trim();
}

function normalizeKd(activityRaw) {
  const activity = normalizeText(activityRaw);
  if (!activity) return '';

  const leadingCode = activity.match(/^(\d{3,6})\b/);
  if (leadingCode) return leadingCode[1];

  return activity.split(',')[0].trim();
}

function normalizePibValue(value) {
  const digitsOnly = normalizeText(value).replace(/\D/g, '');
  if (!digitsOnly) return '';
  return digitsOnly.length === 7 ? `0${digitsOnly}` : digitsOnly;
}

async function findExistingEmailPibs(pibs = []) {
  if (!Array.isArray(pibs) || pibs.length === 0) return new Set();

  const existing = new Set();
  const chunkSize = 500;

  for (let i = 0; i < pibs.length; i += chunkSize) {
    const chunk = pibs.slice(i, i + chunkSize);
    if (!chunk.length) continue;

    const placeholders = chunk.map(() => '?').join(', ');
    const rows = await executeQuery(
      `SELECT DISTINCT TRIM(pib) AS pib FROM emails WHERE TRIM(pib) IN (${placeholders})`,
      chunk
    );

    rows.forEach(row => {
      const normalized = normalizePibValue(row?.pib);
      if (normalized) existing.add(normalized);
    });
  }

  return existing;
}

function normalizeOrganizationType(legalStatusRaw) {
  const raw = normalizeText(legalStatusRaw);
  if (!raw) return '';

  const normalized = raw
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (normalized === 'doo') return 'DOO';
  if (normalized === 'ad') return 'AD';

  if (
    normalized.includes('drustvo sa ogranicenom odgovornoscu') ||
    normalized.includes('drustvo s ogranicenom odgovornoscu') ||
    normalized.includes('drustvo sa ogranicenom odgovornoscu doo') ||
    normalized.includes('drustvo s ogranicenom odgovornoscu doo')
  ) {
    return 'DOO';
  }

  if (
    normalized.includes('akcionarsko drustvo') ||
    normalized.includes('akcionarsko društvo')
  ) {
    return 'AD';
  }

  if (normalized.includes('preduzetnik')) {
    return 'PREDUZETNIK';
  }

  if (normalized.includes('ortačko') || normalized.includes('ortacko')) {
    return 'OD';
  }

  if (normalized.includes('komanditno')) {
    return 'KD';
  }

  return raw.toUpperCase();
}

function normalizeDateValue(dateRaw) {
  const raw = normalizeText(dateRaw);
  if (!raw) return '';

  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }

  const dotFormat = raw.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})\.?$/);
  if (dotFormat) {
    const day = dotFormat[1].padStart(2, '0');
    const month = dotFormat[2].padStart(2, '0');
    const year = dotFormat[3];
    return `${year}-${month}-${day}`;
  }

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    return parsed.toISOString().slice(0, 10);
  }

  return '';
}

const IRMS_UPDATABLE_FIELDS = {
  naziv: {
    extractValue: irmsData =>
      normalizeText(irmsData.name || irmsData.legalName),
  },
  oblik_organizacije: {
    extractValue: irmsData =>
      normalizeOrganizationType(
        normalizeText(
          irmsData.legalForm ||
            irmsData.rawData?.legalStatus ||
            irmsData.rawData?.legalStatusDisplayName
        )
      ),
  },
  grad: {
    extractValue: irmsData => normalizeCity(irmsData.city),
  },
  kd: {
    extractValue: irmsData => normalizeKd(irmsData.activity),
  },
  email: {
    extractValue: irmsData => normalizeText(irmsData.email),
  },
  telefon: {
    extractValue: irmsData => normalizeText(irmsData.phone),
  },
  broj_zaposlenih: {
    extractValue: irmsData =>
      normalizeText(
        irmsData.rawData?.numberOfEmployees ||
          irmsData.rawData?.employeesNumber ||
          irmsData.rawData?.employees ||
          irmsData.rawData?.employeeCount ||
          irmsData.numberOfEmployees
      ),
  },
  prihod: {
    extractValue: irmsData =>
      normalizeText(
        irmsData.rawData?.revenue ||
          irmsData.rawData?.annualRevenue ||
          irmsData.rawData?.totalRevenue ||
          irmsData.rawData?.income ||
          irmsData.rawData?.annualIncome ||
          irmsData.revenue
      ),
  },
  datum_registracije: {
    extractValue: irmsData =>
      normalizeDateValue(
        irmsData.founded ||
          irmsData.rawData?.registrationDate ||
          irmsData.rawData?.dateOfRegistration
      ),
  },
};

function createIrmsSummary(
  requestedPibs,
  uniquePibs,
  selectedFields,
  overwriteExisting
) {
  const fieldUpdates = {};
  selectedFields.forEach(field => {
    fieldUpdates[field] = 0;
  });

  return {
    requestedPibs,
    uniquePibs,
    selectedFields,
    overwriteExisting: Boolean(overwriteExisting),
    invalidPibs: 0,
    irmsFound: 0,
    irmsNotFound: 0,
    updatedPibs: 0,
    updatedRows: 0,
    fieldUpdates,
    updatedGradRows: 0,
    updatedKdRows: 0,
    noChange: 0,
    errors: 0,
  };
}

function createIrmsAddSummary(
  requestedPibs,
  uniquePibs,
  sentToIrms = uniquePibs,
  existingInDatabase = 0
) {
  return {
    requestedPibs,
    uniquePibs,
    sentToIrms,
    existingInDatabase,
    invalidPibs: 0,
    irmsFound: 0,
    irmsNotFound: 0,
    insertedCompanies: 0,
    updatedExistingRows: 0,
    skippedNoData: 0,
    errors: 0,
  };
}

function serializeJob(job) {
  const progress =
    job.total > 0 ? Number(((job.processed / job.total) * 100).toFixed(1)) : 0;
  return {
    id: job.id,
    status: job.status,
    cancelRequested: Boolean(job.cancelRequested),
    processed: job.processed,
    total: job.total,
    progress,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    summary: job.summary,
    currentPib: job.currentPib || null,
  };
}

async function processIrmsUpdateJob(job) {
  for (const pib of job.pibs) {
    if (job.cancelRequested) {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      job.currentPib = null;
      return;
    }

    job.currentPib = pib;

    try {
      if (!/^\d{8}$/.test(pib)) {
        job.summary.invalidPibs += 1;
        job.processed += 1;
        continue;
      }

      const irmsData = await searchByPIB(pib, {
        includeDirectors: false,
        includeOwners: false,
      });
      if (!irmsData) {
        job.summary.irmsNotFound += 1;
        job.processed += 1;
        continue;
      }

      job.summary.irmsFound += 1;

      const fieldValues = {};
      for (const field of job.selectedFields) {
        const config = IRMS_UPDATABLE_FIELDS[field];
        if (!config) continue;

        const value = normalizeText(config.extractValue(irmsData));
        if (value) {
          fieldValues[field] = value;
        }
      }

      const valueEntries = Object.entries(fieldValues);
      if (!valueEntries.length) {
        job.summary.noChange += 1;
        job.processed += 1;
        continue;
      }

      const countParts = [];
      const countParams = [];
      valueEntries.forEach(([field, value]) => {
        if (job.overwriteExisting) {
          countParts.push(
            `SUM(CASE WHEN ? <> '' AND COALESCE(TRIM(CAST(${field} AS CHAR)), '') <> ? THEN 1 ELSE 0 END) AS ${field}`
          );
          countParams.push(value, value);
        } else {
          countParts.push(
            `SUM(CASE WHEN ? <> '' AND (${field} IS NULL OR TRIM(CAST(${field} AS CHAR)) = '') THEN 1 ELSE 0 END) AS ${field}`
          );
          countParams.push(value);
        }
      });

      const counts = await executeQuery(
        `
          SELECT ${countParts.join(', ')}
          FROM emails
          WHERE pib = ?
        `,
        [...countParams, pib]
      );

      const fieldCounts = {};
      let totalCellUpdates = 0;
      valueEntries.forEach(([field]) => {
        const count = Number(counts?.[0]?.[field] || 0);
        fieldCounts[field] = count;
        totalCellUpdates += count;
      });

      if (totalCellUpdates === 0) {
        job.summary.noChange += 1;
        job.processed += 1;
        continue;
      }

      const updateParts = [];
      const updateParams = [];
      valueEntries.forEach(([field, value]) => {
        if (job.overwriteExisting) {
          updateParts.push(
            `${field} = CASE WHEN ? <> '' THEN ? ELSE ${field} END`
          );
          updateParams.push(value, value);
        } else {
          updateParts.push(
            `${field} = CASE WHEN (${field} IS NULL OR TRIM(CAST(${field} AS CHAR)) = '') AND ? <> '' THEN ? ELSE ${field} END`
          );
          updateParams.push(value, value);
        }
      });

      const updateResult = await executeQuery(
        `
          UPDATE emails
          SET ${updateParts.join(', ')}
          WHERE pib = ?
        `,
        [...updateParams, pib]
      );

      job.summary.updatedPibs += 1;
      job.summary.updatedRows += Number(updateResult?.affectedRows || 0);
      valueEntries.forEach(([field]) => {
        const count = Number(fieldCounts[field] || 0);
        if (!count) return;

        job.summary.fieldUpdates[field] =
          Number(job.summary.fieldUpdates[field] || 0) + count;
        if (field === 'grad') job.summary.updatedGradRows += count;
        if (field === 'kd') job.summary.updatedKdRows += count;
      });
      job.processed += 1;
    } catch (error) {
      job.summary.errors += 1;
      job.processed += 1;
      diagnostics.error(`IRMS update greška za PIB ${pib}:`, error.message);
    }
  }

  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  job.currentPib = null;
}

async function processIrmsAddPibsJob(job) {
  for (const pib of job.pibs) {
    if (job.cancelRequested) {
      job.status = 'cancelled';
      job.finishedAt = new Date().toISOString();
      job.currentPib = null;
      return;
    }

    job.currentPib = pib;

    try {
      if (!/^\d{8}$/.test(pib)) {
        job.summary.invalidPibs += 1;
        job.processed += 1;
        continue;
      }

      const irmsData = await searchByPIB(pib, {
        includeDirectors: false,
        includeOwners: false,
      });

      if (!irmsData) {
        job.summary.irmsNotFound += 1;
        job.processed += 1;
        continue;
      }

      job.summary.irmsFound += 1;

      const naziv = normalizeText(irmsData.name || irmsData.legalName);
      const oblikOrganizacije = normalizeOrganizationType(
        normalizeText(
          irmsData.legalForm ||
            irmsData.rawData?.legalStatus ||
            irmsData.rawData?.legalStatusDisplayName
        )
      );
      const email = normalizeText(irmsData.email);
      const telefon = normalizeText(irmsData.phone);
      const kd = normalizeKd(irmsData.activity);
      const grad = normalizeCity(irmsData.city);
      const datumRegistracije = normalizeDateValue(
        irmsData.founded ||
          irmsData.rawData?.registrationDate ||
          irmsData.rawData?.dateOfRegistration
      );

      if (
        !naziv &&
        !oblikOrganizacije &&
        !email &&
        !telefon &&
        !kd &&
        !grad &&
        !datumRegistracije
      ) {
        job.summary.skippedNoData += 1;
        job.processed += 1;
        continue;
      }

      const existingRows = await executeQuery(
        `SELECT COUNT(*) AS total FROM emails WHERE TRIM(pib) = ?`,
        [pib]
      );

      const exists = Number(existingRows?.[0]?.total || 0) > 0;

      if (exists) {
        const updateResult = await executeQuery(
          `
            UPDATE emails
            SET
              naziv = CASE WHEN (naziv IS NULL OR TRIM(naziv) = '') AND ? <> '' THEN ? ELSE naziv END,
              oblik_organizacije = CASE WHEN (oblik_organizacije IS NULL OR TRIM(oblik_organizacije) = '') AND ? <> '' THEN ? ELSE oblik_organizacije END,
              email = CASE WHEN (email IS NULL OR TRIM(email) = '') AND ? <> '' THEN ? ELSE email END,
              telefon = CASE WHEN (telefon IS NULL OR TRIM(telefon) = '') AND ? <> '' THEN ? ELSE telefon END,
              kd = CASE WHEN (kd IS NULL OR TRIM(kd) = '') AND ? <> '' THEN ? ELSE kd END,
              grad = CASE WHEN (grad IS NULL OR TRIM(grad) = '') AND ? <> '' THEN ? ELSE grad END,
              datum_registracije = CASE WHEN datum_registracije IS NULL AND ? <> '' THEN ? ELSE datum_registracije END,
              updated_at = NOW()
            WHERE TRIM(pib) = ?
          `,
          [
            naziv,
            naziv,
            oblikOrganizacije,
            oblikOrganizacije,
            email,
            email,
            telefon,
            telefon,
            kd,
            kd,
            grad,
            grad,
            datumRegistracije,
            datumRegistracije,
            pib,
          ]
        );

        job.summary.updatedExistingRows += Number(
          updateResult?.affectedRows || 0
        );
      } else {
        await executeQuery(
          `
            INSERT INTO emails (
              pib,
              naziv,
              oblik_organizacije,
              grad,
              kd,
              email,
              telefon,
              datum_registracije,
              created_at,
              updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())
          `,
          [
            pib,
            naziv || null,
            oblikOrganizacije || null,
            grad || null,
            kd || null,
            email || null,
            telefon || null,
            datumRegistracije || null,
          ]
        );

        job.summary.insertedCompanies += 1;
      }

      job.processed += 1;
    } catch (error) {
      job.summary.errors += 1;
      job.processed += 1;
      diagnostics.error(`IRMS add PIB greška za ${pib}:`, error.message);
    }
  }

  job.status = 'completed';
  job.finishedAt = new Date().toISOString();
  job.currentPib = null;
}

// Marketing Email API endpoints (samo za administratore)
function prepareMessage(body) {
  const { template, senderEmail, senderName, subject, campaignName } = body;
  if ((senderEmail && !senderAllowed(senderEmail)) ||
      (senderName && !header(senderName, 120)) ||
      (subject && !header(subject)) || (campaignName && !header(campaignName)) ||
      (template && !templateFile(template))) return null;
  const service = new MarketingEmailService();
  try {
    if (template) service.setTemplate(template);
    service.loadTemplate();
  } catch {
    return null;
  }
  const config = { email: senderEmail, name: senderName,
    subject: subject || '📊 SummaSummarum.me - Revolucija u knjigovodstvu Crne Gore!' };
  return { service, config, name: campaignName || `Kampanja ${new Date().toISOString().split('T')[0]}`,
    template: template || 'izvodi-automatizacija.html' };
}

async function sendTest(req, res, row, csv = false) {
  const message = prepareMessage(req.body);
  const email = mailbox(row?.email);
  if (!message || !email || (row.firstName && !header(row.firstName)) ||
      (row.companyName && !header(row.companyName))) {
    return reject(res, 'Provjerite primaoca, pošiljaoca, naslov i šablon.');
  }
  return allowTest(req, res, async () => {
    const result = await message.service.sendMarketingEmail(email,
      { firstName: row.firstName, companyName: row.companyName }, null, message.config);
    audit(req, 'marketing-test', { success: result.success });
    return res.json(csv ? { success: result.success, testMode: true, recipient: email,
      result, error: result.error } : result);
  });
}

async function startCampaign(req, res, kind, rows, body) {
  const message = prepareMessage(body);
  if (!message) return reject(res, 'Provjerite pošiljaoca, naziv, naslov i šablon.');
  const { service, config, name, template } = message;
  const content = [template, config.subject];
  if (kind === 'retry') content.push(Number(req.params.id));
  return withBatch(req, res, kind, rows, content, async recipients => {
    const total = recipients.length;
    const campaignId = await service.createCampaign(name, config.subject, total, req.user.id, template);
    try {
      for (const row of recipients) {
        await service.addEmailToCampaign(campaignId, row.email, row.firstName || null, row.companyName || null);
      }
      req.securityEvent?.('campaign', 'ok', { campaign: campaignId, count: total });
      audit(req, 'campaign-start', { kind, campaignId, count: total });
      if (kind === 'csv') {
        res.json({ success: true, campaign: { id: campaignId, name, total, recipients: total } });
      } else if (kind === 'retry') {
        res.json({ success: true, newCampaignId: campaignId, total,
          message: `Pokrenuto ponovno slanje za ${total} neuspješnih emailova` });
      } else {
        res.json({ success: true, campaignId, total });
      }
      const delay = { csv: 2000, table: 500, retry: 600 }[kind];
      const outcome = await service.sendBulkMarketingEmailsBackground(recipients, delay, campaignId, config);
      return { campaignId, sent: outcome?.successful, failed: outcome?.failed, status: outcome?.status || 'failed' };
    } catch (error) {
      await service.setCampaignFailed(campaignId);
      throw error;
    }
  });
}

router.post('/api/marketing/test', authorizeMail, (req, res) => sendTest(req, res, req.body));

router.post('/api/marketing/campaign', contactUpload('csvFile'),
  authorizeMail, async (req, res) => {
    if (!req.files?.csvFile || !['true', 'false'].includes(req.body.testMode)) {
      return reject(res, 'CSV fajl i način slanja su obavezni.');
    }
    let rows;
    try {
      rows = await readFile(req.files.csvFile[0], 'campaign');
    } catch {
      return reject(res, 'Provjerite CSV. Svaki kontakt mora biti u zasebnom redu.');
    }
    if (req.body.testMode === 'true') return sendTest(req, res, rows[0], true);
    return startCampaign(req, res, 'csv', rows, req.body);
  }
);

// Dobij dostupne email template fajlove
router.get(
  '/api/marketing/templates',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  (req, res) => {
    try {
      const templatesDir = path.join(ROOT_DIR, 'email-templates');
      const files = fs.readdirSync(templatesDir, { withFileTypes: true })
        .filter(f => f.isFile() && templateFile(f.name)).map(f => f.name);
      const templates = files.map(file => {
        const name = file
          .replace('.html', '')
          .replace(/-/g, ' ')
          .replace(/\b\w/g, c => c.toUpperCase());
        return { file, name };
      });
      res.json({ success: true, templates });
    } catch (error) {
      diagnostics.error('Templates list error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Dobij dostupne email liste
router.get(
  '/api/marketing/lists',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  (req, res) => {
    try {
      const MarketingEmailService = require('../../marketing-email');
      const manager = new MarketingEmailService();
      const lists = manager.listAvailableLists();
      res.json({ success: true, lists });
    } catch (error) {
      diagnostics.error('Marketing lists error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Sačuvaj novi email template
router.post(
  '/api/marketing/save-template',
  authorizeMail,
  async (req, res) => {
    try {
      const { fileName, content } = req.body;

      if (typeof fileName !== 'string' || typeof content !== 'string' || !content.trim() || Buffer.byteLength(content) > 1048576) {
        return res.status(400).json({
          success: false,
          error: 'Naziv fajla i sadržaj su obavezni',
        });
      }

      // Validacija imena fajla - mora biti bezbedno
      const safeFileName = fileName.replace(/[^a-z0-9\-_.]/gi, '-');
      if (!templateFile(safeFileName)) {
        return res.status(400).json({
          success: false,
          error: 'Fajl mora imati .html ekstenziju',
        });
      }

      const templatePath = path.join(ROOT_DIR, 'email-templates', safeFileName);

      // Provjeri da li fajl već postoji
      if (fs.existsSync(templatePath)) {
        return res.status(400).json({
          success: false,
          error: 'Template sa tim imenom već postoji',
        });
      }

      // Sačuvaj fajl
      fs.writeFileSync(templatePath, content, { flag: 'wx', mode: 0o600 });
      audit(req, 'template-created');

      res.json({
        success: true,
        fileName: safeFileName,
        message: 'Template uspješno sačuvan',
      });
    } catch (error) {
      return reject(res, 'Šablon nije sačuvan.', 500);
    }
  }
);

// NEW: Get campaign progress
router.get(
  '/api/marketing/campaign-progress/:campaignId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const { campaignId } = req.params;
      const MarketingEmailService = require('../../marketing-email');
      const service = new MarketingEmailService();

      const progress = await service.getCampaignProgress(campaignId);
      res.json(progress);
    } catch (error) {
      diagnostics.error('Campaign progress error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// NEW: Cancel campaign
router.post(
  '/api/marketing/cancel-campaign/:campaignId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const { campaignId } = req.params;
      const MarketingEmailService = require('../../marketing-email');
      const service = new MarketingEmailService();

      const cancelled = await service.requestCampaignCancellation(campaignId);

      if (cancelled) {
        res.json({
          success: true,
          message: 'Kampanja će biti prekinuta nakon trenutnog emaila',
        });
      } else {
        res.status(400).json({
          success: false,
          error: 'Kampanja nije pronađena ili nije aktivna',
        });
      }
    } catch (error) {
      diagnostics.error('Cancel campaign error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// 📧 EMAIL ADMIN API ENDPOINTS
// Get email database statistics
router.get(
  '/api/email-admin/stats',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const statsQuery = `
      SELECT 
        COUNT(*) as totalCompanies,
        COUNT(CASE WHEN email IS NOT NULL AND email != '' THEN 1 END) as validEmails,
        COUNT(CASE WHEN opted_in = 1 THEN 1 END) as optedIn,
        MAX(updated_at) as lastUpdate
      FROM emails
    `;

      const [stats] = await executeQuery(statsQuery);
      const emailCoverage = (
        (stats.validEmails / stats.totalCompanies) *
        100
      ).toFixed(1);

      res.json({
        success: true,
        stats: {
          totalCompanies: stats.totalCompanies,
          validEmails: stats.validEmails,
          emailCoverage: emailCoverage + '%',
          optedIn: stats.optedIn,
          lastUpdate: stats.lastUpdate
            ? new Date(stats.lastUpdate).toLocaleDateString('sr-RS')
            : 'N/A',
        },
      });
    } catch (error) {
      diagnostics.error('Email stats error:', error);
      res.status(500).json({ success: false, message: error.message });
    }
  }
);

// Pregled emails tabele sa filterima po kolonama (admin)
router.get(
  '/api/email-admin/table',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const toInt = (value, fallback) => {
        const n = Number.parseInt(value, 10);
        return Number.isFinite(n) && n > 0 ? n : fallback;
      };

      const page = toInt(req.query.page, 1);
      const pageSizeRaw = toInt(req.query.pageSize, 100);
      const pageSize = Math.min(pageSizeRaw, 500);
      const offset = (page - 1) * pageSize;

      const allowedSort = {
        id: 'id',
        pib: 'pib',
        naziv: 'naziv',
        oblik_organizacije: 'oblik_organizacije',
        grad: 'grad',
        kd: 'kd',
        email: 'email',
        telefon: 'telefon',
        broj_zaposlenih: 'broj_zaposlenih',
        prihod: 'prihod',
        datum_registracije: 'datum_registracije',
        created_at: 'created_at',
        updated_at: 'updated_at',
        mail_knjigovodje: 'mail_knjigovodje',
      };

      const sortBy = allowedSort[req.query.sortBy] || 'updated_at';
      const sortDir =
        String(req.query.sortDir || 'desc').toLowerCase() === 'asc'
          ? 'ASC'
          : 'DESC';

      const { whereClause, queryParams } = buildEmailTableWhereClause(
        req.query,
        { prefix: 'filter_' }
      );

      const countQuery = `
        SELECT COUNT(*) as total
        FROM emails
        ${whereClause}
      `;

      const dataQuery = `
        SELECT
          id,
          pib,
          naziv,
          oblik_organizacije,
          grad,
          kd,
          email,
          telefon,
          broj_zaposlenih,
          prihod,
          datum_registracije,
          opted_in,
          created_at,
          updated_at,
          mail_knjigovodje
        FROM emails
        ${whereClause}
        ORDER BY ${sortBy} ${sortDir}
        LIMIT ? OFFSET ?
      `;

      const [countRows, dataRows] = await Promise.all([
        executeQuery(countQuery, queryParams),
        executeQuery(dataQuery, [...queryParams, pageSize, offset]),
      ]);

      const total = Number(countRows?.[0]?.total || 0);
      const totalPages = Math.max(1, Math.ceil(total / pageSize));

      res.json({
        success: true,
        data: {
          rows: dataRows || [],
          pagination: {
            page,
            pageSize,
            total,
            totalPages,
          },
          sort: {
            sortBy,
            sortDir: sortDir.toLowerCase(),
          },
        },
      });
    } catch (error) {
      diagnostics.error('Email table query error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri učitavanju emails tabele',
      });
    }
  }
);

// Detalji firme po PIB-u (admin)
router.get(
  '/api/email-admin/table/company/:pib',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const pib = normalizePibValue(req.params.pib);
      if (!/^\d{8}$/.test(pib)) {
        return res.status(400).json({
          success: false,
          message: 'PIB mora imati 8 cifara',
        });
      }

      const rows = await executeQuery(
        `
          SELECT *
          FROM emails
          WHERE TRIM(pib) = ?
          ORDER BY updated_at DESC
          LIMIT 1
        `,
        [pib]
      );

      if (!rows.length) {
        return res.status(404).json({
          success: false,
          message: 'Firma nije pronađena',
        });
      }

      res.json({
        success: true,
        data: {
          company: rows[0],
        },
      });
    } catch (error) {
      diagnostics.error('Email table company details error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri učitavanju detalja firme',
      });
    }
  }
);

// Update firme po PIB-u (admin)
router.put(
  '/api/email-admin/table/company/:pib',
  authorizeMail,
  async (req, res) => {
    try {
      const pib = normalizePibValue(req.params.pib);
      if (!/^\d{8}$/.test(pib)) {
        return res.status(400).json({ success: false, message: 'PIB mora imati 8 cifara' });
      }

      const EDITABLE_FIELDS = [
        'naziv', 'oblik_organizacije', 'grad', 'kd', 'email', 'telefon',
        'broj_zaposlenih', 'prihod', 'datum_registracije', 'web',
        'tip_firme', 'kategorija_prihoda', 'napomene', 'mail_knjigovodje',
      ];

      const updates = {};
      for (const field of EDITABLE_FIELDS) {
        if (Object.prototype.hasOwnProperty.call(req.body, field)) {
          const val = req.body[field];
          if (field === 'email' && val !== '' && val !== null && !mailbox(val)) {
            return reject(res, 'Unesite jednu ispravnu email adresu.');
          }
          updates[field] = (val === '' || val === null) ? null : String(val);
        }
      }

      if (Object.keys(updates).length === 0) {
        return res.status(400).json({ success: false, message: 'Nema podataka za update' });
      }

      const setClauses = Object.keys(updates).map(f => `\`${f}\` = ?`).join(', ');
      const values = [...Object.values(updates), pib];

      await executeQuery(
        `UPDATE emails SET ${setClauses}, updated_at = NOW() WHERE TRIM(pib) = ?`,
        values
      );

      audit(req, 'marketing-contact-updated', { addressField: 'email' in updates });
      res.json({ success: true, message: 'Firma uspješno ažurirana' });
    } catch (error) {
      diagnostics.error('Email table company update error:', error);
      res.status(500).json({ success: false, message: 'Greška pri ažuriranju firme' });
    }
  }
);

// Pokreni email kampanju iz emails tabele
router.post(
  '/api/email-admin/table/launch-campaign',
  authorizeMail,
  async (req, res) => {
    try {
      const { pibs, skipBookkeeper } = req.body;

      if (!Array.isArray(pibs) || pibs.length === 0) {
        return res.status(400).json({ success: false, message: 'Nema selektovanih PIB-ova' });
      }

      const cleanPibs = pibs
        .map(p => String(p || '').trim())
        .filter(p => /^\d{8}$/.test(p));

      if (cleanPibs.length > 65000) return reject(res, 'Izaberite manju grupu firmi.');
      if (!cleanPibs.length) {
        return res.status(400).json({ success: false, message: 'Nevažeći PIB-ovi' });
      }

      const placeholders = cleanPibs.map(() => '?').join(',');
      let query = `
        SELECT TRIM(pib) as pib, naziv, email
        FROM emails
        WHERE TRIM(pib) IN (${placeholders})
          AND email IS NOT NULL AND TRIM(email) != ''
      `;
      if (skipBookkeeper) {
        query += ` AND (mail_knjigovodje IS NULL OR TRIM(mail_knjigovodje) = '')`;
      }

      const rows = await executeQuery(query, cleanPibs);

      if (!rows || rows.length === 0) {
        return res.status(400).json({
          success: false,
          message: 'Nema emailova za selektovane firme (možda su svi mail_knjigovodje?)',
        });
      }

      const recipients = rows.map(r => ({
        email: r.email,
        companyName: r.naziv,
        pib: r.pib,
      }));

      return startCampaign(req, res, 'table', recipients, req.body);
    } catch (error) {
      diagnostics.error('Launch campaign error:', error);
      res.status(500).json({ success: false, message: 'Greška pri pokretanju kampanje' });
    }
  }
);

// Selektuj sve PIB-ove iz trenutnog filter rezultata
router.post(
  '/api/email-admin/table/select-all',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const filters = req.body?.filters || {};
      const { whereClause, queryParams } = buildEmailTableWhereClause(filters, {
        prefix: '',
      });

      const countQuery = `
        SELECT COUNT(*) as totalRows
        FROM emails
        ${whereClause}
      `;

      const pibsQuery = `
        SELECT DISTINCT TRIM(pib) as pib
        FROM emails
        ${whereClause}
      `;

      const [countRows, pibRows] = await Promise.all([
        executeQuery(countQuery, queryParams),
        executeQuery(pibsQuery, queryParams),
      ]);

      const totalRows = Number(countRows?.[0]?.totalRows || 0);
      const allPibs = (pibRows || [])
        .map(row => normalizeText(row.pib))
        .filter(Boolean);

      res.json({
        success: true,
        data: {
          totalRows,
          pibs: allPibs,
          uniquePibs: allPibs.length,
        },
      });
    } catch (error) {
      diagnostics.error('Email table select-all error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri selektovanju filter rezultata',
      });
    }
  }
);

// IRMS update za selektovane PIB-ove
router.post(
  '/api/email-admin/table/update-irms',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const inputPibs = Array.isArray(req.body?.pibs) ? req.body.pibs : [];
      const uniquePibs = [
        ...new Set(inputPibs.map(pib => normalizeText(pib)).filter(Boolean)),
      ];
      const inputFields = Array.isArray(req.body?.fields)
        ? req.body.fields
        : [];
      const selectedFields = [
        ...new Set(
          inputFields
            .map(field => normalizeText(field))
            .filter(
              field =>
                field &&
                Object.prototype.hasOwnProperty.call(
                  IRMS_UPDATABLE_FIELDS,
                  field
                )
            )
        ),
      ];
      const overwriteExisting = Boolean(req.body?.overwriteExisting);

      if (!uniquePibs.length) {
        return res.status(400).json({
          success: false,
          message: 'Nema selektovanih PIB-ova za update',
        });
      }

      if (!selectedFields.length) {
        return res.status(400).json({
          success: false,
          message: 'Izaberite bar jedno polje za ažuriranje',
        });
      }

      if (uniquePibs.length > 5000) {
        return res.status(400).json({
          success: false,
          message: 'Maksimalno 5000 PIB-ova po jednom update-u',
        });
      }

      const jobId = `irms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const job = {
        id: jobId,
        status: 'running',
        cancelRequested: false,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        processed: 0,
        total: uniquePibs.length,
        pibs: uniquePibs,
        selectedFields,
        overwriteExisting,
        currentPib: null,
        summary: createIrmsSummary(
          inputPibs.length,
          uniquePibs.length,
          selectedFields,
          overwriteExisting
        ),
      };

      irmsUpdateJobs.set(jobId, job);

      processIrmsUpdateJob(job).catch(error => {
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
        job.currentPib = null;
        job.summary.errors += 1;
        diagnostics.error('Email table IRMS background job error:', error);
      });

      res.json({
        success: true,
        message: 'IRMS update je pokrenut',
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table IRMS update error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri IRMS update-u selektovanih redova',
      });
    }
  }
);

// Cancel IRMS update job-a
router.post(
  '/api/email-admin/table/update-irms/cancel/:jobId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = irmsUpdateJobs.get(jobId);

      if (!job) {
        return res.status(404).json({
          success: false,
          message: 'Job nije pronađen',
        });
      }

      if (job.status !== 'running') {
        return res.status(400).json({
          success: false,
          message: 'Job nije aktivan i ne može se otkazati',
        });
      }

      job.cancelRequested = true;

      res.json({
        success: true,
        message: 'Zahtev za prekid je prihvaćen',
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table IRMS cancel error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri otkazivanju update-a',
      });
    }
  }
);

// Dodaj firme po listi PIB-ova (bulk) preko IRMS
router.post(
  '/api/email-admin/table/add-pibs',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const inputPibs = Array.isArray(req.body?.pibs) ? req.body.pibs : [];
      const skipExistingBeforeIrms = req.body?.skipExistingBeforeIrms !== false;
      const uniquePibs = [
        ...new Set(
          inputPibs.map(pib => normalizePibValue(pib)).filter(Boolean)
        ),
      ];

      if (!uniquePibs.length) {
        return res.status(400).json({
          success: false,
          message: 'Nema PIB-ova za dodavanje',
        });
      }

      if (uniquePibs.length > 5000) {
        return res.status(400).json({
          success: false,
          message: 'Maksimalno 5000 PIB-ova po jednom pokretanju',
        });
      }

      const existingPibs = skipExistingBeforeIrms
        ? await findExistingEmailPibs(uniquePibs)
        : new Set();
      const pibsForIrms = uniquePibs.filter(pib => !existingPibs.has(pib));

      const jobId = `irms-add-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

      if (!pibsForIrms.length) {
        const completedJob = {
          id: jobId,
          status: 'completed',
          cancelRequested: false,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
          processed: 0,
          total: 0,
          pibs: [],
          currentPib: null,
          summary: createIrmsAddSummary(
            inputPibs.length,
            uniquePibs.length,
            0,
            existingPibs.size
          ),
        };

        irmsUpdateJobs.set(jobId, completedJob);

        return res.json({
          success: true,
          message: 'Svi poslati PIB-ovi već postoje u bazi. Nema IRMS poziva.',
          job: serializeJob(completedJob),
        });
      }

      const job = {
        id: jobId,
        status: 'running',
        cancelRequested: false,
        startedAt: new Date().toISOString(),
        finishedAt: null,
        processed: 0,
        total: pibsForIrms.length,
        pibs: pibsForIrms,
        currentPib: null,
        summary: createIrmsAddSummary(
          inputPibs.length,
          uniquePibs.length,
          pibsForIrms.length,
          existingPibs.size
        ),
      };

      irmsUpdateJobs.set(jobId, job);

      processIrmsAddPibsJob(job).catch(error => {
        job.status = 'failed';
        job.finishedAt = new Date().toISOString();
        job.currentPib = null;
        job.summary.errors += 1;
        diagnostics.error('Email table add PIBs background job error:', error);
      });

      res.json({
        success: true,
        message: 'Dodavanje PIB-ova je pokrenuto',
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table add PIBs error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri pokretanju dodavanja PIB-ova',
      });
    }
  }
);

// Cancel add PIBs job-a
router.post(
  '/api/email-admin/table/add-pibs/cancel/:jobId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = irmsUpdateJobs.get(jobId);

      if (!job) {
        return res.status(404).json({
          success: false,
          message: 'Job nije pronađen',
        });
      }

      if (job.status !== 'running') {
        return res.status(400).json({
          success: false,
          message: 'Job nije aktivan i ne može se otkazati',
        });
      }

      job.cancelRequested = true;

      res.json({
        success: true,
        message: 'Zahtev za prekid je prihvaćen',
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table add PIBs cancel error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri otkazivanju dodavanja PIB-ova',
      });
    }
  }
);

// Status add PIBs job-a
router.get(
  '/api/email-admin/table/add-pibs/status/:jobId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = irmsUpdateJobs.get(jobId);

      if (!job) {
        return res.status(404).json({
          success: false,
          message: 'Job nije pronađen',
        });
      }

      res.json({
        success: true,
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table add PIBs status error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri čitanju statusa dodavanja PIB-ova',
      });
    }
  }
);

// Status IRMS update job-a
router.get(
  '/api/email-admin/table/update-irms/status/:jobId',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const jobId = String(req.params.jobId || '').trim();
      const job = irmsUpdateJobs.get(jobId);

      if (!job) {
        return res.status(404).json({
          success: false,
          message: 'Job nije pronađen',
        });
      }

      res.json({
        success: true,
        job: serializeJob(job),
      });
    } catch (error) {
      diagnostics.error('Email table IRMS status error:', error);
      res.status(500).json({
        success: false,
        message: 'Greška pri čitanju statusa update-a',
      });
    }
  }
);

// Contact imports receive only validated in-memory rows. Temporary results are
// scoped to the current login, never addressed by a path supplied by a browser.
const ready = (req, name, mode) => readFile(req.files?.[name]?.[0], mode);
const output = (req, name, buffer) => {
  const id = saveResult(req.sessionID, name, buffer);
  return '/api/email-admin/download-clean-file/' + id;
};
const badSheet = res => reject(res,
  'Provjerite fajl, PIB i adrese. Koristite CSV u UTF-8 ili XLSX sa vrijednostima bez formula.');

router.post('/api/email-admin/check-new-pibs', contactUpload('excelFile'), async (req, res) => {
  let rows;
  try { rows = await ready(req, 'excelFile', 'company'); } catch { return badSheet(res); }
  try {
    const existing = await findExistingEmailPibs([...new Set(rows.map(r => r.pib))]);
    const fresh = rows.filter(r => !existing.has(r.pib));
    const downloadUrl = fresh.length ? output(req, 'NOVI.xlsx', await generate(fresh, 'xlsx')) : null;
    res.json({ success: true, message: 'PIB provjera završena', downloadUrl,
      stats: { totalPibs: rows.length, existingPibs: existing.size, newPibs: fresh.length } });
  } catch { return reject(res, 'Provjera PIB-ova nije uspjela.', 500); }
});

const joinedName = 'KOMPLETNI_SPOJENI_PODACI.csv';
router.post('/api/email-admin/join-files', contactUpload('excelFile', 'csvFile'), async (req, res) => {
  try {
    delete req.session.joinedContacts;
    const companies = await ready(req, 'excelFile', 'company');
    const contacts = await ready(req, 'csvFile', 'email');
    const joined = joinCompanies(companies, contacts);
    const id = saveResult(req.sessionID, joinedName, await generate(joined, 'csv'));
    req.session.joinedContacts = id;
    res.json({ success: true, message: 'Fajlovi spojeni',
      stats: { joinedRecords: joined.length, emailMatches: joined.filter(r => r.email).length },
      downloadUrl: '/api/email-admin/download-clean-file/' + id });
  } catch { return badSheet(res); }
});

router.post('/api/email-admin/remove-duplicates', adminOnly, async (req, res) => {
  const source = getResult(req.sessionID, req.session.joinedContacts);
  if (!source || source.name !== joinedName) {
    return reject(res, 'Prvo spojite Excel i CSV u ovoj prijavi.', 409);
  }
  try {
    const rows = await readFile({ format: 'csv', buffer: source.buffer }, 'email');
    const unique = uniqueCompanies(rows);
    res.json({ success: true, message: 'Duplikati uklonjeni',
      stats: { duplicatesRemoved: rows.length - unique.length },
      downloadUrl: output(req, 'KOMPLETNI_SPOJENI_PODACI_CLEAN.csv', await generate(unique, 'csv')) });
  } catch { return badSheet(res); }
});

function importFile(field, mode) {
  return [contactUpload(field), authorizeMail, async (req, res) => {
    const update = mode === 'update';
    let rows;
    try {
      rows = await ready(req, field, update ? 'email' : 'company');
    } catch { return badSheet(res); }
    try {
      if (!update) {
        rows = uniqueCompanies(rows);
        const existing = await findExistingEmailPibs(rows.map(row => row.pib));
        rows = rows.filter(row => !existing.has(row.pib));
      }
      audit(req, update ? 'email-import' : 'contact-import', { count: rows.length });
      const stats = await importCompanies(rows, mode);
      res.json({ success: true, message: update ? 'Mejlovi ažurirani' : 'Firme dodate u bazu', stats });
    } catch { return reject(res, 'Uvoz podataka nije uspio. Provjerite podatke prije ponovnog pokušaja.', 500); }
  }];
}

router.post('/api/email-admin/insert-companies', importFile('dataFile', 'insert'));
router.post('/api/email-admin/update-emails', importFile('csvFile', 'update'));

router.get('/api/email-admin/download-clean-file/:id', adminOnly, (req, res) => {
  const entry = getResult(req.sessionID, req.params.id);
  if (!entry) return reject(res, 'Fajl nije dostupan. Ponovite obradu.', 404);
  res.set('Cache-Control', 'private, no-store');
  res.set('X-Content-Type-Options', 'nosniff');
  res.attachment(entry.name).send(entry.buffer);
});

// Export email database to CSV
router.post(
  '/api/email-admin/export-csv',
  authorizeMail,
  async (req, res) => {
    try {
      const emails = await executeQuery(`
        SELECT pib, naziv, oblik_organizacije, grad, email, telefon, web, kd, datum_registracije, tip_firme, kategorija_prihoda, 
               opted_in, created_at, updated_at 
        FROM emails 
        ORDER BY naziv
      `);

      audit(req, 'contact-export', { count: emails.length });
      const csvHeader =
        'PIB,Naziv,Oblik Organizacije,Grad,Email,Telefon,Web,KD,Datum Registracije,Tip Firme,Kategorija Prihoda,Opted In,Kreiran,Ažuriran\n';
      const csvContent = emails.map(row => [
        row.pib, row.naziv, row.oblik_organizacije, row.grad, row.email, row.telefon, row.web,
        row.kd, row.datum_registracije, row.tip_firme, row.kategorija_prihoda, row.opted_in,
        row.created_at, row.updated_at,
      ].map(csvCell).join(',')).join('\n');

      const csv = csvHeader + csvContent;

      res.setHeader('Content-Type', 'text/csv');
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="email_baza_${
          new Date().toISOString().split('T')[0]
        }.csv"`
      );
      res.send(csv);
    } catch (error) {
      return reject(res, 'Izvoz nije uspio.', 500);
    }
  }
);

// Dobij marketing statistike (javno dostupno za sada)
router.get('/api/marketing/stats', async (req, res) => {
  try {
    const service = new MarketingEmailService();
    const stats = await service.getStats();

    res.json({
      totalSent: stats.total_emails_sent || 0,
      successRate: `${stats.overall_success_rate || 0}%`,
      totalCampaigns: stats.total_campaigns || 0,
      lastUpdated: stats.last_updated,
    });
  } catch (error) {
    diagnostics.error('Marketing stats error:', error);
    res.status(500).json({ success: false, error: error.message });
  }
});

// Dobij trenutnu aktivnu kampanju (running status)
router.get(
  '/api/marketing/campaigns/running',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const { executeQuery } = require('../config/database');
      const query = `
        SELECT id, campaign_name, total_recipients, emails_sent, emails_failed, created_at, status
        FROM marketing_campaigns 
        WHERE status = 'running'
        ORDER BY created_at DESC
        LIMIT 1
      `;
      const campaigns = await executeQuery(query);

      if (campaigns.length > 0) {
        res.json({ success: true, campaign: campaigns[0] });
      } else {
        res.json({ success: true, campaign: null });
      }
    } catch (error) {
      diagnostics.error('Running campaign check error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Dobij listu svih kampanja
router.get(
  '/api/marketing/campaigns',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const { executeQuery } = require('../config/database');
      const query = `
        SELECT 
          c.id, c.campaign_name, c.subject, c.total_recipients, c.emails_sent, 
          c.emails_failed, c.success_rate, c.created_at, c.completed_at, c.status,
          COUNT(e.opened_at) as emails_opened
        FROM marketing_campaigns c
        LEFT JOIN marketing_emails e ON c.id = e.campaign_id AND e.opened_at IS NOT NULL
        GROUP BY c.id
        ORDER BY c.created_at DESC 
        LIMIT 50
      `;
      const campaigns = await executeQuery(query);
      res.json({ success: true, campaigns });
    } catch (error) {
      diagnostics.error('Campaigns list error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Dobij detalje kampanje
router.get(
  '/api/marketing/campaigns/:id',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const { executeQuery } = require('../config/database');
      const campaignId = req.params.id;

      // Osnovni podaci kampanje
      const campaignQuery = `
        SELECT * FROM marketing_campaigns WHERE id = ?
      `;
      const campaign = await executeQuery(campaignQuery, [campaignId]);

      if (campaign.length === 0) {
        return res
          .status(404)
          .json({ success: false, error: 'Kampanja nije pronađena' });
      }

      // Email lista kampanje
      const emailsQuery = `
        SELECT id, email_address, recipient_name, company_name, status, 
               error_message, sent_at, created_at,
               opened_at, open_count, user_agent, ip_address
        FROM marketing_emails 
        WHERE campaign_id = ? 
        ORDER BY created_at DESC
      `;
      const emails = await executeQuery(emailsQuery, [campaignId]);

      res.json({
        success: true,
        campaign: campaign[0],
        emails,
      });
    } catch (error) {
      diagnostics.error('Campaign details error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Neuspješni emailovi kampanje
router.get(
  '/api/marketing/campaigns/:id/failed',
  authMiddleware,
  requireRole(ROLES.ADMIN),
  async (req, res) => {
    try {
      const campaignId = parseInt(req.params.id, 10);
      const rows = await executeQuery(
        `SELECT email_address, recipient_name, company_name, error_message
         FROM marketing_emails
         WHERE campaign_id = ? AND status = 'failed'
         ORDER BY id ASC`,
        [campaignId]
      );
      res.json({ success: true, total: rows.length, emails: rows });
    } catch (error) {
      diagnostics.error('Failed emails error:', error);
      res.status(500).json({ success: false, error: error.message });
    }
  }
);

// Retry neuspješnih emailova kampanje
router.post(
  '/api/marketing/campaigns/:id/retry-failed',
  authorizeMail,
  async (req, res) => {
    try {
      if (!/^[1-9][0-9]{0,9}$/.test(req.params.id)) return reject(res, 'Neispravna kampanja.');
      const campaignId = Number(req.params.id);

      // Dohvati originalnu kampanju
      const [campaign] = await executeQuery(
        `SELECT * FROM marketing_campaigns WHERE id = ?`,
        [campaignId]
      );
      if (!campaign) {
        return res.status(404).json({ success: false, message: 'Kampanja nije pronađena' });
      }

      if (campaign.status === 'running') return reject(res, 'Kampanja je još u toku.', 409);
      // Dohvati neuspješne emailove
      const failedRows = await executeQuery(
        `SELECT email_address, recipient_name, company_name
         FROM marketing_emails
         WHERE campaign_id = ? AND status = 'failed'`,
        [campaignId]
      );

      if (failedRows.length === 0) {
        return res.json({ success: true, message: 'Nema neuspješnih emailova za retry', total: 0 });
      }

      const recipients = failedRows.map(r => ({
        email: r.email_address,
        firstName: r.recipient_name || '',
        companyName: r.company_name || '',
      }));

      const config = req.body.senderConfig || {};
      return startCampaign(req, res, 'retry', recipients, {
        campaignName: `${campaign.campaign_name} - retry`, template: campaign.template_name,
        subject: config.subject || campaign.subject, senderName: config.name, senderEmail: config.email,
      });
    } catch {
      return reject(res, 'Greška pri ponovnom slanju.', 500);
    }
  }
);

// Email tracking endpoint - tracking pixel
router.get('/api/marketing/track/open/:emailId', async (req, res) => {
  try {
    const emailId = req.params.emailId;
    const userAgent = req.get('User-Agent') || '';
    const ipAddress = req.ip || req.connection.remoteAddress || '';

    // Ažuriraj email kao otvoren
    const updateQuery = `
      UPDATE marketing_emails 
      SET 
        opened_at = COALESCE(opened_at, NOW()), 
        open_count = open_count + 1,
        user_agent = ?,
        ip_address = ?
      WHERE id = ?
    `;
    await executeQuery(updateQuery, [userAgent, ipAddress, emailId]);

    // Ažuriraj statistike kampanje
    const campaignQuery = `
      SELECT campaign_id FROM marketing_emails WHERE id = ?
    `;
    const campaignResult = await executeQuery(campaignQuery, [emailId]);

    if (campaignResult.length > 0) {
      const marketingService = new MarketingEmailService();
      await marketingService.updateCampaignStats(campaignResult[0].campaign_id);
    }

    // Vrati 1x1 transparent pixel
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    );

    res.set({
      'Content-Type': 'image/png',
      'Content-Length': pixel.length,
      'Cache-Control': 'no-cache, no-store, must-revalidate',
      Pragma: 'no-cache',
      Expires: '0',
    });

    res.end(pixel);

    // Email tracking recorded
  } catch (error) {
    diagnostics.error('Email tracking error:', error);
    // I u slučaju greške vrati pixel da ne pokvarimo email
    const pixel = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64'
    );
    res.set({
      'Content-Type': 'image/png',
      'Content-Length': pixel.length,
    });
    res.end(pixel);
  }
});

// Personalizovano tracking sa PIB-om - /visit/{PIB}/{campaign}
router.get('/visit/:pib/:campaign', async (req, res) => {
  try {
    const { pib, campaign } = req.params;
    const userAgent = req.get('User-Agent') || '';
    const ipAddress = req.ip || req.connection.remoteAddress || '';

    diagnostics.log(`🔍 Personalized visit: PIB ${pib} from campaign ${campaign}`);

    // 1. Pronađi firmu po PIB-u
    const firma = await executeQuery(
      `
      SELECT id, naziv, email, grad 
      FROM emails 
      WHERE pib = ? 
      LIMIT 1
    `,
      [pib]
    );

    // 2. Logiraj klik u marketing_emails tabelu
    if (campaign.startsWith('campaign-')) {
      const campaignId = campaign.replace('campaign-', '');
      await executeQuery(
        `
        UPDATE marketing_emails 
        SET 
          clicked_at = COALESCE(clicked_at, NOW()),
          click_count = click_count + 1,
          last_click_url = ?,
          user_agent = ?,
          ip_address = ?
        WHERE campaign_id = ? AND email_address IN (
          SELECT email FROM emails WHERE pib = ?
        )
      `,
        [req.url, userAgent, ipAddress, campaignId, pib]
      );

      diagnostics.log(`✅ PIB ${pib} click logged for campaign ${campaignId}`);
    }

    // 3. Redirect na glavnu stranicu
    const firmaNaziv = firma.length > 0 ? firma[0].naziv : 'Unknown';
    diagnostics.log(`🎯 PIB ${pib} (${firmaNaziv}) redirecting to homepage`);

    res.redirect('/?from=email&pib=' + pib);
  } catch (error) {
    diagnostics.error('Personalized tracking error:', error);
    res.redirect('/');
  }
});

module.exports = router;
