const express = require("express");
const router = express.Router();
const contractController = require("../controllers/contractController");

// Rute za ugovore
const { authMiddleware } = require("../middleware/auth");
const { validId } = require("../middleware/accountSecurity");

router.use("/contracts", authMiddleware);
router.param("id", (req, res, next, id) =>
  validId(id) ? next() : res.status(400).json({ message: "Neispravan broj ugovora" })
);
function validateLinks(req, res, next) {
  if (!validId(req.body?.firma_id) || !validId(req.body?.radnik_id)) {
    return res.status(400).json({ message: "Neispravna firma ili radnik" });
  }
  next();
}

router.get("/contracts", contractController.getAllContracts);
router.get("/contracts/search", contractController.searchUgovori); // Dodano
router.post("/contracts", validateLinks, contractController.addContract);
router.get("/contracts/:id", contractController.getContractById);
router.put("/contracts/:id", validateLinks, contractController.updateContract);
router.delete("/contracts/:id", contractController.deleteContract);

module.exports = router;
