const express = require('express');
const router = express.Router();
const mysql = require('mysql2/promise');
const fs = require('fs').promises;
const path = require('path');
const mysqldump = require('mysqldump');
const { adminOnly, confirmAdmin, canPromote, disabled, validId } =
  require('../middleware/accountSecurity');
const { pool, executeQuery } = require('../config/database');
const {
  runContractExpiryReminderJob,
} = require('../services/contractReminderService');

const { authorizeMail, audit } = require('../middleware/mailGuard');
const { exportConfirmation } = require('../middleware/rateLimiting');
const { constants } = require('node:fs');
const { pipeline } = require('node:stream/promises');
const backupDir = path.join(__dirname, '../../backups');
const backupPattern = /^database_backup_\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}(?:-\d{3})?\.sql$/;

async function backupFiles() {
  return (await fs.readdir(backupDir, { withFileTypes: true }))
    .filter(file => file.isFile() && backupPattern.test(file.name))
    .map(file => file.name);
}

router.use(adminOnly);
router.use('/database/backup/:id', (req, res, next) => {
  if (!backupPattern.test(req.params.id + '.sql')) {
    return res.status(404).json({ error: 'Kopija nije pronađena.' });
  }
  next();
});

function checkTarget(req, res, next, id) {
  if (!validId(id)) return res.status(400).json({ error: 'Neispravan ID.' });
  if (!['GET', 'HEAD'].includes(req.method) &&
      (Number(id) === Number(req.user.id) || disabled(id))) {
    return res.status(403).json({ error: 'Izmjena ovog naloga nije dozvoljena.' });
  }
  next();
}
router.param('userId', checkTarget);
router.use('/users/:id', (req, res, next) => checkTarget(req, res, next, req.params.id));

// GET /api/admin/database/stats - Statistike baze podataka
router.get('/database/stats', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    // Prebroj zapise u svim tabelama
    const [radniciResult] = await connection.execute(
      'SELECT COUNT(*) as count FROM radnici'
    );
    const [firmeResult] = await connection.execute(
      'SELECT COUNT(*) as count FROM firme'
    );
    const [pozicijeResult] = await connection.execute(
      'SELECT COUNT(*) as count FROM pozicije'
    );
    const [otkaziResult] = await connection.execute(
      'SELECT COUNT(*) as count FROM otkazi'
    );

    // Dobij veličinu baze podataka
    const [sizeResult] = await connection.execute(`
      SELECT 
        ROUND(SUM(data_length + index_length) / 1024 / 1024, 2) AS 'size_mb'
      FROM information_schema.tables 
      WHERE table_schema = DATABASE()
    `);

    // Proveri kada je napravljen poslednji backup
    let lastBackup = 'Nikad';

    try {
      const sqlFiles = await backupFiles();
      if (sqlFiles.length > 0) {
        const sortedFiles = sqlFiles.sort().reverse();
        const lastFile = sortedFiles[0];
        const stats = await fs.stat(path.join(backupDir, lastFile));
        lastBackup = stats.mtime.toLocaleDateString('sr-RS');
      }
    } catch (error) {
      // backups folder ne postoji ili nema fajlova
    }

    connection.release();

    res.json({
      radnici: radniciResult[0].count,
      firme: firmeResult[0].count,
      pozicije: pozicijeResult[0].count,
      otkazi: otkaziResult[0].count,
      size: `${sizeResult[0].size_mb} MB`,
      lastBackup: lastBackup,
    });
  } catch (error) {
    console.error('Greška pri dobijanju statistika baze:', error);
    res
      .status(500)
      .json({ error: 'Greška pri dobijanju statistika baze podataka' });
  }
});

// GET /api/admin/database/backups - Lista backup fajlova
router.get('/database/backups', async (req, res) => {
  try {

    // Kreiraj backups folder ako ne postoji
    try {
      await fs.access(backupDir);
    } catch {
      await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    }

    const sqlFiles = await backupFiles();

    const backups = await Promise.all(
      sqlFiles.map(async file => {
        const filePath = path.join(backupDir, file);
        const stats = await fs.stat(filePath);

        return {
          id: file.replace('.sql', ''),
          name: file,
          date: stats.mtime.toLocaleDateString('sr-RS', {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
          }),
          size: `${(stats.size / 1024 / 1024).toFixed(2)} MB`,
        };
      })
    );

    // Sortiraj po datumu (najnoviji prvi)
    backups.sort((a, b) => new Date(b.date) - new Date(a.date));

    res.json(backups);
  } catch (error) {
    console.error('Greška pri dobijanju backup liste:', error);
    res.status(500).json({ error: 'Greška pri dobijanju backup liste' });
  }
});

// POST /api/admin/database/backup - Kreiraj novi backup
router.post('/database/backup', exportConfirmation, confirmAdmin, async (req, res) => {
  let temp;
  try {
    await fs.mkdir(backupDir, { recursive: true, mode: 0o700 });
    temp = await fs.mkdtemp(path.join(backupDir, '.private-'));
    const tempFile = path.join(temp, 'export.sql');
    const timestamp = new Date()
      .toISOString()
      .replace(/[:.]/g, '-')
      .slice(0, -5);
    const filename = `database_backup_${timestamp}.sql`;
    const filePath = path.join(backupDir, filename);

    // Kreiraj backup koristeći mysqldump
    await mysqldump({
      connection: {
        host: process.env.DB_HOST || 'localhost',
        user: process.env.DB_USER || 'root',
        password: process.env.DB_PASSWORD || '',
        database: process.env.DB_NAME || 'summasummarum_db',
      },
      dumpToFile: tempFile,
    });
    await fs.chmod(tempFile, 0o600);
    // Publish only a finished dump, without overwriting an existing copy.
    await fs.link(tempFile, filePath);

    res.json({
      success: true,
      message: 'Backup je uspešno kreiran',
      filename: filename,
    });
  } catch (error) {
    console.error('Greška pri kreiranju backup-a:', error.code);
    res.status(500).json({ error: 'Greška pri kreiranju backup-a' });
  } finally {
    if (temp) {
      await fs.unlink(path.join(temp, 'export.sql')).catch(() => {});
      await fs.rmdir(temp).catch(() => {});
    }
  }
});

