'use strict';

const { getConnection } = require('../config/database');

function joinCompanies(companies, contacts) {
  const byPib = new Map(contacts.map(row => [row.pib, row]));
  return companies.map(company => {
    const match = byPib.get(company.pib);
    const email = match?.email || company.email || '';
    return {
      ...company, email, telefon: match?.telefon || company.telefon || '',
      web: match?.web || company.web || '', kd: match?.kd || company.kd || '',
      ima_email: email ? 'DA' : 'NE', validan_email: email ? 'DA' : 'NE',
    };
  });
}

function uniqueCompanies(rows) {
  const score = r => (r.email ? 3 : 0) + (r.telefon ? 2 : 0) + (r.web ? 1 : 0) + (r.naziv ? 1 : 0);
  const byPib = new Map();
  for (const row of rows) {
    const old = byPib.get(row.pib);
    if (!old || score(row) > score(old)) byPib.set(row.pib, row);
  }
  return [...byPib.values()];
}

async function insert(db, row) {
  const staff = parseInt(row['Broj zaposlenih'], 10) || 0;
  const revenue = parseInt(row.Prihod, 10) || 0;
  const type = staff >= 250 ? 'large' : staff >= 50 ? 'medium' : staff >= 10 ? 'small' : 'micro';
  const category = revenue >= 1000000 ? 'high' : revenue >= 100000 ? 'medium' : 'low';
  await db.execute(
    'INSERT INTO emails (pib, naziv, grad, email, telefon, web, kd, broj_zaposlenih, prihod, ' +
    'opted_in, status, source, tip_firme, kategorija_prihoda, datum_dodavanja, created_at, updated_at) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW(), NOW())',
    [row.pib, row.naziv || 'Nepoznato ime', row.grad || null, row.email || null, row.telefon || null,
      row.web || null, row.kd || null, row['Broj zaposlenih'] || null, revenue, row.email ? 1 : 0,
      'active', 'csv_import_2025', type, category]
  );
}

async function update(db, row) {
  // Do not erase existing contact details when optional columns are missing.
  const [existing] = await db.execute('SELECT id FROM emails WHERE pib = ? FOR UPDATE', [row.pib]);
  const contact = [row.naziv || null, row.email || null, row.telefon || null, row.web || null, row.kd || null];
  if (existing.length) {
    await db.execute(
      'UPDATE emails SET naziv=COALESCE(?,naziv), email=COALESCE(?,email), telefon=COALESCE(?,telefon), ' +
      'web=COALESCE(?,web), kd=COALESCE(?,kd), opted_in=COALESCE(?,opted_in), ' +
      'poslednja_aktivnost=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE pib=?',
      [...contact, row.email ? 1 : null, row.pib]
    );
    return 'updated';
  }
  await db.execute(
    'INSERT INTO emails (pib, naziv, grad, email, telefon, web, kd, opted_in, status, source) ' +
    'VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    [row.pib, row.naziv || 'Nova firma', row.grad || '', ...contact.slice(1), row.email ? 1 : 0,
      'active', 'csv_update']
  );
  return 'new';
}

async function importCompanies(rows, mode) {
  const db = await getConnection();
  const stats = { total: rows.length, inserted: 0, errors: 0, updated: 0, new: 0 };
  try {
    await db.beginTransaction();
    for (const row of rows) {
      if (mode === 'update') stats[await update(db, row)]++;
      else {
        await insert(db, row);
        stats.inserted++;
      }
    }
    await db.commit();
    return stats;
  } catch (error) {
    await db.rollback();
    throw error;
  } finally {
    db.release();
  }
}

module.exports = { joinCompanies, uniqueCompanies, importCompanies };
