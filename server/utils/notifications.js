const { query } = require("../config/db");
const { sendMail } = require("./mailer");
const { riskReminderEmail } = require("./emailTemplates");
const { logAction } = require("./auditLog");
const { decide, coolDownPassed, EXPIRED_MAX_DAYS } = require("./reminderPolicy");

const CHUNK = 200;

/**
 * Risk-based reminder sweep (used by the daily cron and by the admin button).
 *  1. take every vehicle whose latest certificate expires within 60 days (or expired within the last 90)
 *  2. ask the risk assessment (ML model, or the EcoScore rule if the service is down) how risky each one is
 *  3. apply the reminder policy (higher risk -> earlier reminder) and the cool-down (no repeats too soon)
 *  4. send the e-mail and remember it in the `reminders` table
 */
async function sendExpiryReminders({ actorId = null } = {}) {
  const { assess } = require("../controllers/risk.controller");      // required here to avoid a circular import
  const { rows } = await query(
    `SELECT v.id AS vehicle_id, v.reg_number, u.name AS owner_name, u.email AS owner_email,
            to_char(p.expiry_date, 'YYYY-MM-DD') AS expiry_key, p.expiry_date
     FROM vehicles v
     JOIN users u ON u.id = v.owner_id
     JOIN LATERAL (SELECT expiry_date FROM puc_records WHERE vehicle_id = v.id ORDER BY expiry_date DESC LIMIT 1) p ON true
     WHERE p.expiry_date BETWEEN CURRENT_DATE - $1::int AND CURRENT_DATE + 60
     ORDER BY p.expiry_date
     LIMIT 5000`,
    [EXPIRED_MAX_DAYS]
  );

  const summary = { checked: 0, sent: 0, logged: 0, failed: 0, skipped_recent: 0, by_level: { high: 0, medium: 0, low: 0, expired: 0 } };
  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const ids = chunk.map((r) => r.vehicle_id);
    const risks = await assess(ids);
    const { rows: last } = await query(
      `SELECT vehicle_id, to_char(expiry_date, 'YYYY-MM-DD') AS expiry_key, MAX(sent_at) AS last_sent
       FROM reminders WHERE vehicle_id = ANY($1::int[]) GROUP BY vehicle_id, expiry_date`, [ids]);
    const lastMap = new Map(last.map((l) => [`${l.vehicle_id}|${l.expiry_key}`, l.last_sent]));

    for (const row of chunk) {
      const r = risks[row.vehicle_id];
      if (!r) continue;
      const d = decide(r);
      if (!d.remind) continue;
      summary.checked++;
      summary.by_level[d.bucket]++;
      if (!coolDownPassed(d.bucket, lastMap.get(`${row.vehicle_id}|${row.expiry_key}`))) { summary.skipped_recent++; continue; }
      const out = await sendMail({
        to: row.owner_email,
        subject: `PUCTrack: ${row.reg_number} needs PUC attention`,
        html: riskReminderEmail({ ownerName: row.owner_name, regNumber: row.reg_number, expiryDate: row.expiry_date, daysLeft: r.days_to_expiry, level: d.bucket, reasons: r.reasons }),
      });
      if (out.sent) {
        summary.sent++;
        await query("INSERT INTO reminders (vehicle_id, expiry_date, level) VALUES ($1, $2, $3)", [row.vehicle_id, row.expiry_key, d.bucket]);
      } else if (out.reason === "not_configured") summary.logged++;
      else summary.failed++;
    }
  }
  await logAction(actorId, "expiry_reminders_sent", "system", null, { ...summary });
  return summary;
}

module.exports = { sendExpiryReminders };
