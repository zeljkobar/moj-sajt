const { owned } = require('../middleware/ownership');
const express = require("express");
const router = express.Router();
const povracajController = require("../controllers/povracajController");
const { authMiddleware } = require("../middleware/auth");

// GET rute
router.get(
  "/pozajmica/:pozajmicaId",
  authMiddleware,
  owned('pozajmica', 'pozajmicaId'), povracajController.getPovracajeByPozajmica
);
router.get(
  "/firma/:firmaId",
  authMiddleware,
  owned('firma', 'firmaId'), povracajController.getPovracajeByFirma
);
router.get(
  "/statistike/firma/:firmaId",
  authMiddleware,
  owned('firma', 'firmaId'), povracajController.getStatistikeByFirma
);

// POST rute
router.post("/", authMiddleware, owned('pozajmica', 'pozajmica_id', 'body'), povracajController.createPovracaj);

// PUT rute
router.put("/:id", authMiddleware, owned('povracaj'), povracajController.updatePovracaj);

// DELETE rute
router.delete("/:id", authMiddleware, owned('povracaj'), povracajController.deletePovracaj);

module.exports = router;
