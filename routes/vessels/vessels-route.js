const express = require("express");
const router = express.Router();

const {
  createVessel,
  getAllVessels,
  getVesselById,
  updateVessel,
  deleteVessel,
} = require("../../controllers/vessels/vessels-controller");

router.post("/", createVessel);
router.get("/", getAllVessels);
router.get("/:id", getVesselById);
router.put("/:id", updateVessel);
router.delete("/:id", deleteVessel);

module.exports = router;
