const router = require('express').Router();
const ctrl = require('../controllers/userController');
const { authMiddleware } = require('../middleware/auth');
const { confirmAdmin, adminOnly, validId, disabled, validateAccountInput,
  requireNewPassword } = require('../middleware/accountSecurity');

router.use(authMiddleware);
router.get('/current', ctrl.getCurrentUser);
router.get('/subscription-status', ctrl.getSubscriptionStatus);
router.put('/profile', validateAccountInput, ctrl.updateProfile);
router.put('/change-password', validateAccountInput, ctrl.changePassword);
router.post('/change-password', validateAccountInput, ctrl.changePassword);

// Zasebne rute za sopstveni profil su iznad ove granice.
router.use(adminOnly);
router.use((req, res, next) => ['GET', 'HEAD'].includes(req.method)
  ? next() : confirmAdmin(req, res, next));
router.get('/', ctrl.getUsers);
router.post('/', validateAccountInput, requireNewPassword, ctrl.createUser);
router.param('id', (req, res, next, id) => {
  if (!validId(id)) return res.status(400).json({ msg: 'Neispravan ID.' });
  if (req.method !== 'GET' && (disabled(id) || Number(id) === Number(req.user.id))) {
    return res.status(403).json({ msg: 'Izmjena ovog naloga nije dozvoljena.' });
  }
  next();
});
router.get('/:id', ctrl.getUserById);
router.put('/:id', validateAccountInput, ctrl.updateUser);
router.delete('/:id', ctrl.deleteUser);

module.exports = router;
