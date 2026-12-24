const diagnostics = require('../utils/diagnostics')(__filename);
const { executeQuery } = require('../config/database');

// Middleware za provjeru pretplatnog statusa
const subscriptionMiddleware = async (req, res, next) => {
  try {
    // Provjeri da li je korisnik autentifikovan
    if (!req.session || !req.session.user) {
      return next(); // Prepušta auth middleware-u da se pozabavi ovim
    }

    const userId = req.session.user.id;

    // Dohvati status pretplate korisnika
    const userQuery = `
      SELECT
        subscription_status,
        trial_end_date,
        subscription_end_date,
        created_by_admin
      FROM users
      WHERE id = ?
    `;

    const users = await executeQuery(userQuery, [userId]);

    if (users.length === 0) {
      return res.status(404).json({ msg: 'Korisnik nije pronađen' });
    }

    const user = users[0];
    req.user = { ...req.session.user, ...user };

    // Provjeri status pretplate
    const subscriptionStatus = await checkSubscriptionStatus(user);

    diagnostics.log(
      `[DEBUG] User: ${user.username}, DB Status: ${user.subscription_status}, Calculated Status: ${subscriptionStatus}`
    );

    // Ako je gratis ili kreiran od admin-a, dozvoli pristup
    if (user.subscription_status === 'gratis' || user.created_by_admin) {
      req.subscriptionStatus = 'active';
      return next();
    }

    // Za ostale status-e, provjeri uslove
    switch (subscriptionStatus) {
      case 'active':
        req.subscriptionStatus = 'active';
        return next();

      case 'trial_expired':
        diagnostics.log(
          `[DEBUG] Calling handleTrialExpired for user: ${user.username}`
        );
        await handleTrialExpired(req, res, user);
        return;

      case 'subscription_expired':
        diagnostics.log(
          `[DEBUG] Calling handleSubscriptionExpired for user: ${user.username}`
        );
        await handleSubscriptionExpired(req, res, user);
        return;

      case 'suspended':
        diagnostics.log(
          `[DEBUG] Calling handleSuspended for user: ${user.username}`
        );
        await handleSuspended(req, res, user);
        return;

      default:
        req.subscriptionStatus = 'trial';
        return next();
    }
  } catch (error) {
    diagnostics.error('Greška u subscription middleware-u:', error);
    return res.status(500).json({ msg: 'Interna greška servera' });
  }
};

// Funkcija za provjeru statusa pretplate
async function checkSubscriptionStatus(user) {
  const now = new Date();

  switch (user.subscription_status) {
    case 'trial':
      if (user.trial_end_date && new Date(user.trial_end_date) < now) {
        return 'trial_expired';
      }
      return 'trial';

    case 'active':
      if (
        user.subscription_end_date &&
        new Date(user.subscription_end_date) < now
      ) {
        return 'subscription_expired';
      }
      return 'active';

    case 'expired':
      return 'subscription_expired';

    case 'suspended':
      return 'suspended';

    case 'gratis':
      return 'active';

    default:
      return 'trial';
  }
}

// Handler za istekli trial period
async function handleTrialExpired(req, res, user) {
  // Označi kao expired u bazi
  await executeQuery('UPDATE users SET subscription_status = ? WHERE id = ?', [
    'expired',
    user.id,
  ]);

  return res.status(402).json({
    msg: 'Probni period je istekao', action: 'upgrade_required', redirect: '/pretplata',
  });
}

async function handleSubscriptionExpired(req, res) {
  return res.status(402).json({
    msg: 'Pretplata je istekla', action: 'upgrade_required', redirect: '/pretplata',
  });
}

async function handleSuspended(req, res) {
  return res.status(403).json({
    msg: 'Vaš račun je suspendovan', action: 'contact_support',
  });
}

// Middleware samo za provjeru bez blokiranja (za dashboard itd.)
const subscriptionCheckMiddleware = async (req, res, next) => {
  try {
    if (!req.session || !req.session.user) {
      req.subscriptionStatus = 'not_logged_in';
      return next();
    }

    const userId = req.session.user.id;
    const userQuery = `
      SELECT
        subscription_status,
        trial_end_date,
        subscription_end_date,
        created_by_admin
      FROM users
      WHERE id = ?
    `;

    const users = await executeQuery(userQuery, [userId]);
    req.user = { ...req.session.user, ...user };
    req.subscriptionStatus = await checkSubscriptionStatus(user);

    next();
  } catch (error) {
    diagnostics.error('Greška u subscription check middleware-u:', error);
    req.subscriptionStatus = 'error';
    next();
  }
};

/**
 * Middleware koji zahteva aktivnu pretplatu
 * Koristi se za premium funkcionalnosti
 */
