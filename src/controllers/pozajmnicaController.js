const diagnostics = require('../utils/diagnostics')(__filename);
const { executeQuery } = require('../config/database');

// Kreiraj novu pozajmicu
exports.createPozajmica = async (req, res) => {

  const {
    firma_id,
    radnik_id,
    zajmodavac_id,
    pozajmilac_tip,
    iznos,
    svrha,
    broj_ugovora,
    datum_izdavanja,
    datum_dospeća,
    napomene,
  } = req.body;

  try {
    // Validacija pozajmilac_tip
    if (pozajmilac_tip && !['radnik', 'zajmodavac'].includes(pozajmilac_tip)) {
      return res.status(400).json({
        success: false,
        message: 'Pozajmilac tip mora biti "radnik" ili "zajmodavac"',
      });
    }

    // Validacija na osnovu tipa pozajmioca
    if (pozajmilac_tip === 'radnik' && !radnik_id) {
      return res.status(400).json({
        success: false,
        message: 'Radnik ID je obavezan kada je pozajmilac tip "radnik"',
      });
    }

    if (pozajmilac_tip === 'zajmodavac' && !zajmodavac_id) {
      return res.status(400).json({
        success: false,
        message:
          'Zajmodavac ID je obavezan kada je pozajmilac tip "zajmodavac"',
      });
    }

    // Proveri da li broj ugovora već postoji u toj firmi
    const existingContract = await executeQuery(
      'SELECT id FROM pozajmnice WHERE broj_ugovora = ? AND firma_id = ?',
      [broj_ugovora, firma_id]
    );

    if (existingContract.length > 0) {
      return res.status(400).json({
        success: false,
        message: 'Broj ugovora već postoji',
      });
    }

    const result = await executeQuery(
      `INSERT INTO pozajmnice (firma_id, radnik_id, zajmodavac_id, pozajmilac_tip, iznos, svrha, broj_ugovora,
       datum_izdavanja, datum_dospeća, napomene)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        firma_id || null,
        pozajmilac_tip === 'radnik' ? radnik_id : null,
        pozajmilac_tip === 'zajmodavac' ? zajmodavac_id : null,
        pozajmilac_tip || 'radnik',
        iznos || null,
        svrha || null,
        broj_ugovora || null,
        datum_izdavanja || null,
        datum_dospeća || null,
        napomene || null,
      ]
    );

    res.json({
      success: true,
      pozajmnicaId: result.insertId,
      message: 'Pozajmica je uspešno kreirana',
    });
  } catch (error) {
    diagnostics.error('=== ERROR CREATING POZAJMICA ===');
    diagnostics.error('Error details:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri kreiranju pozajmice',
    });
  }
};

// Dohvati sve pozajmice
exports.getAllPozajmice = async (req, res) => {
  try {
    if (!req.session || !req.session.user) {
      return res.status(401).json({
        success: false,
        message: 'Nije autentifikovan',
      });
    }

    const userId = req.session.user.id;
    let pozajmice = [];

    // UNIFIKOVANA LOGIKA - SVI korisnici (admin, firma, agencija) vide samo SVOJE firme
    const firme = await executeQuery('SELECT id FROM firme WHERE user_id = ?', [
      userId,
    ]);

    if (firme.length === 0) {
      return res.json({
        success: true,
        pozajmice: [],
      });
    }

    // Kreiraj listu ID-jeva firmi
    const firmaIds = firme.map(f => f.id);
    const placeholders = firmaIds.map(() => '?').join(',');

    pozajmice = await executeQuery(
      `SELECT p.*,
              f.naziv as firma_naziv,
              r.ime as radnik_ime, r.prezime as radnik_prezime,
              z.ime as zajmodavac_ime, z.prezime as zajmodavac_prezime,
              z.jmbg as zajmodavac_jmbg, z.ziro_racun as zajmodavac_ziro_racun
       FROM pozajmnice p
       LEFT JOIN firme f ON p.firma_id = f.id
       LEFT JOIN radnici r ON p.radnik_id = r.id AND r.firma_id = p.firma_id
       LEFT JOIN zajmodavci z ON p.zajmodavac_id = z.id AND z.firma_id = p.firma_id
       WHERE p.firma_id IN (${placeholders})
       ORDER BY p.datum_izdavanja DESC`,
      firmaIds
    );

    res.json({
      success: true,
      pozajmice,
    });
  } catch (error) {
    diagnostics.error('Error fetching pozajmice:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri dohvaćanju pozajmica',
    });
  }
};

// Dohvati pozajmice po firmi
exports.getPozajmiceByFirma = async (req, res) => {
  const { firmaId } = req.params;
  const userId = req.session.user.id;

  try {
    // Prvo proveri da li firma pripada korisniku
    const firma = await executeQuery(
      'SELECT id FROM firme WHERE id = ? AND user_id = ?',
      [firmaId, userId]
    );

    if (firma.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Firma nije pronađena',
      });
    }

    const pozajmice = await executeQuery(
      `SELECT p.*,
              f.naziv as firma_naziv,
              r.ime as radnik_ime, r.prezime as radnik_prezime,
              z.ime as zajmodavac_ime, z.prezime as zajmodavac_prezime,
              z.jmbg as zajmodavac_jmbg, z.ziro_racun as zajmodavac_ziro_racun,
              COALESCE(SUM(pp.iznos_povracaja), 0) as ukupno_vraceno,
              (p.iznos - COALESCE(SUM(pp.iznos_povracaja), 0)) as preostalo_dugovanje
       FROM pozajmnice p
       LEFT JOIN firme f ON p.firma_id = f.id
       LEFT JOIN radnici r ON p.radnik_id = r.id AND r.firma_id = p.firma_id
       LEFT JOIN zajmodavci z ON p.zajmodavac_id = z.id AND z.firma_id = p.firma_id
       LEFT JOIN pozajmica_povracaji pp ON p.id = pp.pozajmica_id
       WHERE p.firma_id = ?
       GROUP BY p.id
       ORDER BY p.datum_izdavanja DESC`,
      [firmaId]
    );

    res.json({
      success: true,
      pozajmice,
    });
  } catch (error) {
    diagnostics.error('Error fetching pozajmice by firma:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri dohvaćanju pozajmica',
    });
  }
};

// Ažuriraj pozajmicu
exports.updatePozajmica = async (req, res) => {
  const { id } = req.params;
  const {
    firma_id,
    radnik_id,
    iznos,
    svrha,
    broj_ugovora,
    datum_izdavanja,
    datum_dospeća,
    status,
    napomene,
  } = req.body;

  try {
    await executeQuery(
      `UPDATE pozajmnice SET
       firma_id = ?, radnik_id = ?, zajmodavac_id = ?, pozajmilac_tip = ?, iznos = ?, svrha = ?, broj_ugovora = ?,
       datum_izdavanja = ?, datum_dospeća = ?, status = ?, napomene = ?
       WHERE id = ? AND firma_id IN (SELECT id FROM firme WHERE user_id = ?)`,
      [
        firma_id || null,
        radnik_id || null,
        req.body.zajmodavac_id,
        req.body.pozajmilac_tip,
        iznos || null,
        svrha || null,
        broj_ugovora || null,
        datum_izdavanja || null,
        datum_dospeća || null,
        status || null,
        napomene || null,
        id,
        req.session.user.id,
      ]
    );

    res.json({
      success: true,
      message: 'Pozajmica je uspešno ažurirana',
    });
  } catch (error) {
    diagnostics.error('Error updating pozajmica:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri ažuriranju pozajmice',
    });
  }
};

// Obriši pozajmicu
exports.deletePozajmica = async (req, res) => {
  const { id } = req.params;

  try {
    await executeQuery(
      'DELETE FROM pozajmnice WHERE id = ? AND firma_id IN (SELECT id FROM firme WHERE user_id = ?)',
      [id, req.session.user.id]
    );

    res.json({
      success: true,
      message: 'Pozajmica je uspešno obrisana',
    });
  } catch (error) {
    diagnostics.error('Error deleting pozajmica:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri brisanju pozajmice',
    });
  }
};

// Dohvati sledeći broj ugovora za specifičnu firmu
exports.getNextBrojUgovora = async (req, res) => {
  try {
    const { firmaId } = req.params;
    const userId = req.session.user.id;
    const currentYear = new Date().getFullYear();

    // Proveri da li firma pripada ovom korisniku
    const firmaCheck = await executeQuery(
      'SELECT id FROM firme WHERE id = ? AND user_id = ?',
      [firmaId, userId]
    );

    if (firmaCheck.length === 0) {
      return res.status(403).json({
        success: false,
        message: 'Nemate dozvolu za pristup ovoj firmi',
      });
    }

    // Pronađi najveći broj ugovora za ovu firmu u trenutnoj godini
    const result = await executeQuery(
      `SELECT MAX(CAST(SUBSTRING_INDEX(broj_ugovora, '/', 1) AS UNSIGNED)) as maxNumber
       FROM pozajmnice
       WHERE firma_id = ? AND broj_ugovora LIKE ?`,
      [firmaId, `%/${currentYear}`]
    );

    const maxNumber = result[0]?.maxNumber || 0;
    const nextNumber = maxNumber + 1;
    const nextBrojUgovora = `${nextNumber
      .toString()
      .padStart(3, '0')}/${currentYear}`;

    res.json({
      success: true,
      nextBrojUgovora: nextBrojUgovora,
    });
  } catch (error) {
    diagnostics.error('Error getting next broj ugovora:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri generisanju broja ugovora',
    });
  }
};

// Dohvati jednu pozajmicu po ID
exports.getPozajmicaById = async (req, res) => {
  const { id } = req.params;
  const userId = req.session.user.id;

  try {

    const pozajmice = await executeQuery(
      `SELECT p.*,
              f.naziv as firma_naziv,
              f.adresa as firma_adresa,
              f.pib as firma_pib,
              f.ziro_racun as firma_ziro_racun,
              f.direktor_ime_prezime as direktor_ime_prezime,
              f.direktor_jmbg as direktor_jmbg,
              f.grad as firma_grad,
              r.ime as radnik_ime, r.prezime as radnik_prezime, r.jmbg as radnik_jmbg,
              z.ime as zajmodavac_ime, z.prezime as zajmodavac_prezime,
              z.jmbg as zajmodavac_jmbg, z.ziro_racun as zajmodavac_ziro_racun
       FROM pozajmnice p
       LEFT JOIN firme f ON p.firma_id = f.id
       LEFT JOIN radnici r ON p.radnik_id = r.id AND r.firma_id = p.firma_id
       LEFT JOIN zajmodavci z ON p.zajmodavac_id = z.id AND z.firma_id = p.firma_id
       WHERE p.id = ? AND f.user_id = ?`,
      [id, userId]
    );

    if (pozajmice.length === 0) {
      return res.status(404).json({
        success: false,
        message: 'Pozajmica nije pronađena',
      });
    }

    res.json({
      success: true,
      pozajmica: pozajmice[0],
    });
  } catch (error) {
    diagnostics.error('Error fetching pozajmica by id:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri dohvaćanju pozajmice',
    });
  }
};
