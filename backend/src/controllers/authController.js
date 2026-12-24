const diagnostics = require('../utils/diagnostics')(__filename);
const bcrypt = require('bcrypt');
const { permitted, startSession } = require('../middleware/accountSecurity');
const { requestPasswordReset, resetPassword } = require('../services/passwordReset');
const { executeQuery } = require('../config/database');
const emailService = require('../services/emailService');
const { checkSubscriptionStatus } = require('../middleware/subscription');

// Funkcija za kopiranje template pozicija novom korisniku
async function copyTemplatesToUser(userId) {
  try {
    // Uzmi sve template pozicije sa opis_poslova
    const templatesQuery =
      'SELECT naziv, opis_poslova FROM pozicije_templates ORDER BY id';
    const templates = await executeQuery(templatesQuery);

    if (templates.length === 0) {
      // No template pozicije to copy
      return false;
    }

    // Kopiraj svaku template poziciju sa opis_poslova
    const insertQuery =
      'INSERT INTO pozicije (naziv, opis_poslova, user_id) VALUES (?, ?, ?)';

    for (const template of templates) {
      const opisPoslova =
        template.opis_poslova || 'Opis poslova će biti definisan naknadno.';
      await executeQuery(insertQuery, [template.naziv, opisPoslova, userId]);
    }

    // Template pozicije kopirane uspešno
    return true;
  } catch (error) {
    diagnostics.error('❌ Greška pri kopiranju template pozicija:', error);
    return false;
  }
}

// Funkcija za dobijanje korisnika po username-u
async function getUserByUsername(username) {
  const query =
    'SELECT id, username, password, email, phone, ime, prezime, jmbg, role, created_at, subscription_status, trial_end_date, subscription_end_date, created_by_admin FROM users WHERE username = ?';
  const users = await executeQuery(query, [username]);
  return users.length > 0 ? users[0] : null;
}

// Funkcija za kreiranje novog korisnika
async function createUser(userData) {
  try {
    const hashedPassword = await bcrypt.hash(userData.password, 12);

    const query = `
      INSERT INTO users (username, password, email, phone, ime, prezime, jmbg, role)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `;

    const result = await executeQuery(query, [
      userData.username,
      hashedPassword,
      userData.email,
      userData.phone,
      userData.ime,
      userData.prezime,
      userData.jmbg,
      userData.role === 'agencija' ? 'agencija' : 'firma',
    ]);

    return result.insertId;
  } catch (error) {
    throw error;
  }
}

