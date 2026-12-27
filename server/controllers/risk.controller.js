const { loadHistories, buildFeatures, reasonsFor, baselineScore, fallbackLevel, WINDOW } = require("../utils/riskFeatures");
const ml = require("../utils/mlClient");

/**
 * Lapse-risk assessment for a list of vehicle ids.
 * - vehicles outside the reminder window (already expired, not due yet, or no certificate) get a status instead of a score
 * - vehicles in the window are scored by the ML service; if it is unreachable (or forceFallback) the Phase 1
 *   EcoScore rule is used and the result says so (source = "rule_based_fallback")
 */
async function assess(vehicleIds, { forceFallback = false } = {}) {
  const histories = await loadHistories(vehicleIds);
  const results = {}, scored = [];
  for (const id of vehicleIds) {
    const h = histories.get(id);
    if (!h) continue;
    const b = buildFeatures(h);
    if (!b) { results[id] = { vehicle_id: id, status: "no_certificate", risk: null, level: null, source: null, reasons: ["No PUC certificate on record"] }; continue; }
    const d = b.features.days_to_expiry;
    const base = { vehicle_id: id, days_to_expiry: d, baseline_ecoscore: baselineScore(b), reasons: reasonsFor(b), features: b.features };
    if (d < WINDOW.min) { results[id] = { ...base, status: "expired", risk: null, level: null, source: null }; continue; }
    if (d > WINDOW.max) { results[id] = { ...base, status: "not_due", risk: null, level: null, source: null }; continue; }
    results[id] = { ...base, status: "in_window" };
    scored.push(id);
  }
  if (scored.length) {
    let preds = null, version = null;
    if (!forceFallback) {
      try {
        const out = await ml.predict(scored.map((id) => results[id].features));
        preds = out.predictions; version = out.model_version;
      } catch (err) { preds = null; }
    }
    scored.forEach((id, i) => {
      const r = results[id];
      if (preds) Object.assign(r, { risk: preds[i].risk, level: preds[i].level, source: "ml", model_version: version });
      else Object.assign(r, { risk: null, level: fallbackLevel(r.baseline_ecoscore), source: "rule_based_fallback" });
    });
  }
  return results;
}

/** GET /api/vehicles/:vehicleId/risk  (ownership enforced by middleware) */
async function getVehicleRisk(req, res, next) {
  try {
    const id = Number(req.params.vehicleId);
    const results = await assess([id], { forceFallback: req.query.force_fallback === "1" });
    if (!results[id]) return res.status(404).json({ error: "Vehicle not found" });
    res.json({ risk: results[id] });
  } catch (err) { next(err); }
}

/** GET /api/admin/risk?ids=1,2,3  (admin only; up to 50 ids) */
async function getRiskBatch(req, res, next) {
  try {
    const ids = [...new Set(String(req.query.ids || "").split(",").map(Number).filter((n) => Number.isInteger(n) && n > 0))].slice(0, 50);
    if (!ids.length) return res.status(400).json({ error: "ids query parameter is required, e.g. ?ids=1,2,3" });
    const results = await assess(ids, { forceFallback: req.query.force_fallback === "1" });
    Object.values(results).forEach((r) => delete r.features);         // keep the table response small
    res.json({ risks: results });
  } catch (err) { next(err); }
}

/** GET /api/admin/ml-status  (admin only) */
async function mlStatus(req, res) {
  try { const h = await ml.health(); res.json({ available: true, model_version: h.model_version, trained_on: h.trained_on }); }
  catch (err) { res.json({ available: false }); }
}

module.exports = { getVehicleRisk, getRiskBatch, mlStatus };
