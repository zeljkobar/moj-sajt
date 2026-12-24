const diagnostics = require('../utils/diagnostics')(__filename);
const { executeQuery } = require('../config/database');

// Kreiraj novog zajmodavca
exports.createZajmodavac = async (req, res) => {

  const { ime, prezime, jmbg, ziro_racun } = req.body;
  const { firmaId } = req.params;

  try {
    const result = await executeQuery(
      'INSERT INTO zajmodavci (firma_id, ime, prezime, jmbg, ziro_racun) VALUES (?, ?, ?, ?, ?)',
      [firmaId, ime, prezime, jmbg || null, ziro_racun || null]
    );

    res.status(201).json({
      success: true,
      message: 'Zajmodavac je uspešno kreiran',
      data: {
        id: result.insertId,
        firma_id: firmaId,
        ime,
        prezime,
        jmbg: jmbg || null,
        ziro_racun: ziro_racun || null,
      },
    });
  } catch (error) {
    diagnostics.error('Error creating zajmodavac:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri kreiranju zajmodavca',
    });
  }
};

// Dohvati sve zajmodavce za firmu
exports.getZajmodavciByFirma = async (req, res) => {

  const { firmaId } = req.params;

  try {
    const zajmodavci = await executeQuery(
      'SELECT * FROM zajmodavci WHERE firma_id = ? ORDER BY ime, prezime',
      [firmaId]
    );

    res.json({
      success: true,
      data: zajmodavci,
    });
  } catch (error) {
    diagnostics.error('Error fetching zajmodavci:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri dohvatanju zajmodavaca',
    });
  }
};

// Ažuriraj zajmodavca
exports.updateZajmodavac = async (req, res) => {

  const { id } = req.params;
  const { ime, prezime, jmbg, ziro_racun } = req.body;

  try {
    const result = await executeQuery(
      'UPDATE zajmodavci SET ime = ?, prezime = ?, jmbg = ?, ziro_racun = ? WHERE id = ?',
      [ime, prezime, jmbg || null, ziro_racun || null, id]
    );

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Zajmodavac nije pronađen',
      });
    }

    res.json({
      success: true,
      message: 'Zajmodavac je uspešno ažuriran',
      data: {
        id,
        ime,
        prezime,
        jmbg: jmbg || null,
        ziro_racun: ziro_racun || null,
      },
    });
  } catch (error) {
    diagnostics.error('Error updating zajmodavac:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri ažuriranju zajmodavca',
    });
  }
};

// Obriši zajmodavca
exports.deleteZajmodavac = async (req, res) => {

  const { id } = req.params;

  try {
    // Proveri da li postoje pozajmice za ovog zajmodavca
    const pozajmiceCount = await executeQuery(
      'SELECT COUNT(*) as count FROM pozajmnice WHERE zajmodavac_id = ?',
      [id]
    );

    if (pozajmiceCount[0].count > 0) {
      return res.status(400).json({
        success: false,
        message: `Ne možete obrisati zajmodavca jer ima ${pozajmiceCount[0].count} aktivnih pozajmica`,
      });
    }

    const result = await executeQuery('DELETE FROM zajmodavci WHERE id = ?', [
      id,
    ]);

    if (result.affectedRows === 0) {
      return res.status(404).json({
        success: false,
        message: 'Zajmodavac nije pronađen',
      });
    }

    res.json({
      success: true,
      message: 'Zajmodavac je uspešno obrisan',
    });
  } catch (error) {
    diagnostics.error('Error deleting zajmodavac:', error.code);
    res.status(500).json({
      success: false,
      message: 'Greška pri brisanju zajmodavca',
    });
  }
};
