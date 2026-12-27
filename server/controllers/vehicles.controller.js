const { query } = require("../config/db");
const { getPucStatus, daysUntil, EXPIRING_WINDOW_DAYS } = require("../utils/pucStatus");
const { logAction } = require("../utils/auditLog");

/**
 * List vehicles.
 *  - A regular user always gets just their own vehicles (no pagination needed).
 *  - An admin gets a PAGE of the fleet, with optional ?search= (reg number / owner
 *    name) and ?status=valid|expiring|expired|no_record filters, all done in SQL so
 *    the response stays small no matter how big the fleet grows.
 *    Query params: page (default 1), limit (default 25, max 100).
 */
const STATUS_SQL = `CASE
  WHEN p.expiry_date IS NULL THEN 'no_record'
  WHEN p.expiry_date < CURRENT_DATE THEN 'expired'
  WHEN p.expiry_date <= CURRENT_DATE + ${EXPIRING_WINDOW_DAYS} THEN 'expiring'
  ELSE 'valid' END`;

const PUC_LATERAL = `LEFT JOIN LATERAL (
    SELECT certificate_no, issue_date, expiry_date
    FROM puc_records WHERE vehicle_id = v.id
    ORDER BY expiry_date DESC LIMIT 1
  ) p ON true`;

async function listVehicles(req, res, next) {
  try {
    const isAdmin = req.user.role === "admin";
    const params = [];
    const where = [];

    if (!isAdmin) {
      params.push(req.user.id);
      where.push(`v.owner_id = $${params.length}`);
    }

    const search = isAdmin ? (req.query.search || "").trim() : "";
    if (search) {
      params.push(`%${search}%`);
      where.push(`(v.reg_number ILIKE $${params.length} OR u.name ILIKE $${params.length})`);
    }

    const status = isAdmin ? req.query.status : null;
    const validStatuses = ["valid", "expiring", "expired", "no_record"];
    if (status && validStatuses.includes(status)) {
      where.push(`${STATUS_SQL} = '${status}'`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    // total matching rows (only joins the PUC table if a status filter needs it)
    const countSql = `SELECT COUNT(*)::int AS total
      FROM vehicles v JOIN users u ON u.id = v.owner_id
      ${status && validStatuses.includes(status) ? PUC_LATERAL : ""} ${whereSql}`;
    const { rows: [{ total }] } = await query(countSql, params);

    const page = Math.max(parseInt(req.query.page) || 1, 1);
    const limit = isAdmin ? Math.min(Math.max(parseInt(req.query.limit) || 25, 1), 100) : null;

    let pageSql = "";
    if (limit) {
      params.push(limit, (page - 1) * limit);
      pageSql = `LIMIT $${params.length - 1} OFFSET $${params.length}`;
    }

    const { rows } = await query(
      `SELECT v.id, v.reg_number, v.vehicle_type, v.model, v.owner_id,
              u.name AS owner_name,
              p.certificate_no, p.issue_date, p.expiry_date,
              COALESCE(f.unpaid_count, 0) AS unpaid_fine_count
       FROM vehicles v
       JOIN users u ON u.id = v.owner_id
       ${PUC_LATERAL}
       LEFT JOIN LATERAL (
         SELECT COUNT(*)::int AS unpaid_count FROM fines
         WHERE vehicle_id = v.id AND status = 'unpaid'
       ) f ON true
       ${whereSql}
       ORDER BY v.id ${pageSql}`,
      params
    );

    const vehicles = rows.map((v) => ({
      ...v,
      puc_status: v.expiry_date ? getPucStatus(v.expiry_date) : "no_record",
      days_until_expiry: v.expiry_date ? daysUntil(v.expiry_date) : null,
    }));

    res.json({ vehicles, total, page: limit ? page : 1, limit: limit || total });
  } catch (err) {
    next(err);
  }
}

async function getVehicle(req, res, next) {
  try {
    const { rows } = await query(
      `SELECT v.*, u.name AS owner_name FROM vehicles v JOIN users u ON u.id = v.owner_id WHERE v.id = $1`,
      [req.params.vehicleId]
    );
    if (rows.length === 0) return res.status(404).json({ error: "Vehicle not found" });
    res.json({ vehicle: rows[0] });
  } catch (err) {
    next(err);
  }
}

/** A signed-in user registers a vehicle under their own account. */
async function createVehicle(req, res, next) {
  try {
    const { reg_number, vehicle_type, model } = req.body;
    const yr = Number(req.body.manufacture_year);
    const manufactureYear = Number.isInteger(yr) && yr >= 1980 && yr <= new Date().getFullYear() + 1 ? yr : null;
    if (!reg_number) return res.status(400).json({ error: "reg_number is required" });

    const ownerId = req.user.role === "admin" && req.body.owner_id ? req.body.owner_id : req.user.id;

    const { rows } = await query(
      `INSERT INTO vehicles (owner_id, reg_number, vehicle_type, model, manufacture_year)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [ownerId, reg_number, vehicle_type || "car", model || null, manufactureYear]
    );

    await logAction(
      req.user.id,
      req.user.role === "admin" ? "vehicle_registered_by_admin" : "vehicle_self_registered",
      "vehicle",
      rows[0].id,
      { reg_number, owner_id: ownerId }
    );

    res.status(201).json({ vehicle: rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "A vehicle with that registration number already exists" });
    }
    next(err);
  }
}

module.exports = { listVehicles, getVehicle, createVehicle };