const authController = {
  // Login
  login: async (req, res) => {
    // Login request received

    try {
      const { username, password } = req.body;
      let user;
      try {
        user = await getUserByUsername(username);
      } catch {
        return res.status(503).json({ message: 'Prijava trenutno nije dostupna. Pokušajte ponovo.' });
      }

      if (!user) {
        // User not found
        return res
          .status(401)
          .json({ message: 'Pogrešno korisničko ime ili lozinka' });
      }

      const passwordValid = permitted(user) && typeof password === 'string' &&
        /^\$2[ab]\$/.test(user.password) && await bcrypt.compare(password, user.password);

      if (passwordValid) {
        // Proveri da li korisnik pokušava da se loguje na odgovarajući domen
        // Koristi req.domainType postavljen u middleware-u
        const domainType = req.domainType || 'summasummarum'; // default

        // Login validation passed        // Blokiraj login ako je korisnik na pogrešnom domenu (osim admin-a)
        if (user.role !== 'admin') {
          if (user.role === 'agencija' && domainType === 'mojradnik') {
            // Agencija blocked from mojradnik domain
            return res.status(403).json({
              message:
                'Korisnici tipa "agencija" se mogu logovati samo na summasummarum.me',
              action: 'wrong_domain',
            });
          }

          if (user.role === 'firma' && domainType === 'summasummarum') {
            // Firma blocked from summasummarum domain
            return res.status(403).json({
              message:
                'Korisnici tipa "firma" se mogu logovati samo na mojradnik.me',
              action: 'wrong_domain',
            });
          }
        }

        // Proveri subscription status pre uspešnog logina
        const subscriptionStatus = await checkSubscriptionStatus(user);

        // Blokiraj login za expired i suspended korisnike (osim admin-a)
        if (
          user.role !== 'admin' &&
          (subscriptionStatus === 'expired' ||
            subscriptionStatus === 'subscription_expired' ||
            subscriptionStatus === 'trial_expired' ||
            subscriptionStatus === 'suspended')
        ) {
          let message;
          let redirect = '/account-suspended';

          if (
            subscriptionStatus === 'expired' ||
            subscriptionStatus === 'subscription_expired' ||
            subscriptionStatus === 'trial_expired'
          ) {
            message =
              'Vaša pretplata je istekla. Molimo obnovite pretplatu da biste nastavili korišćenje.';
            redirect = `/account-suspended?reason=${
              subscriptionStatus === 'trial_expired'
                ? 'trial_expired'
                : 'subscription_expired'
            }`;
          } else if (subscriptionStatus === 'suspended') {
            message =
              'Vaš račun je suspendovan. Kontaktirajte podršku za više informacija.';
            redirect = '/account-suspended?reason=suspended';
          }

          return res.status(403).json({
            message: message,
            action: 'subscription_expired',
            redirect: redirect,
          });
        }

        const userForSession = await startSession(req, user);
        if (user.role === 'admin') req.securityEvent?.('login', 'ok', { actor: user.id });
        res.json({ success: true, user: userForSession });
      } else {
        if (String(user.id) === '1' && user.role === 'admin') {
          req.securityEvent?.('login', 'denied', { actor: null, target: 1 });
        }
        res
          .status(401)
          .json({ message: 'Pogrešno korisničko ime ili lozinka' });
      }
    } catch (error) {
      res.status(500).json({ message: 'Greška servera' });
    }
  },

  // Provera autentifikacije
  checkAuth: (req, res) => {
    if (req.session && req.session.user) {
      res.json({ authenticated: true, user: req.session.user });
    } else {
      res.json({ authenticated: false });
    }
  },

  // Logout
  logout: async (req, res) => {
    await require('../services/adminSessions').forRequest(req).remove(req.session.ownerHandle);
    req.session.destroy(() => {
      res.json({ success: true });
    });
  },

  // Registracija
  register: async (req, res) => {
    try {
      const {
        username,
        email,
        password,
        phone,
        address,
        ime,
        prezime,
        jmbg,
        userType,
      } = req.body;

      // Validacija obaveznih polja
      if (!username || !email || !password || !ime || !prezime || !jmbg) {
        return res.status(400).json({
          message:
            'Korisničko ime, email, lozinka, ime, prezime i JMBG su obavezni',
        });
      }

      // UserType validacija
      if (userType && !['firma', 'agencija'].includes(userType)) {
        return res.status(400).json({
          message: 'Neispravna vrijednost za tip korisnika',
        });
      }

      // Username validacija
      const usernameRegex = /^[a-zA-Z0-9_]{3,20}$/;
      if (!usernameRegex.test(username)) {
        return res.status(400).json({
          message:
            'Korisničko ime može sadržavati samo slova, brojeve i _ (3-20 karaktera)',
        });
      }

      // Password validacija
      if (password.length < 12) {
        return res.status(400).json({
          message: 'Lozinka mora imati najmanje 12 karaktera',
        });
      }

      // Email validacija
      const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
      if (!emailRegex.test(email)) {
        return res.status(400).json({
          message: 'Neispravna email adresa',
        });
      }

      // JMBG validacija
      if (!/^[0-9]{13}$/.test(jmbg)) {
        return res.status(400).json({
          message: 'JMBG mora imati tačno 13 cifara',
        });
      }

      // Ime/prezime validacija
      if (ime.trim().length < 2 || ime.trim().length > 50) {
        return res.status(400).json({
          message: 'Ime mora imati između 2 i 50 karaktera',
        });
      }

      if (prezime.trim().length < 2 || prezime.trim().length > 50) {
        return res.status(400).json({
          message: 'Prezime mora imati između 2 i 50 karaktera',
        });
      }

      // Proveri da li korisnik već postoji (optimizovano u jednom upitu)
      const existingUserQuery = await executeQuery(
        'SELECT username, email, jmbg FROM users WHERE username = ? OR email = ? OR jmbg = ?',
        [username, email, jmbg]
      );

      if (existingUserQuery.length > 0) {
        const existing = existingUserQuery[0];
        if (existing.username === username) {
          return res.status(400).json({
            message: 'Korisnik sa ovim korisničkim imenom već postoji',
          });
        }
        if (existing.email === email) {
          return res.status(400).json({
            message: 'Korisnik sa ovim email-om već postoji',
          });
        }
        if (existing.jmbg === jmbg) {
          return res.status(400).json({
            message: 'Korisnik sa ovim JMBG-om već postoji',
          });
        }
      }

      // Kreiraj novog korisnika
      const userId = await createUser({
        username,
        email,
        password,
        phone: phone || '',
        ime: ime.trim(),
        prezime: prezime.trim(),
        jmbg,
        role: userType || 'firma', // default role je 'firma'
      });

      // Template pozicije se NE kopiraju - korisnici koriste zajedničke template + mogu dodati custom

      // Pošalji welcome email (ne čekamo rezultat da ne sporimo registraciju)
      const userName = `${ime.trim()} ${prezime.trim()}`;
      emailService
        .sendWelcomeEmail(email, userName, userType || 'firma')
        .then(result => {
          if (result.success) {
            // Welcome email sent
          } else {
            diagnostics.error(
              `❌ Neuspešno slanje welcome email-a za: ${username}`,
              result.error
            );
          }
        })
        .catch(error => {
          diagnostics.error(
            `❌ Greška pri slanju welcome email-a za: ${username}`,
            error
          );
        });

      res.json({
        success: true,
        message: 'Registracija je uspešna! Možete se ulogovati.',
      });
    } catch (error) {
      // Specifične MySQL greške
      if (error.code === 'ER_DUP_ENTRY') {
        return res.status(400).json({
          message: 'Korisnik sa ovim podacima već postoji',
        });
      }

      res.status(500).json({
        message: 'Greška servera pri registraciji',
      });
    }
  },

  requestPasswordReset,
  resetPassword,

  // Registracija agencije
  registerAgencija: async (req, res) => {
    try {
      const { ime, prezime, email, telefon, jmbg, password, termsAccepted } =
        req.body;

      // Validation
      if (!ime || !prezime || !email || !password || !termsAccepted) {
        return res.status(400).json({
          message: 'Sva obavezna polja moraju biti popunjena',
        });
      }

      // Check if email already exists
      const existingUser = await executeQuery(
        'SELECT id FROM users WHERE email = ?',
        [email]
      );

      if (existingUser.length > 0) {
        return res.status(409).json({
          message: 'Korisnik sa ovom email adresom već postoji',
        });
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(password, 12);

      // Create user with agencija role
      const userResult = await executeQuery(
        `INSERT INTO users (
          username, password, email, phone, ime, prezime, jmbg, role
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          email, // username = email
          hashedPassword,
          email,
          telefon,
          ime,
          prezime,
          jmbg,
          'agencija',
        ]
      );

      const userId = userResult.insertId;

      // Template pozicije se NE kopiraju - korisnici koriste zajedničke template + mogu dodati custom

      // Agencija registered successfully

      res.status(201).json({
        success: true,
        message: 'Agencija je uspješno registrirana!',
        userId: userId,
      });
    } catch (error) {
      diagnostics.error('❌ Greška pri registraciji agencije:', error);
      res.status(500).json({
        message: 'Greška servera pri registraciji',
      });
    }
  },

  // Registracija kompanije
  registerKompanija: async (req, res) => {
    try {
      const { ime, prezime, email, telefon, password, termsAccepted } =
        req.body;

      // Validation
      if (!ime || !prezime || !email || !password || !termsAccepted) {
        return res.status(400).json({
          message: 'Sva obavezna polja moraju biti popunjena',
        });
      }

      // Check if email already exists
      const existingUser = await executeQuery(
        'SELECT id FROM users WHERE email = ?',
        [email]
      );

      if (existingUser.length > 0) {
        return res.status(409).json({
          message: 'Korisnik sa ovom email adresom već postoji',
        });
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(password, 12);

      // Create user with firma role (kompanija će biti firma u ovom sistemu)
      const userResult = await executeQuery(
        `INSERT INTO users (
          username, password, email, phone, ime, prezime, role
        ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [
          email, // username = email
          hashedPassword,
          email,
          telefon,
          ime,
          prezime,
          'firma',
        ]
      );

      const userId = userResult.insertId;

      // Template pozicije se NE kopiraju - korisnici koriste zajedničke template + mogu dodati custom

      // Kompanija registered successfully

      res.status(201).json({
        success: true,
        message: 'Kompanija je uspješno registrirana!',
        userId: userId,
      });
    } catch (error) {
      diagnostics.error('❌ Greška pri registraciji kompanije:', error);
      res.status(500).json({
        message: 'Greška servera pri registraciji',
      });
    }
  },
};

module.exports = authController;
