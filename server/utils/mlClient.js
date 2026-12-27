const ML_URL = () => process.env.ML_SERVICE_URL || "http://127.0.0.1:8000";
const TIMEOUT = () => Number(process.env.ML_TIMEOUT_MS) || 2500;

async function call(path, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT());
  try {
    const res = await fetch(ML_URL() + path, { ...options, signal: ctrl.signal, headers: { "Content-Type": "application/json" } });
    if (!res.ok) throw new Error(`ML service answered ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

/** rows: array of feature objects -> { model_version, predictions: [{risk, level}] }. Throws if the service is down. */
const predict = (rows) => call("/predict", { method: "POST", body: JSON.stringify({ rows }) });
const health = () => call("/health");

module.exports = { predict, health };
