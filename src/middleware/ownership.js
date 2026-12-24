const { executeQuery } = require('../config/database');
const { validId, approvedAdmin } = require('./accountSecurity');

// Only server-defined joins. All paths end at the owner of the company.
const worker = 'radnici r JOIN firme f ON f.id = r.firma_id';
const loan = 'pozajmnice p JOIN firme f ON f.id = p.firma_id';
const relations = {
  firma: ['firme f', 'f.id'],
  radnik: [worker, 'r.id'],
  odmor: ['godisnji_odmori g JOIN radnici r ON r.id = g.radnik_id JOIN firme f ON f.id = r.firma_id', 'g.id'],
  // Kontroler pregleda dodatno provjerava autora. Brisanje uvijek zahtijeva autorstvo.
  pregledOtkaza: ['otkazi o JOIN radnici r ON r.id = o.radnik_id JOIN firme f ON f.id = r.firma_id', 'o.id'],
  otkaz: ['otkazi o JOIN radnici r ON r.id = o.radnik_id JOIN firme f ON f.id = r.firma_id AND f.user_id = o.user_id', 'o.id'],
  zajmodavac: ['zajmodavci z JOIN firme f ON f.id = z.firma_id', 'z.id'],
  pozajmica: [loan, 'p.id'],
  povracaj: ['pozajmica_povracaji pp JOIN pozajmnice p ON p.id = pp.pozajmica_id JOIN firme f ON f.id = p.firma_id', 'pp.id'],
};

const denied = res => res.status(404).json({ success: false, message: 'Podaci nijesu pronađeni' });
const invalid = res => res.status(400).json({ success: false, message: 'Neispravan identifikator' });
const failed = res => res.status(500).json({ success: false, message: 'Greška pri provjeri pristupa' });

function owned(resource, key = 'id', source = 'params', adminRead = false) {
  const [from, column] = relations[resource];
  return async function checkOwner(req, res, next) {
    const id = req[source]?.[key];
    if (!validId(id)) return invalid(res);
    const user = req.session.user;
    const allowRead = adminRead && ['GET', 'HEAD'].includes(req.method) &&
      user.role === 'admin' && approvedAdmin(user.id);
    try {
      const [match] = await executeQuery(
        `SELECT 1 FROM ${from} WHERE ${column} = ?` + (allowRead ? '' : ' AND f.user_id = ?'),
        allowRead ? [id] : [id, user.id]
      );
      if (!match) return denied(res);
    } catch {
      return failed(res);
    }
    next();
  };
}

async function loanParty(req, res, next) {
  const data = req.body;
  const owner = req.session.user.id;
  try {
    // Older edit forms omit the party type or leave the lender unchanged.
    let current;
    if (req.method === 'PUT') {
      [current] = await executeQuery(
        `SELECT p.firma_id, p.pozajmilac_tip, p.radnik_id, p.zajmodavac_id
         FROM ${loan} WHERE p.id = ? AND f.user_id = ?`, [req.params.id, owner]
      );
      if (!current) return denied(res);
    }
    const type = data.pozajmilac_tip || current?.pozajmilac_tip ||
      (data.zajmodavac_id ? 'zajmodavac' : 'radnik');
    if (!['radnik', 'zajmodavac'].includes(type)) return invalid(res);
    const company = data.firma_id ?? current?.firma_id;
    const key = type + '_id';
    const party = data[key] ?? current?.[key];
    if (!validId(company) || !validId(party)) return invalid(res);
    const [from, column] = relations[type];
    const [match] = await executeQuery(
      `SELECT 1 FROM ${from} WHERE ${column} = ? AND f.id = ? AND f.user_id = ?`,
      [party, company, owner]
    );
    if (!match) return denied(res);
    Object.assign(data, {
      firma_id: company, pozajmilac_tip: type, radnik_id: null, zajmodavac_id: null, [key]: party,
    });
  } catch {
    return failed(res);
  }
  next();
}

module.exports = { owned, loanParty };
