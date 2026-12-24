const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const {
  validateLogin,
  validateRegistration,
} = require('../middleware/validation');
const { validateAccountInput, requireNewPassword } = require('../middleware/accountSecurity');
const { loginAccount, resetAccount, resetIp } = require('../middleware/rateLimiting');
const { logInfo } = require('../utils/logger');

// POST rute sa validacijom (rate limiting je globalno preko smartRateLimiter)
router.post(
  '/login',
  (req, res, next) => {
    logInfo('Login request received', {
      url: req.path,
      method: req.method,
    });
    next();
  },
  validateLogin,
  loginAccount,
  authController.login
);
router.post('/logout', authController.logout);
router.post('/register', validateAccountInput, requireNewPassword, validateRegistration, authController.register);
router.post('/registracija-agencije', validateAccountInput, requireNewPassword, authController.registerAgencija);
router.post('/registracija-kompanije', validateAccountInput, requireNewPassword, authController.registerKompanija);

// Password reset routes
router.post('/request-password-reset', resetIp, validateAccountInput, resetAccount, authController.requestPasswordReset);
router.post('/reset-password', resetIp, validateAccountInput, authController.resetPassword);

// GET rute
router.get('/check-auth', authController.checkAuth);

module.exports = router;
