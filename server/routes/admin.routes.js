const express = require("express");
const router = express.Router();

const authenticate = require("../middleware/authenticate");
const { requireRole } = require("../middleware/authorize");
const {
  getStats,
  listUsers,
  createUser,
  getFinesTimeline,
  listAuditLog,
  triggerExpiryReminders,
} = require("../controllers/admin.controller");
const { getRiskBatch, mlStatus } = require("../controllers/risk.controller");

router.use(authenticate, requireRole("admin"));
router.get("/stats", getStats);
router.get("/users", listUsers);
router.post("/users", createUser);
router.get("/analytics/fines-timeline", getFinesTimeline);
router.get("/audit-log", listAuditLog);
router.post("/notifications/send-expiry-reminders", triggerExpiryReminders);
router.get("/risk", getRiskBatch);
router.get("/ml-status", mlStatus);

module.exports = router;
