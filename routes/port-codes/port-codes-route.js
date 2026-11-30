const express = require("express");
const router = express.Router();

const {
  createPortCode,
  getAllPortCodes,
  getPortCodeById,
  updatePortCode,
  deletePortCode,
} = require("../../controllers/port-codes/port-codes-controller");

router.post("/", createPortCode);
router.get("/", getAllPortCodes);
router.get("/:id", getPortCodeById);
router.put("/:id", updatePortCode);
router.delete("/:id", deletePortCode);

module.exports = router;