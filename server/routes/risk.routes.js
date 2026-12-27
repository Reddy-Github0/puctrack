const express = require("express");
const router = express.Router({ mergeParams: true });       // nested under /vehicles/:vehicleId/risk

const authenticate = require("../middleware/authenticate");
const { requireVehicleOwnership } = require("../middleware/authorize");
const { getVehicleRisk } = require("../controllers/risk.controller");

router.use(authenticate);
router.get("/", requireVehicleOwnership(), getVehicleRisk);

module.exports = router;
