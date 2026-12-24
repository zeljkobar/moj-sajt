'use strict';

const multer = require('multer');
const { adminOnly } = require('./accountSecurity');
const { reject } = require('./mailGuard');

const MAX_FILE = 10 * 1024 * 1024;
const MAX_REQUEST = 12 * 1024 * 1024;
const mime = {
  csv: ['text/csv', 'text/plain', 'application/csv', 'application/vnd.ms-excel', 'text/comma-separated-values'],
  xlsx: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'application/zip',
    'application/vnd.ms-excel', 'application/x-zip-compressed'],
};
const fields = { csvFile: ['csv'], excelFile: ['xlsx'], dataFile: ['csv', 'xlsx'] };

function validateName(file) {
  const name = file.originalname;
  if (!name || Buffer.byteLength(name) > 400 || /[/\\:\x00-\x1f\x7f]/.test(name) ||
      name.startsWith('.') || name.endsWith(' ')) return false;
  const ext = name.match(/^.+\.(csv|xlsx)$/i)?.[1].toLowerCase();
  if (!fields[file.fieldname]?.includes(ext)) return false;
  const type = file.mimetype.toLowerCase();
  if (type !== 'application/octet-stream' && !mime[ext].includes(type)) return false;
  file.format = ext;
  return true;
}

// Authenticate before reading multipart data. Password confirmation (where required)
// runs after parsing form fields but before decoding the spreadsheet or writing records.
function contactUpload(...names) {
  const parse = multer({
    storage: multer.memoryStorage(),
    preservePath: true,
    limits: { files: names.length, fileSize: MAX_FILE + 1, fields: 12,
      fieldSize: 2048, fieldNameSize: 64, parts: names.length + 13 },
    fileFilter(req, file, done) {
      if (!validateName(file)) return done(new Error('format'));
      done(null, true);
    },
  }).fields(names.map(name => ({ name, maxCount: 1 })));

  return [adminOnly, (req, res, next) => {
    if (Number(req.headers['content-length']) > MAX_REQUEST) {
      return reject(res, 'Zahtjev može imati najviše 12 MB.', 413);
    }
    parse(req, res, error => {
      if (error && error.code !== 'LIMIT_FILE_SIZE') {
        return reject(res, 'Provjerite format, broj fajlova i podatke obrasca.');
      }
      const files = Object.values(req.files || {}).flat();
      const size = files.reduce((n, f) => n + f.size, 0);
      if (error?.code === 'LIMIT_FILE_SIZE' || size > MAX_REQUEST || files.some(f => f.size > MAX_FILE)) {
        return reject(res, 'Najviše 10 MB po fajlu i ukupno 12 MB po zahtjevu.', 413);
      }
      if (files.some(f => !f.size) || Object.values(req.body || {}).some(v => typeof v !== 'string')) {
        return reject(res, 'Provjerite format, broj fajlova i podatke obrasca.');
      }
      next();
    });
  }];
}

module.exports = { contactUpload };
