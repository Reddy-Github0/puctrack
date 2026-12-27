const { loadHistories, buildFeatures, reasonsFor, baselineScore, fallbackLevel, WINDOW } = require("../utils/riskFeatures");
const ml = require("../utils/mlClient");
const { query } = require("../config/db");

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

/**
 * GET /api/admin/risk/priority?limit=8   (admin only)
 * Ranks the vehicles whose certificate expires within 60 days by lapse risk, highest first, so an admin knows
 * whom to contact first. Scans at most 2,000 vehicles (in chunks) to keep the request bounded.
 */
async function getPriorityList(req, res, next) {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 8, 1), 50);
    const { rows: cand } = await query(
      `SELECT v.id FROM vehicles v
       JOIN LATERAL (SELECT expiry_date FROM puc_records WHERE vehicle_id = v.id ORDER BY expiry_date DESC LIMIT 1) p ON true
       WHERE p.expiry_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 60
       ORDER BY p.expiry_date LIMIT 2000`);
    const ids = cand.map((r) => r.id);
    const scored = [];
    for (let i = 0; i < ids.length; i += 200) {
      const out = await assess(ids.slice(i, i + 200));
      Object.values(out).forEach((r) => r.status === "in_window" && scored.push(r));
    }
    const usingMl = scored.length > 0 && scored.every((r) => r.source === "ml");
    const key = (r) => (usingMl ? r.risk : 100 - r.baseline_ecoscore);              // fallback: lower EcoScore = riskier
    scored.sort((a, b) => key(b) - key(a) || a.days_to_expiry - b.days_to_expiry);
    const counts = { high: 0, medium: 0, low: 0 };
    scored.forEach((r) => { if (counts[r.level] !== undefined) counts[r.level]++; });

    const top = scored.slice(0, limit);
    let info = new Map();
    if (top.length) {
      const { rows } = await query(
        `SELECT v.id, v.reg_number, v.model, u.name AS owner_name FROM vehicles v JOIN users u ON u.id = v.owner_id WHERE v.id = ANY($1::int[])`, [top.map((t) => t.vehicle_id)]);
      info = new Map(rows.map((r) => [r.id, r]));
    }
    res.json({
      scanned: scored.length, counts, source: usingMl ? "ml" : "rule_based_fallback",
      priority: top.map((r) => ({ vehicle_id: r.vehicle_id, reg_number: info.get(r.vehicle_id)?.reg_number, model: info.get(r.vehicle_id)?.model,
        owner_name: info.get(r.vehicle_id)?.owner_name, days_to_expiry: r.days_to_expiry, risk: r.risk, level: r.level, reasons: r.reasons })),
    });
  } catch (err) { next(err); }
}

module.exports = { assess, getVehicleRisk, getRiskBatch, getPriorityList, mlStatus };