// POST /api/admin/database/optimize - Optimizuj bazu podataka
router.post('/database/optimize', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    // Dobij sve tabele u bazi
    const [tables] = await connection.execute(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = DATABASE()
    `);

    // Optimizuj svaku tabelu
    for (const table of tables) {
      await connection.execute(`OPTIMIZE TABLE ${table.table_name}`);
    }

    connection.release();

    res.json({
      success: true,
      message: `Optimizovano je ${tables.length} tabela`,
    });
  } catch (error) {
    console.error('Greška pri optimizaciji baze:', error);
    res.status(500).json({ error: 'Greška pri optimizaciji baze podataka' });
  }
});

// POST /api/admin/database/analyze - Analiziraj bazu podataka
router.post('/database/analyze', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    // Dobij sve tabele u bazi
    const [tables] = await connection.execute(`
      SELECT table_name 
      FROM information_schema.tables 
      WHERE table_schema = DATABASE()
    `);

    // Analiziraj svaku tabelu
    for (const table of tables) {
      await connection.execute(`ANALYZE TABLE ${table.table_name}`);
    }

    connection.release();

    res.json({
      success: true,
      message: `Analizirano je ${tables.length} tabela`,
    });
  } catch (error) {
    console.error('Greška pri analizi baze:', error);
    res.status(500).json({ error: 'Greška pri analizi baze podataka' });
  }
});

// Use a POST body for password confirmation. No password or token in URLs.
router.post('/database/backup/:id/download', exportConfirmation, confirmAdmin, async (req, res) => {
  const filename = req.params.id + '.sql';
  let file;
  try {
    file = await fs.open(path.join(backupDir, filename), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await file.stat();
    if (!stat.isFile()) return res.sendStatus(404);
    res.attachment(filename);
    res.set('Cache-Control', 'private, no-store');
    res.set('Content-Length', String(stat.size));
    await pipeline(file.createReadStream(), res);
  } catch {
    if (!res.headersSent && !res.destroyed) res.status(404).json({ error: 'Kopija nije dostupna.' });
  } finally {
    if (file) await file.close();
  }
});

// DELETE /api/admin/database/backup/:id - Obriši backup fajl
router.delete('/database/backup/:id', exportConfirmation, confirmAdmin, async (req, res) => {
  try {
    const backupId = req.params.id;
    const filePath = path.join(backupDir, `${backupId}.sql`);

    // Obriši fajl
    await fs.unlink(filePath);

    res.json({
      success: true,
      message: 'Backup je uspešno obrisan',
    });
  } catch (error) {
    console.error('Greška pri brisanju backup-a:', error);
    res.status(500).json({ error: 'Greška pri brisanju backup-a' });
  }
});

// GET /api/admin/system/info - Sistemske informacije
router.get('/system/info', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    // MySQL verzija
    const [versionResult] = await connection.execute(
      'SELECT VERSION() as version'
    );

    // Broj konekcija
    const [connectionsResult] = await connection.execute(
      'SHOW STATUS LIKE "Threads_connected"'
    );

    connection.release();

    const uptime = process.uptime();
    const uptimeHours = Math.floor(uptime / 3600);
    const uptimeMinutes = Math.floor((uptime % 3600) / 60);

    const memoryUsage = process.memoryUsage();
    const memoryMB = (memoryUsage.heapUsed / 1024 / 1024).toFixed(2);

    res.json({
      nodeVersion: process.version,
      uptime: `${uptimeHours}h ${uptimeMinutes}m`,
      memory: `${memoryMB} MB`,
      mysqlVersion: versionResult[0].version,
      connections: connectionsResult[0].Value,
      dbVersion: '1.0.0', // Možete dodati verziju vašeg database schema-a
    });
  } catch (error) {
    console.error('Greška pri dobijanju sistemskih informacija:', error);
    res
      .status(500)
      .json({ error: 'Greška pri dobijanju sistemskih informacija' });
  }
});

// ===== USER MANAGEMENT ROUTES =====

function accountView(user) {
  return {
    ...user,
    protectedAccount: user.role === 'admin' || disabled(user.id),
    canPromote: canPromote(user.id),
  };
}

// GET /api/admin/users - Lista svih korisnika
router.get('/users', async (req, res) => {
  try {
    const connection = await pool.getConnection();

    const [users] = await connection.execute(`
      SELECT 
        u.id, u.username, u.email, u.phone, u.ime, u.prezime, u.jmbg, u.role, u.created_at,
        COUNT(DISTINCT f.id) as broj_firmi,
        COUNT(DISTINCT r.id) as broj_radnika
      FROM users u
      LEFT JOIN firme f ON u.id = f.user_id
      LEFT JOIN radnici r ON f.id = r.firma_id
      GROUP BY u.id, u.username, u.email, u.phone, u.ime, u.prezime, u.jmbg, u.role, u.created_at
      ORDER BY u.created_at DESC
    `);

    connection.release();
    res.json(users.map(accountView));
  } catch (error) {
    console.error('Greška pri dobijanju korisnika:', error);
    res.status(500).json({ error: 'Greška pri dobijanju korisnika' });
  }
});

// PUT /api/admin/users/:id/role - Promena role korisnika
router.put('/users/:id/role', confirmAdmin, async (req, res) => {
  const { id } = req.params;
  const { role } = req.body;
  if (!['firma', 'agencija', 'admin'].includes(role)) {
    return res.status(400).json({ error: 'Neispravna uloga.' });
  }
  if (role === 'admin' && !canPromote(id)) {
    return res.status(403).json({ error: 'Nalog nije na spisku odobrenih administratora.' });
  }
  const result = await executeQuery(
    `UPDATE users SET role = ?, reset_token = NULL, reset_token_expires = NULL
     WHERE id = ? AND role <> 'admin'
       AND (subscription_status <> 'suspended' OR ? <> 'admin')`,
    [role, id, role]
  );
  if (!result.affectedRows) {
    return res.status(403).json({ error: 'Promjena uloge nije dozvoljena.' });
  }
  res.json({ success: true, message: 'Uloga je promijenjena.' });
});

// DELETE /api/admin/users/:id - Brisanje korisnika sa svim povezanim podacima
router.delete('/users/:id', confirmAdmin, async (req, res) => {
  const connection = await pool.getConnection();

  try {
    const { id } = req.params;

    await connection.beginTransaction();
    const [adminCheck] = await connection.execute(
      'SELECT role, username FROM users WHERE id = ? FOR UPDATE',
      [id]
    );

    if (adminCheck.length === 0) {
      await connection.rollback();
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    if (adminCheck[0].role === 'admin') {
      await connection.rollback();
      return res.status(403).json({
        error: 'Ne možete obrisati admin korisnika',
      });
    }


    console.log(
      `🗑️ Počinje brisanje korisnika ID: ${id} (${adminCheck[0].username})`
    );

    // 1. Dobij sve firme koje pripadaju ovom korisniku
    const [firme] = await connection.execute(
      'SELECT id, naziv FROM firme WHERE user_id = ?',
      [id]
    );

    console.log(`📊 Pronađeno ${firme.length} firmi za brisanje`);

    // 2. Za svaku firmu, obriši sve povezane podatke
    for (const firma of firme) {
      console.log(
        `🏢 Brišem podatke za firmu: ${firma.naziv} (ID: ${firma.id})`
      );

      // Obriši zadatke firme
      const [zadaciResult] = await connection.execute(
        'DELETE FROM firma_zadaci WHERE firma_id = ?',
        [firma.id]
      );
      console.log(`📝 Obrisano ${zadaciResult.affectedRows} zadataka`);

      // Obriši godišnje odmor vezane za radnike ove firme
      const [odmoriResult] = await connection.execute(
        'DELETE FROM godisnji_odmori WHERE radnik_id IN (SELECT id FROM radnici WHERE firma_id = ?)',
        [firma.id]
      );
      console.log(`🏖️ Obrisano ${odmoriResult.affectedRows} godišnjih odmora`);

      // Obriši otkaze vezane za radnike ove firme
      const [otkaziRadniciResult] = await connection.execute(
        'DELETE FROM otkazi WHERE radnik_id IN (SELECT id FROM radnici WHERE firma_id = ?)',
        [firma.id]
      );
      console.log(`📄 Obrisano ${otkaziRadniciResult.affectedRows} otkaza radnika`);

      // Obriši pozajmnice koje su vezane za radnike ove firme
      const [pozajmniceResult] = await connection.execute(
        'DELETE FROM pozajmnice WHERE radnik_id IN (SELECT id FROM radnici WHERE firma_id = ?)',
        [firma.id]
      );
      console.log(`💰 Obrisano ${pozajmniceResult.affectedRows} pozajmnica`);

      // Obriši zavrsne racune vezane za radnike ove firme (ako tabela postoji)
      try {
        const [zavrsniRacuniResult] = await connection.execute(
          'DELETE FROM zavrsni_racuni WHERE radnik_id IN (SELECT id FROM radnici WHERE firma_id = ?)',
          [firma.id]
        );
        console.log(`🧾 Obrisano ${zavrsniRacuniResult.affectedRows} završnih računa`);
      } catch (err) {
        if (err.code === 'ER_NO_SUCH_TABLE') {
          console.log(`🧾 Tabela zavrsni_racuni ne postoji - preskačem`);
        } else {
          throw err;
        }
      }

      // Obriši radnike
      const [radniciResult] = await connection.execute(
        'DELETE FROM radnici WHERE firma_id = ?',
        [firma.id]
      );
      console.log(`👥 Obrisano ${radniciResult.affectedRows} radnika`);
    }

    // 3. Obriši sve firme
    const [firmeResult] = await connection.execute(
      'DELETE FROM firme WHERE user_id = ?',
      [id]
    );
    console.log(`🏢 Obrisano ${firmeResult.affectedRows} firmi`);

    // 4. Obriši password_reset_logs (ako postoji)
    try {
      const [passwordResetResult] = await connection.execute(
        'DELETE FROM password_reset_logs WHERE user_id = ?',
        [id]
      );
      console.log(`🔑 Obrisano ${passwordResetResult.affectedRows} password reset logova`);
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') {
        console.log(`🔑 Tabela password_reset_logs ne postoji - preskačem`);
      } else {
        throw err;
      }
    }

    // 5. Obriši pdv_prijave (ako postoji)
    try {
      const [pdvResult] = await connection.execute(
        'DELETE FROM pdv_prijave WHERE user_id = ?',
        [id]
      );
      console.log(`📊 Obrisano ${pdvResult.affectedRows} PDV prijava`);
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') {
        console.log(`📊 Tabela pdv_prijave ne postoji - preskačem`);
      } else {
        throw err;
      }
    }

    // 6. Obriši marketing_campaigns gde je ovaj korisnik kreirao kampanje (ako postoji)
    try {
      const [marketingResult] = await connection.execute(
        'DELETE FROM marketing_campaigns WHERE created_by = ?',
        [id]
      );
      console.log(`📧 Obrisano ${marketingResult.affectedRows} marketing kampanja`);
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE') {
        console.log(`📧 Tabela marketing_campaigns ne postoji - preskačem`);
      } else {
        throw err;
      }
    }

    // 7. Obriši godisnji_odmori gde je ovaj korisnik odobravao (odobrio_user_id)
    try {
      const [odmoriOdobrioResult] = await connection.execute(
        'UPDATE godisnji_odmori SET odobrio_user_id = NULL WHERE odobrio_user_id = ?',
        [id]
      );
      console.log(`🏖️ Uklonjeno ${odmoriOdobrioResult.affectedRows} odobrenja godišnjih odmora`);
    } catch (err) {
      if (err.code === 'ER_NO_SUCH_TABLE' || err.code === 'ER_BAD_FIELD_ERROR') {
        console.log(`🏖️ Tabela/kolona godisnji_odmori.odobrio_user_id ne postoji - preskačem`);
      } else {
        throw err;
      }
    }

    // 8. Obriši subscription_history WHERE user_id = ? OR created_by = ?
    const [subscriptionHistoryResult] = await connection.execute(
      'DELETE FROM subscription_history WHERE user_id = ? OR created_by = ?',
      [id, id]
    );
    console.log(`📜 Obrisano ${subscriptionHistoryResult.affectedRows} subscription history zapisa`);

    // 9. Obriši payments (uplate)
    const [paymentsResult] = await connection.execute(
      'DELETE FROM payments WHERE user_id = ?',
      [id]
    );
    console.log(`💳 Obrisano ${paymentsResult.affectedRows} uplata`);

    // 10. Obriši pozicije korisnika
    const [pozicijeResult] = await connection.execute(
      'DELETE FROM pozicije WHERE user_id = ?',
      [id]
    );
    console.log(`📋 Obrisano ${pozicijeResult.affectedRows} pozicija`);

    // 11. Obriši otkaze vezane za korisnika (ako postoje direktno vezani)
    const [otkaziResult] = await connection.execute(
      'DELETE FROM otkazi WHERE user_id = ?',
      [id]
    );
    console.log(`📄 Obrisano ${otkaziResult.affectedRows} otkaza korisnika`);

    // 12. Konačno obriši korisnika
    const [userResult] = await connection.execute(
      'DELETE FROM users WHERE id = ?',
      [id]
    );
    console.log(`👤 Obrisan korisnik (${userResult.affectedRows} red)`);

    // Potvrdi transakciju
    await connection.commit();

    console.log(
      `✅ Uspešno obrisan korisnik ${adminCheck[0].username} i svi povezani podaci`
    );

    res.json({
      success: true,
      message: `Korisnik ${adminCheck[0].username} je uspešno obrisan sa svim povezanim podacima`,
      deletedItems: {
        user: userResult.affectedRows,
        firme: firmeResult.affectedRows,
        radnici: firme.reduce((total, firma, index) => {
          // Ova vrednost će biti tačna samo ako pratimo rezultate, ali za sada ovo je aproksimacija
          return total + 1; // Placeholder
        }, 0),
        pozicije: pozicijeResult.affectedRows,
        otkazi: otkaziResult.affectedRows,
        pozajmnice: 0, // Placeholder
      },
    });
  } catch (error) {
    // Rollback transakciju u slučaju greške
    await connection.rollback();
    console.error('❌ Greška pri brisanju korisnika:', error);
    res.status(500).json({
      error: 'Greška pri brisanju korisnika',
      details: error.message,
    });
  } finally {
    connection.release();
  }
});

// GET /api/admin/users/:id - Dobij osnovne podatke o korisniku
router.get('/users/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await pool.getConnection();

    const [users] = await connection.execute(
      `
      SELECT 
        id, username, email, phone, ime, prezime, jmbg, role, created_at
      FROM users 
      WHERE id = ?
    `,
      [id]
    );

    connection.release();

    if (users.length === 0) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    res.json(accountView(users[0]));
  } catch (error) {
    console.error('Greška pri dobijanju korisnika:', error);
    res.status(500).json({ error: 'Greška pri dobijanju korisnika' });
  }
});

// GET /api/admin/users/:id/details - Detaljan prikaz korisnika sa firmama i radnicima
router.get('/users/:id/details', async (req, res) => {
  try {
    const { id } = req.params;
    const connection = await pool.getConnection();

    // Dobij firme korisnika
    const [firme] = await connection.execute(
      `
      SELECT id, naziv, pib, adresa, grad 
      FROM firme 
      WHERE user_id = ?
      ORDER BY naziv
    `,
      [id]
    );

    // Za svaku firmu dobij radnike
    const firmeWithRadnici = [];
    let totalRadnici = 0;
    let aktivniRadnici = 0;
    let ukupnaZarada = 0;

    for (let firma of firme) {
      const [radnici] = await connection.execute(
        `
        SELECT 
          r.id,
          r.ime,
          r.prezime,
          r.jmbg,
          r.datum_zaposlenja,
          r.tip_ugovora,
          r.visina_zarade,
          r.status,
          COALESCE(
              CASE 
                  WHEN r.pozicija_id LIKE 'template_%' 
                  THEN pt.naziv 
                  ELSE p.naziv 
              END,
              'Nespecifikovano'
          ) AS pozicija_naziv
        FROM radnici r
        LEFT JOIN pozicije_templates pt ON r.pozicija_id = CONCAT('template_', pt.id)
        LEFT JOIN pozicije p ON r.pozicija_id = CONCAT('custom_', p.id) AND p.user_id = ?
        WHERE r.firma_id = ?
        ORDER BY r.prezime, r.ime
      `,
        [id, firma.id]
      );

      // Izračunaj statistike
      totalRadnici += radnici.length;
      aktivniRadnici += radnici.filter(r => r.status === 'aktivan').length;
      ukupnaZarada += radnici.reduce(
        (sum, r) => sum + parseFloat(r.visina_zarade || 0),
        0
      );

      firmeWithRadnici.push({
        ...firma,
        radnici: radnici,
      });
    }

    const result = {
      firme: firmeWithRadnici,
      statistics: {
        totalFirme: firme.length,
        totalRadnici: totalRadnici,
        aktivniRadnici: aktivniRadnici,
        ukupnaZarada: ukupnaZarada,
      },
    };

    connection.release();
    res.json(result);
  } catch (error) {
    console.error('Greška pri dobijanju detalja korisnika:', error);
    res.status(500).json({ error: 'Greška pri dobijanju detalja korisnika' });
  }
});

// GET /api/admin/subscription/stats - Subscription statistics
router.get('/subscription/stats', async (req, res) => {
  try {
    const stats = await executeQuery(`
      SELECT 
        COUNT(*) as total_users,
        COUNT(CASE WHEN subscription_status = 'active' THEN 1 END) as active_subscriptions,
        COUNT(CASE WHEN subscription_status = 'trial' THEN 1 END) as trial_users,
        COUNT(CASE WHEN subscription_status = 'gratis' THEN 1 END) as gratis_users,
        COUNT(CASE WHEN subscription_status = 'suspended' THEN 1 END) as suspended_users,
        COUNT(CASE WHEN subscription_status = 'expired' THEN 1 END) as expired_users,
        COUNT(CASE WHEN trial_end_date BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL 7 DAY) THEN 1 END) as trials_expiring_soon
      FROM users 
      WHERE role != 'admin'
    `);

    const revenueStats = await executeQuery(`
      SELECT 
        COALESCE(SUM(CASE WHEN action LIKE '%payment%' AND created_at >= DATE_SUB(NOW(), INTERVAL 1 MONTH) THEN 1 END), 0) as monthly_payments,
        COALESCE(SUM(CASE WHEN action LIKE '%payment%' AND created_at >= DATE_SUB(NOW(), INTERVAL 1 YEAR) THEN 1 END), 0) as yearly_payments
      FROM subscription_history
    `);

    res.json({
      ...stats[0],
      ...revenueStats[0],
    });
  } catch (error) {
    console.error('Greška pri dobijanju subscription statistika:', error);
    res.status(500).json({ error: 'Greška pri dobijanju statistika' });
  }
});

// GET /api/admin/subscription/users - List users with subscription info
router.get('/subscription/users', async (req, res) => {
  try {
    const { status, search, expiring_days } = req.query;

    let whereConditions = ["role != 'admin'"];
    let queryParams = [];

    // Filter po statusu
    if (status && status !== 'all') {
      if (status === 'expiring_trial') {
        whereConditions.push(
          'trial_end_date BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL 7 DAY)'
        );
      } else {
        whereConditions.push('subscription_status = ?');
        queryParams.push(status);
      }
    }

    // Filter za uskoro ističuće pretplate
    if (expiring_days) {
      const days = parseInt(expiring_days);
      whereConditions.push(`(
        (u.trial_end_date IS NOT NULL AND u.trial_end_date BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL ? DAY)) OR
        (u.subscription_end_date IS NOT NULL AND u.subscription_end_date BETWEEN NOW() AND DATE_ADD(NOW(), INTERVAL ? DAY))
      )`);
      queryParams.push(days, days);
    }

    // Filter po pretrazi
    if (search) {
      whereConditions.push(
        '(u.ime LIKE ? OR u.prezime LIKE ? OR u.email LIKE ? OR u.username LIKE ?)'
      );
      const searchPattern = `%${search}%`;
      queryParams.push(
        searchPattern,
        searchPattern,
        searchPattern,
        searchPattern
      );
    }

    const query = `
      SELECT 
        u.id,
        u.username,
        u.email,
        u.ime,
        u.prezime,
        u.role,
        u.subscription_status,
        u.trial_start_date,
        u.trial_end_date,
        u.subscription_end_date,
        u.last_payment_date,
        u.created_by_admin,
        u.created_at
      FROM users u
      WHERE ${whereConditions.join(' AND ')}
      ORDER BY 
        CASE 
          WHEN u.subscription_status = 'gratis' THEN 1
          WHEN u.subscription_status = 'active' THEN 2
          WHEN u.subscription_status = 'trial' OR (u.subscription_status IS NULL AND u.trial_end_date > NOW()) THEN 3
          WHEN u.subscription_status = 'expired' THEN 4
          WHEN u.subscription_status = 'suspended' THEN 5
          ELSE 6
        END,
        u.created_at DESC
      LIMIT 1000`;

    const users = await executeQuery(query, queryParams);
    res.json(users);
  } catch (error) {
    console.error('Greška pri dobijanju korisnika:', error);
    res.status(500).json({ error: 'Greška pri dobijanju korisnika' });
  }
});

// PUT /api/admin/subscription/users/:userId - Update user subscription
router.put('/subscription/users/:userId', async (req, res) => {
  try {
    const { userId } = req.params;
    const {
      subscription_status,
      trial_end_date,
      subscription_end_date,
      notes,
    } = req.body;
    const adminUser = req.user;

    // Get current user data for history
    const currentUser = await executeQuery('SELECT * FROM users WHERE id = ?', [
      userId,
    ]);
    if (!currentUser.length) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    if (currentUser[0].role === 'admin') {
      return res.status(403).json({ error: 'Pretplata administratora je zaštićena.' });
    }

    // Prepare update query
    let updateFields = [];
    let updateParams = [];

    if (subscription_status !== undefined) {
      updateFields.push('subscription_status = ?');
      updateFields.push('reset_token = NULL', 'reset_token_expires = NULL');
      updateParams.push(subscription_status);
    }

    if (trial_end_date !== undefined) {
      updateFields.push('trial_end_date = ?');
      updateParams.push(trial_end_date || null);
    }

    if (subscription_end_date !== undefined) {
      updateFields.push('subscription_end_date = ?');
      updateParams.push(subscription_end_date || null);
    }

    if (updateFields.length === 0) {
      return res.status(400).json({ error: 'Nema podataka za ažuriranje' });
    }

    // Update user
    updateParams.push(userId);
    const updated = await executeQuery(
      `UPDATE users SET ${updateFields.join(', ')} WHERE id = ? AND role <> 'admin'`,
      updateParams
    );
    if (!updated.affectedRows) return res.status(409).json({ error: 'Nalog je izmijenjen.' });

    // Log to subscription history
    await executeQuery(
      `
      INSERT INTO subscription_history (
        user_id, admin_id, admin_username, action, details, created_at
      ) VALUES (?, ?, ?, ?, ?, NOW())
    `,
      [
        userId,
        adminUser.id,
        adminUser.username,
        'subscription_updated',
        JSON.stringify({
          old_status: currentUser[0].subscription_status,
          new_status: subscription_status,
          old_trial_end: currentUser[0].trial_end_date,
          new_trial_end: trial_end_date,
          old_subscription_end: currentUser[0].subscription_end_date,
          new_subscription_end: subscription_end_date,
          notes: notes,
        }),
      ]
    );

    res.json({ success: true, message: 'Pretplata je uspešno ažurirana' });
  } catch (error) {
    console.error('Greška pri ažuriranju pretplate:', error);
    res.status(500).json({ error: 'Greška pri ažuriranju pretplate' });
  }
});

// GET /api/admin/subscription/history/:userId - Get user subscription history
router.get('/subscription/history/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    const history = await executeQuery(
      `
      SELECT 
        sh.*,
        u.username as user_username,
        u.email as user_email
      FROM subscription_history sh
      LEFT JOIN users u ON sh.user_id = u.id
      WHERE sh.user_id = ?
      ORDER BY sh.created_at DESC
      LIMIT 100
    `,
      [userId]
    );

    res.json(history);
  } catch (error) {
    console.error('Greška pri dobijanju istorije pretplate:', error);
    res.status(500).json({ error: 'Greška pri dobijanju istorije' });
  }
});

// POST /api/admin/subscription/notify/:userId - Send notification to user
router.post('/subscription/notify/:userId', authorizeMail, async (req, res) => {
  try {
    const { userId } = req.params;
    const { type, message } = req.body;
    const adminUser = req.user;

    // Get user data
    const user = await executeQuery('SELECT * FROM users WHERE id = ?', [
      userId,
    ]);
    if (!user.length) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    const userData = user[0];
    const emailService = require('../services/emailService');

    let delivery;
    let emailSent = false;
    let emailError = null;

    try {
      switch (type) {
        case 'subscription_update':
          delivery = await emailService.sendSubscriptionUpdateNotification(
            userData.email,
            {
              name: `${userData.ime || ''} ${userData.prezime || ''}`.trim() || 'korisniče',
              newStatus: userData.subscription_status,
              reason: message || 'Ažuriranje pretplate',
            }
          );
          break;
        case 'subscription_reminder':
          // Map database fields to what emailService expects
          const reminderData = {
            name:
              `${userData.ime || ''} ${userData.prezime || ''}`.trim() ||
              'korisniče',
            status: userData.subscription_status,
            trialEndDate: userData.trial_end_date,
            subscriptionEndDate: userData.subscription_end_date,
          };
          delivery = await emailService.sendSubscriptionReminder(
            userData.email,
            reminderData
          );
          break;
        case 'subscription_expiry':
          // Map database fields to what emailService expects
          const expiryData = {
            name:
              `${userData.ime || ''} ${userData.prezime || ''}`.trim() ||
              'korisniče',
            status: userData.subscription_status,
            trialEndDate: userData.trial_end_date,
            subscriptionEndDate: userData.subscription_end_date,
          };
          delivery = await emailService.sendSubscriptionExpiryNotification(
            userData.email,
            expiryData
          );
          break;
        default:
          return res.status(400).json({ error: 'Nepoznat tip notifikacije' });
      }
      emailSent = !!delivery?.success;
      if (!emailSent) emailError = 'Slanje nije uspjelo';
    } catch {
      emailError = 'Slanje nije uspjelo';
    }

    audit(req, 'subscription-mail', { success: emailSent });
    // Log notification attempt
    await executeQuery(
      `
      INSERT INTO subscription_history (
        user_id, admin_id, admin_username, action, details, created_at
      ) VALUES (?, ?, ?, ?, ?, NOW())
    `,
      [
        userId,
        adminUser.id,
        adminUser.username,
        'notification_sent',
        JSON.stringify({
          type: type,
          message: message,
          email_sent: emailSent,
          email_error: emailError,
        }),
      ]
    );

    if (emailSent) {
      res.json({ success: true, message: 'Notifikacija je uspešno poslata' });
    } else {
      res.status(500).json({
        error: 'Greška pri slanju notifikacije',
        details: emailError,
      });
    }
  } catch (error) {
    console.error('Greška pri slanju notifikacije:', error);
    res.status(500).json({ error: 'Greška pri slanju notifikacije' });
  }
});

// POST /api/admin/subscription/cleanup - Update expired trial statuses
router.post('/subscription/cleanup', async (req, res) => {
  try {
    const adminUser = req.user;

    // Find expired trials
    const expiredTrials = await executeQuery(`
      SELECT id, username, email, trial_end_date 
      FROM users 
      WHERE subscription_status = 'trial' 
      AND trial_end_date < NOW()
      AND role != 'admin'
    `);

    let updatedCount = 0;

    // Update each expired trial to 'expired' status
    for (const user of expiredTrials) {
      await executeQuery(
        'UPDATE users SET subscription_status = ? WHERE id = ?',
        ['expired', user.id]
      );

      // Log the change
      await executeQuery(
        `
        INSERT INTO subscription_history (
          user_id, admin_id, admin_username, action, details, created_at
        ) VALUES (?, ?, ?, ?, ?, NOW())
      `,
        [
          user.id,
          adminUser.id,
          adminUser.username,
          'auto_expired',
          JSON.stringify({
            old_status: 'trial',
            new_status: 'expired',
            trial_end_date: user.trial_end_date,
            reason: 'automatic_cleanup',
          }),
        ]
      );

      updatedCount++;
    }

    // Also check for expired active subscriptions
    const expiredSubscriptions = await executeQuery(`
      SELECT id, username, email, subscription_end_date 
      FROM users 
      WHERE subscription_status = 'active' 
      AND subscription_end_date < NOW()
      AND role != 'admin'
    `);

    for (const user of expiredSubscriptions) {
      await executeQuery(
        'UPDATE users SET subscription_status = ? WHERE id = ?',
        ['expired', user.id]
      );

      // Log the change
      await executeQuery(
        `
        INSERT INTO subscription_history (
          user_id, admin_id, admin_username, action, details, created_at
        ) VALUES (?, ?, ?, ?, ?, NOW())
      `,
        [
          user.id,
          adminUser.id,
          adminUser.username,
          'auto_expired',
          JSON.stringify({
            old_status: 'active',
            new_status: 'expired',
            subscription_end_date: user.subscription_end_date,
            reason: 'automatic_cleanup',
          }),
        ]
      );

      updatedCount++;
    }

    res.json({
      success: true,
      message: `Ažurirano ${updatedCount} isteklih pretplata`,
      updated_count: updatedCount,
      expired_trials: expiredTrials.length,
      expired_subscriptions: expiredSubscriptions.length,
    });
  } catch (error) {
    console.error('Greška pri cleanup-u pretplata:', error);
    res.status(500).json({ error: 'Greška pri ažuriranju isteklih pretplata' });
  }
});

// POST /api/admin/contracts/reminders/run - Ručno pokretanje podsjetnika za isticanje ugovora
router.post('/contracts/reminders/run', authorizeMail, async (req, res) => {
  try {
    const daysBeforeRaw = Number(req.body?.daysBefore);
    const daysBefore = Number.isFinite(daysBeforeRaw) && daysBeforeRaw > 0
      ? daysBeforeRaw
      : 10;
    const dryRun = Boolean(req.body?.dryRun);

    audit(req, 'contract-reminders', { dryRun });
    const summary = await runContractExpiryReminderJob({
      daysBefore,
      dryRun,
      triggeredByAdminId: req.user?.id || null,
    });

    res.json({
      success: true,
      message: dryRun
        ? 'Dry-run završen za podsjetnike ugovora'
        : 'Podsjetnici za ugovore su obrađeni',
      summary,
    });
  } catch (error) {
    console.error('Greška pri pokretanju podsjetnika ugovora:', error);
    res.status(500).json({
      success: false,
      error: 'Greška pri pokretanju podsjetnika ugovora',
    });
  }
});

// POST /api/admin/subscription/payment - Record payment for user
router.post('/subscription/payment', async (req, res) => {
  try {
    const adminUser = req.user;
    const {
      user_id,
      amount,
      currency = 'RSD',
      payment_method,
      reference,
      payment_date,
      extend_subscription = true,
    } = req.body;

    // Validation
    if (!user_id || !amount || amount <= 0) {
      return res
        .status(400)
        .json({ error: 'User ID i ispravan iznos su obavezni' });
    }

    if (!payment_date) {
      return res.status(400).json({ error: 'Datum uplate je obavezan' });
    }

    // Get user data
    if (!validId(user_id) || disabled(user_id)) {
      return res.status(403).json({ error: 'Izmjena naloga nije dozvoljena.' });
    }
    const users = await executeQuery(
      'SELECT * FROM users WHERE id = ? AND role != ?',
      [user_id, 'admin']
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    const user = users[0];

    // Calculate period dates (1 month period)
    const periodStart = new Date(payment_date);
    const periodEnd = new Date(periodStart);
    periodEnd.setMonth(periodEnd.getMonth() + 1);

    // Insert payment record
    const paymentResult = await executeQuery(
      `
      INSERT INTO payments (
        user_id, amount, currency, payment_method, payment_reference, 
        payment_date, period_start_date, period_end_date, admin_id, admin_username, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
    `,
      [
        user_id,
        amount,
        currency,
        payment_method,
        reference,
        payment_date,
        periodStart.toISOString().split('T')[0],
        periodEnd.toISOString().split('T')[0],
        adminUser.id,
        adminUser.username,
      ]
    );

    const paymentId = paymentResult.insertId;

    // Log payment in subscription history
    await executeQuery(
      `
      INSERT INTO subscription_history (
        user_id, admin_id, admin_username, action, details, 
        payment_id, payment_amount, payment_reference, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
    `,
      [
        user_id,
        adminUser.id,
        adminUser.username,
        'payment_recorded',
        JSON.stringify({
          amount: amount,
          currency: currency,
          payment_method: payment_method,
          payment_date: payment_date,
          reference: reference,
          extend_subscription: extend_subscription,
        }),
        paymentId,
        amount,
        reference,
      ]
    );

    // Update subscription if requested
    if (extend_subscription) {
      let newEndDate;
      let newStatus = 'active';

      // Calculate new end date based on current status
      if (user.subscription_status === 'active' && user.subscription_end_date) {
        // Extend from current end date
        const currentEndDate = new Date(user.subscription_end_date);
        newEndDate = new Date(currentEndDate);
        newEndDate.setDate(currentEndDate.getDate() + 30);
      } else {
        // Start from today
        newEndDate = new Date();
        newEndDate.setDate(newEndDate.getDate() + 30);
      }

      // Update user subscription
      await executeQuery(
        `
        UPDATE users 
        SET subscription_status = ?, subscription_end_date = ?, last_payment_date = ?
        WHERE id = ? AND role <> 'admin'
      `,
        [
          newStatus,
          newEndDate.toISOString().split('T')[0],
          payment_date,
          user_id,
        ]
      );

      // Log subscription extension
      await executeQuery(
        `
        INSERT INTO subscription_history (
          user_id, admin_id, admin_username, action, details, 
          payment_id, payment_amount, payment_reference, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NOW())
      `,
        [
          user_id,
          adminUser.id,
          adminUser.username,
          'subscription_extended',
          JSON.stringify({
            old_status: user.subscription_status,
            new_status: newStatus,
            old_end_date: user.subscription_end_date,
            new_end_date: newEndDate.toISOString().split('T')[0],
            days_extended: 30,
            triggered_by_payment: paymentId,
          }),
          paymentId,
          amount,
          reference,
        ]
      );
    }

    res.json({
      success: true,
      message: 'Uplata je uspešno evidentirana',
      payment_id: paymentId,
      extended_subscription: extend_subscription,
    });
  } catch (error) {
    console.error('Greška pri evidentiranju uplate:', error);
    res.status(500).json({ error: 'Greška pri evidentiranju uplate' });
  }
});

// GET /api/admin/subscription/info/:userId - Get detailed subscription info
router.get('/subscription/info/:userId', async (req, res) => {
  try {
    const { userId } = req.params;

    const [users] = await executeQuery(
      `SELECT 
        u.id, u.username, u.email, u.ime, u.prezime,
        u.subscription_status, u.trial_end_date, u.subscription_end_date, u.last_payment,
        u.created_by_admin, u.created_at
      FROM users u
      WHERE u.id = ? AND u.role != 'admin'`,
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    const user = users[0];

    // Get payment history
    const payments = await executeQuery(
      `SELECT * FROM payments 
       WHERE user_id = ? 
       ORDER BY payment_date DESC, created_at DESC
       LIMIT 10`,
      [userId]
    );

    // Get recent subscription history
    const history = await executeQuery(
      `SELECT * FROM subscription_history 
       WHERE user_id = ? 
       ORDER BY created_at DESC
       LIMIT 5`,
      [userId]
    );

    // Calculate status info
    const now = new Date();
    let statusInfo = { days_remaining: null, expired: false };

    if (user.subscription_status === 'trial' && user.trial_end_date) {
      const trialEnd = new Date(user.trial_end_date);
      const daysRemaining = Math.ceil((trialEnd - now) / (1000 * 60 * 60 * 24));
      statusInfo = {
        days_remaining: Math.max(0, daysRemaining),
        expired: daysRemaining <= 0,
        end_date: user.trial_end_date,
      };
    } else if (
      user.subscription_status === 'active' &&
      user.subscription_end_date
    ) {
      const subscriptionEnd = new Date(user.subscription_end_date);
      const daysRemaining = Math.ceil(
        (subscriptionEnd - now) / (1000 * 60 * 60 * 24)
      );
      statusInfo = {
        days_remaining: Math.max(0, daysRemaining),
        expired: daysRemaining <= 0,
        end_date: user.subscription_end_date,
      };
    }

    res.json({
      user: {
        ...user,
        ...statusInfo,
      },
      payments: payments,
      recent_history: history,
    });
  } catch (error) {
    console.error('Greška pri dobijanju subscription info:', error);
    res
      .status(500)
      .json({ error: 'Greška pri dobijanju informacija o pretplati' });
  }
});

// =============================================================================
// ADMIN UPLATE RUTE
// =============================================================================

// GET /api/admin/payments/statistics - Statistike uplata
router.get('/payments/statistics', async (req, res) => {
  try {
    const { dateFrom, dateTo, status } = req.query;

    let whereConditions = [];
    let queryParams = [];

    if (dateFrom) {
      whereConditions.push('created_at >= ?');
      queryParams.push(dateFrom);
    }

    if (dateTo) {
      whereConditions.push('created_at <= ?');
      queryParams.push(dateTo + ' 23:59:59');
    }

    if (status) {
      whereConditions.push('status = ?');
      queryParams.push(status);
    }

    const whereClause =
      whereConditions.length > 0
        ? 'WHERE ' + whereConditions.join(' AND ')
        : '';

    // Ukupne statistike
    const totalStats = await executeQuery(
      `
      SELECT 
        COUNT(*) as totalCount,
        COALESCE(SUM(CASE WHEN status = 'confirmed' THEN amount ELSE 0 END), 0) as totalAmount,
        COUNT(CASE WHEN status = 'pending' THEN 1 END) as pendingCount
      FROM payments 
      ${whereClause}
    `,
      queryParams
    );

    // Mesečne statistike (trenutni mesec)
    const currentMonth = new Date().toISOString().slice(0, 7); // YYYY-MM format
    const monthlyStats = await executeQuery(
      `
      SELECT 
        COALESCE(SUM(CASE WHEN status = 'confirmed' THEN amount ELSE 0 END), 0) as monthlyAmount
      FROM payments 
      WHERE DATE_FORMAT(created_at, '%Y-%m') = ? AND status = 'confirmed'
    `,
      [currentMonth]
    );

    res.json({
      success: true,
      statistics: {
        totalCount: totalStats[0].totalCount,
        totalAmount: parseFloat(totalStats[0].totalAmount).toFixed(2),
        pendingCount: totalStats[0].pendingCount,
        monthlyAmount: parseFloat(monthlyStats[0].monthlyAmount).toFixed(2),
      },
    });
  } catch (error) {
    console.error('Greška pri dobijanju statistika uplata:', error);
    res
      .status(500)
      .json({ success: false, message: 'Greška pri dobijanju statistika' });
  }
});

// GET /api/admin/payments - Lista uplata sa paginacijom i filterima
router.get('/payments', async (req, res) => {
  try {
    const {
      page = 1,
      limit = 10,
      status,
      dateFrom,
      dateTo,
      userSearch,
    } = req.query;

    let whereConditions = [];
    let queryParams = [];

    if (status) {
      whereConditions.push('p.status = ?');
      queryParams.push(status);
    }

    if (dateFrom) {
      whereConditions.push('p.created_at >= ?');
      queryParams.push(dateFrom);
    }

    if (dateTo) {
      whereConditions.push('p.created_at <= ?');
      queryParams.push(dateTo + ' 23:59:59');
    }

    if (userSearch) {
      whereConditions.push(
        '(u.ime LIKE ? OR u.prezime LIKE ? OR u.email LIKE ?)'
      );
      const searchTerm = `%${userSearch}%`;
      queryParams.push(searchTerm, searchTerm, searchTerm);
    }

    const whereClause =
      whereConditions.length > 0
        ? 'WHERE ' + whereConditions.join(' AND ')
        : '';

    // Prebroj ukupne rezultate
    const countQuery = `
      SELECT COUNT(*) as total 
      FROM payments p 
      LEFT JOIN users u ON p.user_id = u.id 
      ${whereClause}
    `;
    const countResult = await executeQuery(countQuery, queryParams);
    const total = countResult[0].total;

    // Izračunaj paginaciju
    const offset = (page - 1) * limit;
    const totalPages = Math.ceil(total / limit);

    // Dobij uplate sa korisničkim podacima
    const paymentsQuery = `
      SELECT 
        p.*,
        u.ime as user_name,
        u.prezime as user_surname,
        u.email as user_email,
        CONCAT_WS(' ', u.ime, u.prezime) as user_full_name
      FROM payments p 
      LEFT JOIN users u ON p.user_id = u.id 
      ${whereClause}
      ORDER BY p.created_at DESC 
      LIMIT ? OFFSET ?
    `;

    const payments = await executeQuery(paymentsQuery, [
      ...queryParams,
      parseInt(limit),
      parseInt(offset),
    ]);

    // Formatuj rezultate
    const formattedPayments = payments.map(payment => ({
      ...payment,
      user_name: payment.user_full_name || 'Nepoznat korisnik',
    }));

    res.json({
      success: true,
      payments: formattedPayments,
      pagination: {
        page: parseInt(page),
        limit: parseInt(limit),
        total: total,
        pages: totalPages,
        hasNext: page < totalPages,
        hasPrev: page > 1,
      },
    });
  } catch (error) {
    console.error('Greška pri dobijanju uplata:', error);
    res
      .status(500)
      .json({ success: false, message: 'Greška pri dobijanju uplata' });
  }
});

// GET /api/admin/payments/:id - Detalji određene uplate
router.get('/payments/:id', async (req, res) => {
  try {
    const { id } = req.params;

    const paymentQuery = `
      SELECT 
        p.*,
        u.ime as user_name,
        u.prezime as user_surname,
        u.email as user_email,
        CONCAT_WS(' ', u.ime, u.prezime) as user_full_name
      FROM payments p 
      LEFT JOIN users u ON p.user_id = u.id 
      WHERE p.id = ?
    `;

    const payments = await executeQuery(paymentQuery, [id]);

    if (payments.length === 0) {
      return res
        .status(404)
        .json({ success: false, message: 'Uplata nije pronađena' });
    }

    const payment = payments[0];
    payment.user_name = payment.user_full_name || 'Nepoznat korisnik';

    res.json({
      success: true,
      payment: payment,
    });
  } catch (error) {
    console.error('Greška pri dobijanju detalja uplate:', error);
    res
      .status(500)
      .json({ success: false, message: 'Greška pri dobijanju detalja uplate' });
  }
});

// GET /api/admin/payments/export - Export uplata u CSV format
router.get('/payments/export', async (req, res) => {
  try {
    const { status, dateFrom, dateTo, userSearch } = req.query;

    let whereConditions = [];
    let queryParams = [];

    if (status) {
      whereConditions.push('p.status = ?');
      queryParams.push(status);
    }

    if (dateFrom) {
      whereConditions.push('p.created_at >= ?');
      queryParams.push(dateFrom);
    }

    if (dateTo) {
      whereConditions.push('p.created_at <= ?');
      queryParams.push(dateTo + ' 23:59:59');
    }

    if (userSearch) {
      whereConditions.push(
        '(u.ime LIKE ? OR u.prezime LIKE ? OR u.email LIKE ?)'
      );
      const searchTerm = `%${userSearch}%`;
      queryParams.push(searchTerm, searchTerm, searchTerm);
    }

    const whereClause =
      whereConditions.length > 0
        ? 'WHERE ' + whereConditions.join(' AND ')
        : '';

    const paymentsQuery = `
      SELECT 
        p.id,
        CONCAT_WS(' ', u.ime, u.prezime) as korisnik,
        u.email,
        p.amount as iznos,
        p.status,
        p.payment_method as nacin_placanja,
        p.paypal_payment_id,
        p.description as opis,
        DATE_FORMAT(p.created_at, '%Y-%m-%d %H:%i:%s') as datum_kreiranja,
        DATE_FORMAT(p.updated_at, '%Y-%m-%d %H:%i:%s') as datum_azuriranja
      FROM payments p 
      LEFT JOIN users u ON p.user_id = u.id 
      ${whereClause}
      ORDER BY p.created_at DESC
    `;

    const payments = await executeQuery(paymentsQuery, queryParams);

    // Kreiraj CSV sadržaj
    const csvHeader =
      'ID,Korisnik,Email,Iznos,Status,Način plaćanja,PayPal ID,Opis,Datum kreiranja,Datum ažuriranja\n';
    const csvRows = payments
      .map(payment => {
        return [
          payment.id,
          `"${payment.korisnik || ''}"`,
          `"${payment.email || ''}"`,
          payment.iznos,
          `"${payment.status || ''}"`,
          `"${payment.nacin_placanja || ''}"`,
          `"${payment.paypal_payment_id || ''}"`,
          `"${payment.opis || ''}"`,
          `"${payment.datum_kreiranja || ''}"`,
          `"${payment.datum_azuriranja || ''}"`,
        ].join(',');
      })
      .join('\n');

    const csvContent = csvHeader + csvRows;

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="uplate_${
        new Date().toISOString().split('T')[0]
      }.csv"`
    );
    res.send('\ufeff' + csvContent); // BOM za UTF-8
  } catch (error) {
    console.error('Greška pri exportu uplata:', error);
    res
      .status(500)
      .json({ success: false, message: 'Greška pri exportu uplata' });
  }
});

// =====================
// POSLOVNI IMENIK - Admin rute
// =====================
const poslovniImenikController = require('../controllers/poslovniImenikController');

// GET /api/admin/imenik?status=pending|approved|rejected|all
router.get('/imenik', poslovniImenikController.adminGetAll);

// PUT /api/admin/imenik/:id/approve
router.put('/imenik/:id/approve', poslovniImenikController.adminApprove);

// PUT /api/admin/imenik/:id/reject
router.put('/imenik/:id/reject', poslovniImenikController.adminReject);

// DELETE /api/admin/imenik/:id
router.delete('/imenik/:id', poslovniImenikController.adminDelete);

module.exports = router;
