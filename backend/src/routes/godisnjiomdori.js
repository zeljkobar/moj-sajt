const { authMiddleware } = require('../middleware/auth');
const { owned } = require('../middleware/ownership');
const express = require('express');
const router = express.Router();
const godisnjiomdoriController = require('../controllers/godisnjiomdoriController');

// GET /api/godisnji-odmori/praznici - praznici (MORA biti prije dinamičkih ruta)
router.get('/praznici', godisnjiomdoriController.getPraznici);
router.use(authMiddleware);

// POST /api/godisnji-plan/sync - sinhronizacija planova
router.post('/plan/sync', owned('firma', 'firma_id', 'body'), godisnjiomdoriController.syncPlanovi);

// GET /api/godisnji-plan/:firma_id - planovi za firmu
router.get('/plan/:firma_id', owned('firma', 'firma_id'), godisnjiomdoriController.getPlanByFirma);

// POST /api/godisnji-odmori - novi zahtjev za odmor
router.post('/', owned('radnik', 'radnik_id', 'body'), godisnjiomdoriController.createZahtjev);

// PUT /api/godisnji-odmori/:id/approve - odobri zahtjev
router.put('/:id/approve', owned('odmor'), godisnjiomdoriController.approveZahtjev);

// PUT /api/godisnji-odmori/:id/reject - odbaci zahtjev
router.put('/:id/reject', owned('odmor'), godisnjiomdoriController.rejectZahtjev);

// DELETE /api/godisnji-odmori/:id - obriši zahtjev
router.delete('/:id', owned('odmor'), godisnjiomdoriController.deleteZahtjev);

// GET /api/godisnji-odmori/:firma_id - svi odmori za firmu (MORA biti zadnja dinamička ruta)
router.get('/:firma_id', owned('firma', 'firma_id'), godisnjiomdoriController.getOdmoriByFirma);

module.exports = router;
