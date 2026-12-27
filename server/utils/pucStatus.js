
const EXPIRING_WINDOW_DAYS = 14;

function parseDateOnly(expiryDate) {
  if (typeof expiryDate === "string" && /^\d{4}-\d{2}-\d{2}$/.test(expiryDate)) {
    const [year, month, day] = expiryDate.split("-").map(Number);
    return new Date(year, month - 1, day);
  }

  return new Date(expiryDate);
}

/**
 * Derives a PUC status label from an expiry date.
 * @param {string|Date} expiryDate
 * @returns {'valid'|'expiring'|'expired'}
 */
function getPucStatus(expiryDate) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const expiry = parseDateOnly(expiryDate);
  expiry.setHours(0, 0, 0, 0);

  const daysLeft = Math.round(
    (expiry - today) / (1000 * 60 * 60 * 24)
  );

  if (daysLeft < 0) return "expired";
  if (daysLeft <= EXPIRING_WINDOW_DAYS) return "expiring";
  return "valid";
}

function daysUntil(expiryDate) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);

  const expiry = parseDateOnly(expiryDate);
  expiry.setHours(0, 0, 0, 0);

  return Math.round(
    (expiry - today) / (1000 * 60 * 60 * 24)
  );
}

module.exports = { getPucStatus, daysUntil, EXPIRING_WINDOW_DAYS };
