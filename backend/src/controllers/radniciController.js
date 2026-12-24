const diagnostics = require('../utils/diagnostics')(__filename);
const { executeQuery, getConnection } = require('../config/database');
const { validId, approvedAdmin } = require('../middleware/accountSecurity');

// Lock the current owner while changing a worker and the associated contract.
// A failed contract write must not leave a partial worker record.
async function workerTransaction(operation) {
  const connection = await getConnection();
  try {
    await connection.beginTransaction();
    const query = async (sql, params) => (await connection.execute(sql, params))[0];
    const value = await operation(query);
    await connection.commit();
    return value;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function validWorkplace(query, owner, company, position) {
  if (!validId(company) || typeof position !== 'string') return false;
  const match = /^(custom|template)_([1-9][0-9]*)$/.exec(position);
  if (!match || !validId(match[2])) return false;
  const source = match[1] === 'template' ? 'pozicije_templates p ON p.id = ?'
    : 'pozicije p ON p.id = ? AND p.user_id = f.user_id';
  const [row] = await query(
    `SELECT f.id FROM firme f JOIN ${source} WHERE f.id = ? AND f.user_id = ? FOR UPDATE`,
    [match[2], company, owner]
  );
  return Boolean(row);
}

async function lockWorker(query, owner, id) {
  if (!validId(id)) return null;
  const [worker] = await query(
    `SELECT r.firma_id FROM radnici r JOIN firme f ON f.id = r.firma_id
     WHERE r.id = ? AND f.user_id = ? FOR UPDATE`, [id, owner]
  );
  return worker;
}

const unavailable = res => res.status(404).json({
  success: false, message: 'Radnik, firma ili pozicija nije pronađena',
});

const radniciController = {
  // GET /api/radnici - dobij radnike za firme ulogovanog korisnika
  getAllRadnici: async (req, res) => {
    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const user = req.session.user;

      // Dobij radnike samo za firme koje pripadaju ovom korisniku
      const radnici = await executeQuery(
        `
        SELECT r.id, r.ime, r.prezime, r.jmbg, r.grad, r.adresa,
               r.pozicija_id, r.firma_id, r.datum_zaposlenja, r.visina_zarade,
               r.tip_radnog_vremena, r.tip_ugovora, r.datum_prestanka, r.napomene,
               r.status, r.subota,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.naziv
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.naziv
                   ELSE 'Nespecifikovano'
                 END
               ) as pozicija_naziv,
               f.naziv as firma_naziv,
               u.vrsta_ugovora
        FROM radnici r
        JOIN firme f ON f.id = r.firma_id
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = f.user_id
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        LEFT JOIN ugovori u ON r.id = u.radnik_id AND u.firma_id = f.id
        WHERE f.user_id = ?
        ORDER BY r.prezime, r.ime
      `,
        [user.id]
      );

      res.json(radnici);
    } catch (error) {
      res.status(500).json({ message: 'Greška na serveru' });
    }
  },

  // GET /api/radnici/firma/:firmaId - dobij radnike po firmi
  getRadniciByFirma: async (req, res) => {
    const { firmaId } = req.params;
    const user = req.session.user;
    const admin = user.role === 'admin' && approvedAdmin(user.id);
    try {
      const radnici = await executeQuery(
        `
        SELECT r.id, r.ime, r.prezime, r.jmbg, r.grad, r.adresa,
               r.pozicija_id, r.firma_id, r.datum_zaposlenja, r.visina_zarade,
               r.tip_radnog_vremena, r.tip_ugovora, r.datum_prestanka, r.napomene,
               r.status, r.subota,
               EXISTS (SELECT 1 FROM otkazi ot WHERE ot.radnik_id = r.id) AS ima_otkaz,
               COALESCE(pt.naziv, p.naziv, 'Nespecifikovano') AS pozicija_naziv,
               COALESCE(pt.opis_poslova, p.opis_poslova, '') AS opis_poslova,
               u.vrsta_ugovora,
               o.id AS otkaz_id, o.tip_otkaza, o.datum_otkaza,
               (o.user_id = f.user_id) AS moze_obrisati_otkaz
        FROM radnici r
        JOIN firme f ON f.id = r.firma_id
        LEFT JOIN otkazi o ON o.id = (
          SELECT ot.id FROM otkazi ot WHERE ot.radnik_id = r.id
          ORDER BY ot.created_at DESC, ot.id DESC LIMIT 1
        ) ${admin ? '' : 'AND o.user_id = f.user_id'}
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = f.user_id
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        LEFT JOIN ugovori u ON r.id = u.radnik_id AND u.firma_id = f.id
        WHERE r.firma_id = ? AND f.user_id = ?
        ORDER BY r.prezime, r.ime
      `,
        [firmaId, req.session.user.id]
      );
      res.json(radnici);
    } catch (error) {
      res.status(500).json({ message: 'Greška na serveru' });
    }
  },

  // GET /api/radnici/:id - dobij radnika po ID-u (samo ako pripada korisniku)
  getRadnikById: async (req, res) => {
    const { id } = req.params;
    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const isAdmin = req.session.user.role === 'admin' && approvedAdmin(req.session.user.id);

      const user = req.session.user;

      // Ako je admin, dobij radnika bez provjere vlasništva, inače provjeri vlasništvo
      let query, params;
      if (isAdmin) {
        query = `
        SELECT r.id, r.ime, r.prezime, r.jmbg, r.grad, r.adresa,
               r.pozicija_id, r.firma_id, r.datum_zaposlenja, r.visina_zarade,
               r.tip_radnog_vremena, r.tip_ugovora, r.datum_prestanka, r.napomene,
               r.status, r.subota,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.naziv
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.naziv
                   ELSE 'Nespecifikovano'
                 END
               ) as pozicija_naziv,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.opis_poslova
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.opis_poslova
                   ELSE ''
                 END
               ) as opis_poslova,
               f.naziv as firma_naziv,
               u.vrsta_ugovora
        FROM radnici r
        JOIN firme f ON f.id = r.firma_id
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = f.user_id
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        LEFT JOIN ugovori u ON r.id = u.radnik_id AND u.firma_id = f.id
        WHERE r.id = ?
      `;
        params = [id];
      } else {
        query = `
        SELECT r.id, r.ime, r.prezime, r.jmbg, r.grad, r.adresa,
               r.pozicija_id, r.firma_id, r.datum_zaposlenja, r.visina_zarade,
               r.tip_radnog_vremena, r.tip_ugovora, r.datum_prestanka, r.napomene,
               r.status, r.subota,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.naziv
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.naziv
                   ELSE 'Nespecifikovano'
                 END
               ) as pozicija_naziv,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.opis_poslova
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.opis_poslova
                   ELSE ''
                 END
               ) as opis_poslova,
               f.naziv as firma_naziv,
               u.vrsta_ugovora
        FROM radnici r
        JOIN firme f ON f.id = r.firma_id
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = f.user_id
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        LEFT JOIN ugovori u ON r.id = u.radnik_id AND u.firma_id = f.id
        WHERE r.id = ? AND f.user_id = ?
      `;
        params = [id, user.id];
      }

      const [radnik] = await executeQuery(query, params);

      if (!radnik) {
        return res.status(404).json({
          message: 'Radnik nije pronađen ili nemate dozvolu za pristup',
        });
      }
      res.json(radnik);
    } catch (error) {
      res.status(500).json({ message: 'Greška na serveru' });
    }
  },

  // POST /api/radnici - dodaj novog radnika (samo u svoje firme)
  addRadnik: async (req, res) => {
    const {
      ime,
      prezime,
      jmbg,
      grad,
      adresa,
      pozicija_id,
      firma_id,
      datum_zaposlenja,
      visina_zarade,
      tip_radnog_vremena,
      tip_ugovora,
      vrsta_ugovora,
      datum_prestanka,
      napomene,
      subota,
    } = req.body;

    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const user = req.session.user;

      if (
        !ime ||
        !prezime ||
        !jmbg ||
        !grad ||
        !adresa ||
        !pozicija_id ||
        !firma_id ||
        !datum_zaposlenja ||
        !visina_zarade ||
        !vrsta_ugovora
      ) {
        return res
          .status(400)
          .json({ message: 'Sva obavezna polja moraju biti popunjena' });
      }

      // Validacija JMBG dužine
      if (jmbg.length !== 13) {
        return res
          .status(400)
          .json({ message: 'JMBG mora imati tačno 13 cifara' });
      }

      const radnikId = await workerTransaction(async query => {
        if (!await validWorkplace(query, user.id, firma_id, pozicija_id)) return null;
        // Dodaj radnika u bazu
        const result = await query(
          `INSERT INTO radnici (
            ime, prezime, jmbg, grad, adresa, pozicija_id, firma_id,
            datum_zaposlenja, visina_zarade, tip_radnog_vremena,
            tip_ugovora, datum_prestanka, napomene, subota
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            ime,
            prezime,
            jmbg,
            grad,
            adresa,
            pozicija_id,
            firma_id,
            datum_zaposlenja,
            visina_zarade,
            tip_radnog_vremena || 'puno_8h',
            tip_ugovora || 'na_neodredjeno',
            datum_prestanka || null,
            napomene || null,
            subota !== undefined ? (subota ? 1 : 0) : 1, // Konvertuj boolean u 1/0 za MySQL
          ]
        );

        const radnikId = result.insertId;

        // Automatski kreiraj ugovor za novog radnika
        const vrstaUgovoraText = {
          ugovor_o_radu: 'Ugovor o radu',
          ugovor_o_djelu: 'Ugovor o djelu',
          ugovor_o_dopunskom_radu: 'Ugovor o dopunskom radu',
          autorski_ugovor: 'Autorski ugovor',
          ugovor_o_pozajmnici: 'Ugovor o pozajmnici',
        };

        await query(
          `INSERT INTO ugovori (
            firma_id, radnik_id, datum, tip_ugovora,
            sadrzaj, vrsta_ugovora
          ) VALUES (?, ?, ?, ?, ?, ?)`,
          [
            firma_id,
            radnikId,
            datum_zaposlenja,
            tip_ugovora || 'na_neodredjeno',
            vrstaUgovoraText[vrsta_ugovora] || 'Ugovor',
            vrsta_ugovora,
          ]
        );

        return radnikId;
      });
      if (!radnikId) return unavailable(res);
      res.json({ success: true, radnikId: radnikId });
    } catch (error) {
      res
        .status(500)
        .json({ message: 'Greška na serveru' });
    }
  },

  // PUT /api/radnici/:id - ažuriraj radnika (samo ako pripada korisniku)
  updateRadnik: async (req, res) => {
    const { id } = req.params;
    const {
      ime,
      prezime,
      jmbg,
      grad,
      adresa,
      pozicija_id,
      firma_id,
      datum_zaposlenja,
      visina_zarade,
      tip_radnog_vremena,
      tip_ugovora,
      datum_prestanka,
      napomene,
      vrsta_ugovora,
      subota,
    } = req.body;

    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const user = req.session.user;

      if (
        !ime ||
        !prezime ||
        !jmbg ||
        !pozicija_id ||
        !firma_id ||
        !datum_zaposlenja ||
        !visina_zarade
      ) {
        return res
          .status(400)
          .json({ message: 'Sva obavezna polja moraju biti popunjena' });
      }

      // Konvertuj datume u MySQL format
      const formatDate = date => {
        if (!date) return null;
        if (typeof date === 'string' && date.includes('T')) {
          // ISO format - uzmi samo datum deo
          return date.split('T')[0];
        }
        return date;
      };

      const saved = await workerTransaction(async query => {
        const worker = await lockWorker(query, user.id, id);
        if (!worker || !await validWorkplace(query, user.id, firma_id, pozicija_id)) return false;
        // Editing a worker must never silently change the employer on existing contracts.
        if (String(worker.firma_id) !== String(firma_id)) {
          const [contract] = await query(
            'SELECT id FROM ugovori WHERE radnik_id = ? LIMIT 1 FOR UPDATE', [id]
          );
          if (contract) return 'linked';
        }
        // Ažuriraj radnika
        await query(
          `UPDATE radnici SET
            ime = ?, prezime = ?, jmbg = ?, grad = ?, adresa = ?, pozicija_id = ?, firma_id = ?,
            datum_zaposlenja = ?, visina_zarade = ?, tip_radnog_vremena = ?,
            tip_ugovora = ?, datum_prestanka = ?, napomene = ?, subota = ?
          WHERE id = ?`,
          [
            ime,
            prezime,
            jmbg,
            grad || null,
            adresa || null,
            pozicija_id,
            firma_id,
            formatDate(datum_zaposlenja),
            visina_zarade,
            tip_radnog_vremena || 'puno_8h',
            tip_ugovora || 'na_neodredjeno',
            formatDate(datum_prestanka),
            napomene || null,
            subota !== undefined ? (subota ? 1 : 0) : 1, // Konvertuj boolean u 1/0 za MySQL
            id,
          ]
        );

        if (vrsta_ugovora) {
          await query(
            'UPDATE ugovori SET vrsta_ugovora = ? WHERE radnik_id = ? AND firma_id = ?',
            [vrsta_ugovora, id, worker.firma_id]
          );
        }
        return true;
      });
      if (!saved) return unavailable(res);
      if (saved === 'linked') {
        return res.status(409).json({
          success: false, message: 'Radnik ima ugovor. Promjena poslodavca zahtijeva zaseban ugovor.',
        });
      }

      res.json({ success: true, message: 'Radnik je uspešno ažuriran' });
    } catch (error) {
      diagnostics.error('Error updating radnik:', error.code);
      res
        .status(500)
        .json({ message: 'Greška na serveru' });
    }
  },

  // DELETE /api/radnici/:id - obriši radnika (samo ako pripada korisniku)
  deleteRadnik: async (req, res) => {
    const { id } = req.params;
    const { force } = req.query; // Opcija za forsiranje brisanja

    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const user = req.session.user;

      const count = await workerTransaction(async query => {
        const worker = await lockWorker(query, user.id, id);
        if (!worker) return null;
        const contracts = await query(
          'SELECT firma_id FROM ugovori WHERE radnik_id = ? FOR UPDATE', [id]
        );
        if (contracts.some(record => record.firma_id !== worker.firma_id)) return null;
        if (contracts.length && force !== 'true') return contracts.length;
        if (contracts.length) {
          await query('DELETE FROM ugovori WHERE radnik_id = ? AND firma_id = ?', [id, worker.firma_id]);
        }
        await query('DELETE FROM radnici WHERE id = ? AND firma_id = ?', [id, worker.firma_id]);
        return contracts.length;
      });
      if (count === null) return unavailable(res);
      if (count > 0 && force !== 'true') {
        return res.status(400).json({
          success: false,
          message: `Radnik ima ${count} povezan(ih) ugovor(a). Da li želite da obrišete radnika i sve povezane ugovore?`,
          hasContracts: true,
          contractCount: count,
        });
      }

      res.json({
        success: true,
        message:
          force === 'true' && count > 0
            ? `Radnik i ${count} povezan(ih) ugovor(a) su uspešno obrisani`
            : 'Radnik je uspešno obrisan',
      });
    } catch (error) {
      // Specifično rukovanje foreign key greškom
      if (error.code === 'ER_ROW_IS_REFERENCED_2') {
        res.status(400).json({
          success: false,
          message: 'Ne možete obrisati radnika jer ima povezane ugovore.',
        });
      } else {
        res.status(500).json({
          success: false,
          message: 'Greška na serveru',
        });
      }
    }
  },

  // GET /api/radnici/search - pretraži radnike
  searchRadnici: async (req, res) => {
    try {
      // Proveri autentifikaciju
      if (!req.session || !req.session.user) {
        return res.status(401).json({ message: 'Nije autentifikovan' });
      }

      const query = req.query.q;

      if (!query || query.trim().length < 2) {
        return res.json([]);
      }

      const user = req.session.user;

      // Pretraži radnike sa svim potrebnim podacima
      const searchTerm = `%${query.trim()}%`;
      const radnici = await executeQuery(
        `
        SELECT r.id, r.ime, r.prezime, r.jmbg, r.grad, r.adresa,
               r.pozicija_id, r.firma_id, r.datum_zaposlenja, r.visina_zarade,
               r.tip_radnog_vremena, r.tip_ugovora, r.datum_prestanka, r.napomene,
               r.status,
               COALESCE(
                 CASE
                   WHEN r.pozicija_id LIKE 'template_%' THEN pt.naziv
                   WHEN r.pozicija_id LIKE 'custom_%' THEN p.naziv
                   ELSE 'Nespecifikovano'
                 END
               ) as pozicija,
               f.naziv as firma
        FROM radnici r
        JOIN firme f ON f.id = r.firma_id
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = f.user_id
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        WHERE f.user_id = ? AND (
          r.ime LIKE ? OR
          r.prezime LIKE ? OR
          CONCAT(r.ime, ' ', r.prezime) LIKE ? OR
          r.jmbg LIKE ? OR
          f.naziv LIKE ? OR
          COALESCE(
            CASE
              WHEN r.pozicija_id LIKE 'template_%' THEN pt.naziv
              WHEN r.pozicija_id LIKE 'custom_%' THEN p.naziv
              ELSE 'Nespecifikovano'
            END
          ) LIKE ?
        )
        ORDER BY r.prezime, r.ime
        LIMIT 10
      `,
        [
          user.id,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
          searchTerm,
        ]
      );

      res.json(radnici);
    } catch (error) {
      diagnostics.error('Search radnici error:', error.code);
      res.status(500).json({ message: 'Greška na serveru' });
    }
  },

  // POST /api/radnici/produzi-ugovor - produžavanje ugovora radnika
  produzUgovor: async (req, res) => {
    try {
      const { radnik_id, novi_datum_prestanka } = req.body;
      if (!validId(radnik_id) || typeof novi_datum_prestanka !== 'string' || !novi_datum_prestanka) {
        return res.status(400).json({ message: 'Neispravan radnik ili datum' });
      }
      const result = await executeQuery(
        `UPDATE radnici r JOIN firme f ON f.id = r.firma_id SET r.datum_prestanka = ?
         WHERE r.id = ? AND f.user_id = ?`,
        [novi_datum_prestanka, radnik_id, req.session.user.id]
      );
      if (!result.affectedRows) return res.status(404).json({ message: 'Radnik nije pronađen' });

      res.json({
        success: true,
        message: 'Ugovor je uspešno produžen',
        affectedRows: result.affectedRows,
      });
    } catch (error) {
      diagnostics.error('Greška pri produžavanju ugovora:', error.code);
      res.status(500).json({
        success: false,
        message: 'Greška na serveru',
      });
    }
  },
};

module.exports = radniciController;
