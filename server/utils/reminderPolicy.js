/**
 * Risk-based reminder policy (Phase 2).
 *  - The classic Phase 1 rule reminded everybody in the last 14 days.
 *  - Now owners the model rates higher-risk are reminded EARLIER, and nobody is e-mailed again before a
 *    cool-down has passed (so the daily sweep does not repeat the same e-mail every day).
 */
const REMIND_WITHIN_DAYS = { high: 45, medium: 30, low: 14 };      // start reminding this many days before expiry
const COOLDOWN_DAYS = { high: 3, medium: 7, low: 7, expired: 7 };   // minimum days between two reminders
const EXPIRED_MAX_DAYS = 90;                                        // stop chasing certificates expired for longer than this

/** r = one entry returned by assess(): { status, level, days_to_expiry } -> { remind, bucket } */
function decide(r) {
  if (r.status === "expired") return { remind: r.days_to_expiry >= -EXPIRED_MAX_DAYS, bucket: "expired" };
  if (r.status !== "in_window" || !REMIND_WITHIN_DAYS[r.level]) return { remind: false, bucket: null };
  return { remind: r.days_to_expiry <= REMIND_WITHIN_DAYS[r.level], bucket: r.level };
}

function coolDownPassed(bucket, lastSentAt, now = new Date()) {
  if (!lastSentAt) return true;
  return (now - new Date(lastSentAt)) / 86400000 >= COOLDOWN_DAYS[bucket];
}

module.exports = { decide, coolDownPassed, REMIND_WITHIN_DAYS, COOLDOWN_DAYS, EXPIRED_MAX_DAYS };
