const express = require("express");
const router = express.Router();

const {
  createFlight,
  getAllFlights,
  getFlightById,
  updateFlight,
  deleteFlight,
} = require("../../controllers/flights/flights-controller");

router.post("/", createFlight);
router.get("/", getAllFlights);
router.get("/:id", getFlightById);
router.put("/:id", updateFlight);
router.delete("/:id", deleteFlight);

module.exports = router;
