'use strict';

const { Worker, parentPort, workerData } = require('node:worker_threads');
const { randomBytes } = require('node:crypto');
const { mailbox } = require('../utils/mailSafety');

const keys = new Map([
  ['pib', 'pib'], ['matični broj', 'pib'], ['matični broj / pib', 'pib'], ['pib/matični broj', 'pib'],
  ['tax number', 'pib'], ['tax id', 'pib'], ['maticni_broj', 'pib'], ['id', 'pib'],
  ['naziv', 'naziv'], ['grad', 'grad'], ['email', 'email'], ['e-mail', 'email'],
  ['telefon', 'telefon'], ['web', 'web'], ['kd', 'kd'], ['broj zaposlenih', 'Broj zaposlenih'],
  ['prihod', 'Prihod'],
]);

function contacts([header, ...rows], needEmail) {
  if (!header || !rows.length || rows.length * header.length > 2000000) throw new Error();
  // A registry export may have both an internal ID and a PIB.
  const hasPib = header.some(h => h.toLowerCase() !== 'id' && keys.get(h.toLowerCase()) === 'pib');
  const columns = header.map((h, i) => {
    const key = h.toLowerCase();
    if (key === 'id' && hasPib) return h;
    return keys.get(key) || h || 'Kolona ' + (i + 1);
  });
  if (!columns.includes('pib') || (needEmail && !columns.includes('email')) ||
      columns.some(c => ['__proto__', 'prototype', 'constructor'].includes(c)) ||
      new Set(columns).size !== columns.length) throw new Error();

  return rows.map(fields => {
    if (fields.length > columns.length) throw new Error();
    const row = Object.create(null);
    columns.forEach((key, i) => { row[key] = fields[i] || ''; });
    const pib = row.pib.replace(/[\s-]/g, '');
    if (!/^\d{1,8}$/.test(pib) || Number(pib) === 0) throw new Error();
    row.pib = pib.padStart(8, '0');
    // Undo our own CSV quoting for international phone numbers on re-import.
    if (/^'\+[0-9 ()-]+$/.test(row.telefon)) row.telefon = row.telefon.slice(1);
    if (row.email && !mailbox(row.email)) throw new Error();
    return row;
  });
}

function campaign([header, ...rows]) {
  if (!/^(e-?mail(?: adresa| address)?|mejl)$/i.test(header?.[0]) || !rows.length) throw new Error();
  const recipients = [];
  for (const [email, firstName, lastName, companyName, position] of rows) {
    if (mailbox(email)) recipients.push({ email, firstName, lastName, companyName, position });
  }
  if (!recipients.length) throw new Error();
  return recipients;
}

async function decode({ file, mode }) {
  const { readCsv, readWorkbook } = require('./spreadsheet');
  const buffer = Buffer.from(file.buffer);
  const rows = file.format === 'xlsx' ? await readWorkbook(buffer) : readCsv(buffer);
  return mode === 'campaign' ? campaign(rows) : contacts(rows, mode === 'email');
}

if (parentPort && workerData?.contactImport) {
  async function processFile({ kind, rows }) {
    if (kind === 'xlsx') return excel(rows);
    if (kind === 'csv') return csv(rows);
    return decode(workerData);
  }
  processFile(workerData).then(result => parentPort.postMessage(result))
    .catch(() => parentPort.postMessage(null));
}

async function readFile(file, mode) {
  if (!file) throw new Error();
  return task({ file: { format: file.format, buffer: file.buffer }, mode });
}

async function generate(rows, kind) {
  return Buffer.from(await task({ rows, kind }));
}

// Bound parsing and export time and heap. Never pass the request or server environment.
let active = 0;
async function task(params) {
  if (active >= 2) throw new Error();
  const worker = new Worker(__filename, {
    workerData: { contactImport: true, ...params },
    resourceLimits: { maxOldGenerationSizeMb: 256, stackSizeMb: 4 }, env: {}, execArgv: [],
  });
  active++;
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error()), 30000);
      worker.once('message', rows => rows ? resolve(rows) : reject(new Error()));
      worker.once('error', reject);
      worker.once('exit', () => reject(new Error()));
    });
  } finally {
    clearTimeout(timeout);
    await worker.terminate();
    active--;
  }
}

function csvCell(value) {
  const text = String(value ?? '').replaceAll('"', '""');
  return '"' + (/^\s*[=+@\-＝＋＠－]/u.test(text) ? "'" : '') + text + '"';
}

function csv(rows) {
  const columns = Object.keys(rows[0]);
  return Buffer.from([columns.map(csvCell).join(','),
    ...rows.map(row => columns.map(key => csvCell(row[key])).join(','))].join('\r\n'));
}

function excel(rows) {
  const xlsx = require('xlsx');
  const book = xlsx.utils.book_new();
  const columns = Object.keys(rows[0]);
  const values = [columns, ...rows.map(row => columns.map(key => String(row[key] ?? '')))];
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(values), 'Novi PIB');
  return xlsx.write(book, { type: 'buffer', bookType: 'xlsx', compression: true });
}

// No client paths or original files on disk. A short-lived result belongs to
// the same authenticated session, including the intermediate CSV used in step 3.
const results = new Map();
const maxBytes = 64 * 1024 * 1024;
function saveResult(session, name, buffer) {
  if (!session || buffer.length > maxBytes) throw new Error();
  let size = buffer.length;
  for (const entry of results.values()) size += entry.buffer.length;
  while (size > maxBytes || results.size >= 24) {
    const [oldest, entry] = results.entries().next().value;
    size -= entry.buffer.length;
    results.delete(oldest);
  }
  const id = randomBytes(16).toString('hex');
  results.set(id, { session, name, buffer });
  setTimeout(() => results.delete(id), 30 * 60 * 1000).unref();
  return id;
}

function getResult(session, id) {
  const entry = results.get(id);
  if (entry && entry.session === session) return entry;
}

module.exports = { readFile, csvCell, generate, saveResult, getResult };