const requireActiveSubscription = async (req, res, next) => {
  try {
    // Admin uvek ima pristup
    if (req.user && req.user.role === 'admin') {
      return next();
    }

    if (!req.session || !req.session.user) {
      return res.status(401).json({ error: 'Prijava je potrebna' });
    }

    const userId = req.session.user.id;
    const users = await executeQuery(
      'SELECT subscription_status, created_by_admin FROM users WHERE id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    const user = users[0];
    const status = await checkSubscriptionStatus(user);

    if (['active', 'gratis'].includes(status) || user.created_by_admin) {
      return next();
    } else {
      return res.status(403).json({
        error: 'Aktivna pretplata je potrebna',
        current_status: status,
        message: 'Ova funkcionalnost zahteva aktivnu pretplatu.',
      });
    }
  } catch (error) {
    diagnostics.error('Greška u requireActiveSubscription middleware:', error);
    return res.status(500).json({ error: 'Greška pri proveri pretplate' });
  }
};

/**
 * Middleware koji zahteva trial ili bolji status
 * Koristi se za basic funkcionalnosti
 */
const requireTrialOrBetter = async (req, res, next) => {
  try {
    // Admin uvek ima pristup
    if (req.user && req.user.role === 'admin') {
      return next();
    }

    if (!req.session || !req.session.user) {
      return res.status(401).json({ error: 'Prijava je potrebna' });
    }

    const userId = req.session.user.id;
    const users = await executeQuery(
      'SELECT subscription_status, created_by_admin FROM users WHERE id = ?',
      [userId]
    );

    if (users.length === 0) {
      return res.status(404).json({ error: 'Korisnik nije pronađen' });
    }

    const user = users[0];
    const status = await checkSubscriptionStatus(user);

    if (
      ['active', 'trial_active', 'gratis'].includes(status) ||
      user.created_by_admin
    ) {
      return next();
    } else {
      return res.status(403).json({
        error: 'Pretplata je potrebna',
        current_status: status,
        message:
          'Ova funkcionalnost zahteva aktivnu pretplatu ili probni period.',
      });
    }
  } catch (error) {
    diagnostics.error('Greška u requireTrialOrBetter middleware:', error);
    return res.status(500).json({ error: 'Greška pri proveri pretplate' });
  }
};

/**
 * Pomoćna funkcija za dobijanje detaljnih informacija o pretplati
 */
const getSubscriptionInfo = async userId => {
  try {
    const [users] = await executeQuery(
      `SELECT 
        subscription_status, 
        trial_end_date, 
        subscription_end_date,
        last_payment,
        created_by_admin
      FROM users 
      WHERE id = ?`,
      [userId]
    );

    if (users.length === 0) {
      return null;
    }

    const user = users[0];
    const now = new Date();

    let daysRemaining = null;
    let statusInfo = {};

    switch (user.subscription_status) {
      case 'trial':
        if (user.trial_end_date) {
          const trialEnd = new Date(user.trial_end_date);
          daysRemaining = Math.ceil((trialEnd - now) / (1000 * 60 * 60 * 24));
          statusInfo = {
            type: 'trial',
            end_date: user.trial_end_date,
            days_remaining: Math.max(0, daysRemaining),
            expired: daysRemaining <= 0,
          };
        }
        break;

      case 'active':
        if (user.subscription_end_date) {
          const subscriptionEnd = new Date(user.subscription_end_date);
          daysRemaining = Math.ceil(
            (subscriptionEnd - now) / (1000 * 60 * 60 * 24)
          );
          statusInfo = {
            type: 'active',
            end_date: user.subscription_end_date,
            days_remaining: Math.max(0, daysRemaining),
            expired: daysRemaining <= 0,
          };
        }
        break;

      case 'gratis':
        statusInfo = {
          type: 'gratis',
          unlimited: true,
          days_remaining: null,
          expired: false,
        };
        break;

      case 'expired':
        statusInfo = {
          type: 'expired',
          end_date: user.subscription_end_date || user.trial_end_date,
          days_remaining: 0,
          expired: true,
        };
        break;

      case 'suspended':
        statusInfo = {
          type: 'suspended',
          suspended: true,
          days_remaining: 0,
          expired: false,
        };
        break;
    }

    return {
      status: user.subscription_status,
      last_payment: user.last_payment,
      created_by_admin: user.created_by_admin,
      actual_status: await checkSubscriptionStatus(user),
      ...statusInfo,
    };
  } catch (error) {
    diagnostics.error('Greška pri dobijanju info o pretplati:', error);
    return null;
  }
};

module.exports = {
  subscriptionMiddleware,
  subscriptionCheckMiddleware,
  checkSubscriptionStatus,
  requireActiveSubscription,
  requireTrialOrBetter,
  getSubscriptionInfo,
};
