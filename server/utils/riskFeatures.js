const { query } = require("../config/db");
const { computeEcoScore } = require("./ecoscore");

const DAY_MS = 86400000;
const DEFAULT_AGE_YEARS = 6.0;          // used when a vehicle has no manufacture year (same default as the trained model)
const WINDOW = { min: 0, max: 60 };     // the model is trained for certificates expiring 5-55 days ahead

function dateNumber(value) {
  let year, month, day;

  if (typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    [year, month, day] = value.split("-").map(Number);
  } else {
    const date = new Date(value);
    year = date.getFullYear();
    month = date.getMonth() + 1;
    day = date.getDate();
  }

  return Date.UTC(year, month - 1, day);
}

const dayDiff = (a, b) =>
  Math.round((dateNumber(b) - dateNumber(a)) / DAY_MS);
const mean = (xs) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : 0);

/** Loads the vehicle, its certificates (oldest first) and its fines, for many vehicles at once. */
async function loadHistories(vehicleIds) {
  const [veh, certs, fines] = await Promise.all([
    query("SELECT id, vehicle_type, manufacture_year FROM vehicles WHERE id = ANY($1::int[])", [vehicleIds]),
    query("SELECT vehicle_id, issue_date, expiry_date FROM puc_records WHERE vehicle_id = ANY($1::int[]) ORDER BY vehicle_id, issue_date", [vehicleIds]),
    query("SELECT vehicle_id, status, issued_at, paid_at FROM fines WHERE vehicle_id = ANY($1::int[])", [vehicleIds]),
  ]);
  const map = new Map(veh.rows.map((v) => [v.id, { vehicle: v, certs: [], fines: [] }]));
  certs.rows.forEach((c) => map.get(c.vehicle_id)?.certs.push(c));
  fines.rows.forEach((f) => map.get(f.vehicle_id)?.fines.push(f));
  return map;
}

/**
 * Builds the 13 model features for ONE vehicle. The definitions mirror ml/simulate.py exactly
 * (history up to "now" only; the renewal delay of a renewal = new issue date - previous expiry date).
 */
function buildFeatures(h, now = new Date()) {
  const { vehicle, certs, fines } = h;
  if (certs.length === 0) return null;
  const k = certs.length - 1;                       // number of previous renewals
  const latest = certs[k];
  const delays = [];
  for (let j = 0; j < k; j++) delays.push(dayDiff(certs[j].expiry_date, certs[j + 1].issue_date));
  const late = delays.map((d) => Math.max(d, 0));
  const paid = fines.filter((f) => f.paid_at);
  const features = {
    age_years: vehicle.manufacture_year ? Math.max(0, now.getFullYear() - vehicle.manufacture_year) : DEFAULT_AGE_YEARS,
    is_bike: vehicle.vehicle_type === "bike" ? 1 : 0,
    is_commercial: vehicle.vehicle_type === "commercial" ? 1 : 0,
    days_to_expiry: dayDiff(now, latest.expiry_date),
    n_prior_renewals: k,
    mean_days_late: k ? mean(late) : 0,
    late_fraction: k ? mean(delays.map((d) => (d > 0 ? 1 : 0))) : 0,
    max_days_late: k ? Math.max(...late) : 0,
    last_days_late: k ? late[k - 1] : 0,
    fines_total: fines.length,
    fines_unpaid: fines.filter((f) => f.status === "unpaid").length,
    fines_last_90d: fines.filter((f) => now - new Date(f.issued_at) < 90 * DAY_MS).length,
    mean_days_to_pay: mean(paid.map((f) => (new Date(f.paid_at) - new Date(f.issued_at)) / DAY_MS)),
  };
  const lateCount = delays.filter((d) => d > 0).length;
  return { features, latest, k, lateCount, paidCount: paid.length };
}

/** Human-readable factors taken straight from the vehicle's own history (not model internals). */
function reasonsFor(b) {
  const f = b.features, r = [];
  if (b.k === 0) r.push("No renewal history yet, so the estimate is less reliable");
  else if (b.lateCount > 0) r.push(`Renewed after expiry in ${b.lateCount} of ${b.k} previous renewals`);
  else r.push(`Renewed on time in all ${b.k} previous renewals`);
  if (f.fines_unpaid > 0) r.push(`${f.fines_unpaid} unpaid fine${f.fines_unpaid > 1 ? "s" : ""}`);
  if (b.paidCount > 0 && f.mean_days_to_pay >= 20) r.push(`Fines are paid after about ${Math.round(f.mean_days_to_pay)} days on average`);
  if (f.fines_unpaid === 0 && f.fines_total === 0) r.push("No fines on record");
  return r;
}

function baselineScore(b) {
  return computeEcoScore({ pucExpiryDate: b.latest.expiry_date, unpaidFineCount: b.features.fines_unpaid, totalFineCount: b.features.fines_total }).score;
}

/** Rule-based level used when the ML service is unreachable (Phase 1 EcoScore thresholds). */
function fallbackLevel(score) {
  return score >= 95 ? "low" : score >= 80 ? "medium" : "high";
}

module.exports = { loadHistories, buildFeatures, reasonsFor, baselineScore, fallbackLevel, WINDOW, DEFAULT_AGE_YEARS };
