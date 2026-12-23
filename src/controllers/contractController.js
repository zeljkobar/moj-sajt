const { executeQuery } = require("../config/database");

// Svaki pristup ugovoru vežemo za vlasnika i istu firmu radnika.
const linked = `
  JOIN firme f ON f.id = u.firma_id
  JOIN radnici r ON r.id = u.radnik_id AND r.firma_id = f.id`;
const positions = `
  LEFT JOIN pozicije p ON p.user_id = f.user_id
    AND r.pozicija_id IN (CAST(p.id AS CHAR), CONCAT('custom_', p.id))
  LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)`;
const missing = res => res.status(404).json({ message: "Ugovor, firma ili radnik nije pronađen" });

// Dodaj novi ugovor
exports.addContract = async (req, res) => {
  const { firma_id, radnik_id, datum, tip_ugovora, sadrzaj } = req.body;
  try {
    const result = await executeQuery(
      `INSERT INTO ugovori (firma_id, radnik_id, datum, tip_ugovora, sadrzaj)
       SELECT f.id, r.id, ?, ?, ?
       FROM firme f JOIN radnici r ON r.firma_id = f.id
       WHERE f.user_id = ? AND f.id = ? AND r.id = ?`,
      [datum, tip_ugovora, sadrzaj, req.user.id, firma_id, radnik_id]
    );
    if (!result.affectedRows) return missing(res);
    res.json({ success: true, contractId: result.insertId });
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};

// Dohvati sve ugovore
exports.getAllContracts = async (req, res) => {
  try {
    const contracts = await executeQuery(
      `SELECT u.id, u.firma_id, u.radnik_id, u.datum, u.tip_ugovora, u.vrsta_ugovora,
              f.naziv as firma_naziv, r.ime as radnik_ime, r.prezime as radnik_prezime,
              COALESCE(pt.naziv, p.naziv) as pozicija_naziv
       FROM ugovori u ${linked} ${positions}
       WHERE f.user_id = ?
       ORDER BY u.datum DESC`, [req.user.id]
    );
    res.json(contracts);
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};

// Dohvati ugovor po ID-u sa podacima o firmi i radniku
exports.getContractById = async (req, res) => {
  const { id } = req.params;
  try {
    const [contract] = await executeQuery(
      `SELECT u.*, 
              f.naziv as firma_naziv, f.adresa as firma_adresa, f.pib as firma_pib, f.direktor_ime_prezime,
              r.ime as radnik_ime, r.prezime as radnik_prezime, r.jmbg as radnik_jmbg,
              r.datum_zaposlenja, r.visina_zarade, r.tip_radnog_vremena, r.tip_ugovora as radnik_tip_ugovora, r.datum_prestanka,
              COALESCE(pt.naziv, p.naziv) as pozicija_naziv,
              COALESCE(pt.opis_poslova, p.opis_poslova) as opis_poslova
       FROM ugovori u ${linked} ${positions}
       WHERE u.id = ? AND f.user_id = ?`,
      [id, req.user.id]
    );
    if (!contract) {
      return res.status(404).json({ message: "Ugovor nije pronađen" });
    }
    res.json(contract);
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};

// Ažuriraj ugovor
exports.updateContract = async (req, res) => {
  const { id } = req.params;
  const { firma_id, radnik_id, datum, tip_ugovora, sadrzaj } = req.body;
  try {
    const result = await executeQuery(
      `UPDATE ugovori u ${linked}
       JOIN firme target ON target.id = ? AND target.user_id = f.user_id
       JOIN radnici worker ON worker.id = ? AND worker.firma_id = target.id
       SET u.firma_id = target.id, u.radnik_id = worker.id, u.datum = ?, u.tip_ugovora = ?, u.sadrzaj = ?
       WHERE u.id = ? AND f.user_id = ?`,
      [firma_id, radnik_id, datum, tip_ugovora, sadrzaj, id, req.user.id]
    );
    if (!result.affectedRows) return missing(res);
    res.json({ success: true, message: "Ugovor je uspešno ažuriran" });
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};

// Obriši ugovor
exports.deleteContract = async (req, res) => {
  const { id } = req.params;
  try {
    const result = await executeQuery(
      `DELETE u FROM ugovori u ${linked} WHERE u.id = ? AND f.user_id = ?`, [id, req.user.id]
    );
    if (!result.affectedRows) return missing(res);
    res.json({ success: true, message: "Ugovor je uspešno obrisan" });
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};

// Pretraži ugovore
exports.searchUgovori = async (req, res) => {
  try {
    const query = req.query.q;

    if (typeof query !== "string" || query.trim().length < 2) {
      return res.json([]);
    }

    const searchTerm = `%${query.trim()}%`;
    const ugovori = await executeQuery(
      `SELECT u.id, u.firma_id, u.radnik_id, u.tip_ugovora as tip,
              f.naziv as firma_naziv,
              CONCAT(r.ime, ' ', r.prezime) as radnik,
              DATE_FORMAT(u.datum, '%d.%m.%Y') as datum
       FROM ugovori u ${linked}
       WHERE f.user_id = ? AND (u.tip_ugovora LIKE ? OR
             f.naziv LIKE ? OR CONCAT(r.ime, ' ', r.prezime) LIKE ?)
       ORDER BY u.datum DESC
       LIMIT 10`,
      [req.user.id, searchTerm, searchTerm, searchTerm]
    );
    res.json(ugovori);
  } catch (error) {
    res.status(500).json({ message: "Greška na serveru" });
  }
};
