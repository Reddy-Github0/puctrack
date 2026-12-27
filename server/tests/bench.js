/**
 * PUCTrack performance benchmark.
 *
 * Measures (1) latency of the main endpoints and (2) how the admin endpoints
 * scale as the number of vehicles grows. Saves tests/bench-results.json.
 *
 * How to run (from the server/ folder):
 *   1. npm run seed
 *   2. API_RATE_LIMIT=1000000 npm run dev      (raises the limiter so the benchmark isn't blocked)
 *   3. npm run bench
 *   4. npm run seed                            (resets the data the benchmark inserted)
 *
 * Numbers depend on the machine it runs on — report your own machine's specs with them.
 */
require("dotenv").config();
const fs = require("fs");
const os = require("os");
const path = require("path");
const { pool } = require("../config/db");

const BASE = process.env.API_URL || "http://localhost:5000/api";

async function call(method, url, token, body) {
  const t0 = performance.now();
  const res = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const buf = await res.arrayBuffer();
  return { status: res.status, ms: performance.now() - t0, bytes: buf.byteLength };
}

const pct = (arr, p) => arr[Math.min(arr.length - 1, Math.floor((p / 100) * arr.length))];

async function measure(name, fn, n = 100, concurrency = 1) {
  const times = [];
  let bytes = 0, errors = 0, next = 0;
  const t0 = performance.now();
  await Promise.all(
    Array.from({ length: concurrency }, async () => {
      while (next < n) {
        next++;
        const r = await fn();
        if (r.status >= 400) errors++;
        times.push(r.ms);
        bytes = r.bytes;
      }
    })
  );
  const total = (performance.now() - t0) / 1000;
  times.sort((a, b) => a - b);
  const row = {
    name, requests: n, concurrency, errors,
    avg_ms: +(times.reduce((a, b) => a + b, 0) / times.length).toFixed(1),
    p50_ms: +pct(times, 50).toFixed(1),
    p95_ms: +pct(times, 95).toFixed(1),
    p99_ms: +pct(times, 99).toFixed(1),
    max_ms: +times[times.length - 1].toFixed(1),
    req_per_sec: +(n / total).toFixed(0),
    response_kb: +(bytes / 1024).toFixed(1),
  };
  console.log(`${name.padEnd(46)} avg ${String(row.avg_ms).padStart(7)} ms | p95 ${String(row.p95_ms).padStart(7)} ms | ${String(row.req_per_sec).padStart(5)} req/s | ${row.response_kb} KB`);
  return row;
}

async function login(email) {
  const r = await fetch(BASE + "/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ email, password: "password123" }) });
  return (await r.json()).token;
}

async function addVehicles(count) {
  // bulk-insert synthetic owners + vehicles + PUC records + fines directly in SQL
  const { rows: [{ c }] } = await pool.query("SELECT COUNT(*)::int AS c FROM vehicles");
  const toAdd = count - c;
  if (toAdd <= 0) return;
  await pool.query(`
    WITH u AS (
      INSERT INTO users (name, email, password_hash, role)
      SELECT 'Bench Owner ' || g, 'bench' || g || '_' || substr(md5(random()::text || clock_timestamp()::text), 1, 12) || '@bench.com', 'x', 'user'
      FROM generate_series(1, $1) g RETURNING id
    ), v AS (
      INSERT INTO vehicles (owner_id, reg_number, vehicle_type, model)
      SELECT id, 'BN ' || lpad((random()*99)::int::text, 2, '0') || ' ' || substr(md5(random()::text), 1, 2) || ' ' || lpad((random()*9999)::int::text, 4, '0') || id, 'car', 'Bench Car'
      FROM u RETURNING id
    ), p AS (
      INSERT INTO puc_records (vehicle_id, certificate_no, issue_date, expiry_date)
      SELECT id, 'B-' || id || '-' || substr(md5(random()::text), 1, 6), CURRENT_DATE - 100, CURRENT_DATE + ((random()*400)::int - 100) FROM v RETURNING 1
    )
    INSERT INTO fines (vehicle_id, reason, amount, status)
    SELECT id, 'Bench fine', 500, CASE WHEN random() < 0.5 THEN 'paid' ELSE 'unpaid' END FROM v WHERE random() < 0.6`, [toAdd]);
}

(async () => {
  const admin = await login("admin@puctrack.in");
  const owner = await login("mahender@example.com");
  const { vehicles } = await (await fetch(BASE + "/vehicles", { headers: { Authorization: `Bearer ${admin}` } })).json();
  const v1 = vehicles.find((v) => v.reg_number === "TS 09 EQ 4471").id;

  const out = {
    ran_at: new Date().toISOString(),
    machine: { cpu: os.cpus()[0].model, cores: os.cpus().length, ram_gb: +(os.totalmem() / 1e9).toFixed(1), node: process.version, os: `${os.type()} ${os.release()}` },
    endpoints: [], scalability: [],
  };

  console.log("\n--- Part 1: endpoint latency (demo-size data, 4 vehicles) ---");
  const E = out.endpoints;
  E.push(await measure("GET  /health (baseline)", () => call("GET", "/health"), 300, 1));
  E.push(await measure("POST /auth/login (bcrypt, rate-limited)", () => call("POST", "/auth/login", null, { email: "mahender@example.com", password: "password123" }), 15, 1));
  E.push(await measure("GET  /vehicles (owner, own vehicles)", () => call("GET", "/vehicles", owner), 200, 1));
  E.push(await measure("GET  /vehicles (admin, first page of 25)", () => call("GET", "/vehicles", admin), 200, 1));
  E.push(await measure("GET  /vehicles/:id/puc", () => call("GET", `/vehicles/${v1}/puc`, owner), 200, 1));
  E.push(await measure("GET  /vehicles/:id/fines", () => call("GET", `/vehicles/${v1}/fines`, owner), 200, 1));
  E.push(await measure("GET  /vehicles/:id/ecoscore", () => call("GET", `/vehicles/${v1}/ecoscore`, owner), 200, 1));
  E.push(await measure("GET  /parking/slots", () => call("GET", "/parking/slots", owner), 200, 1));
  E.push(await measure("GET  /admin/stats", () => call("GET", "/admin/stats", admin), 200, 1));
  E.push(await measure("GET  /admin/analytics/fines-timeline", () => call("GET", "/admin/analytics/fines-timeline", admin), 200, 1));
  E.push(await measure("POST /vehicles/:id/fines (write + audit log)", () => call("POST", `/vehicles/${v1}/fines`, admin, { reason: "bench", amount: 1 }), 100, 1));

  const paid = await (await fetch(BASE + `/vehicles/${v1}/fines`, { headers: { Authorization: `Bearer ${owner}` } })).json();
  const paidFine = paid.fines.find((f) => f.status === "paid");
  if (paidFine) E.push(await measure("GET  /fines/:id/receipt (PDF generation)", () => call("GET", `/fines/${paidFine.id}/receipt`, owner), 100, 1));

  console.log("\n--- Part 2: concurrent users (50 simultaneous clients) ---");
  E.push(await measure("GET /vehicles (owner) x 500, 50 concurrent", () => call("GET", "/vehicles", owner), 500, 50));
  E.push(await measure("GET /admin/stats x 300, 50 concurrent", () => call("GET", "/admin/stats", admin), 300, 50));

  console.log("\n--- Part 3: scalability — admin endpoints as the fleet grows ---");
  for (const size of [100, 1000, 5000, 20000]) {
    await addVehicles(size);
    const { rows: [{ c }] } = await pool.query("SELECT COUNT(*)::int AS c FROM vehicles");
    const a = await measure(`GET /vehicles (admin) @ ${c} vehicles`, () => call("GET", "/vehicles", admin), 20, 1);
    const b = await measure(`GET /admin/stats  @ ${c} vehicles`, () => call("GET", "/admin/stats", admin), 20, 1);
    const f = await measure(`GET /vehicles (owner) @ ${c} vehicles`, () => call("GET", "/vehicles", owner), 20, 1);
    const sr = await measure(`GET /vehicles?search= (admin) @ ${c} vehicles`, () => call("GET", "/vehicles?search=BN%2012", admin), 20, 1);
    const fl = await measure(`GET /vehicles?status=expired @ ${c} vehicles`, () => call("GET", "/vehicles?status=expired", admin), 20, 1);
    out.scalability.push({ vehicles: c, admin_list: a, admin_stats: b, owner_list: f, admin_search: sr, admin_status_filter: fl });
  }

  fs.writeFileSync(path.join(__dirname, "bench-results.json"), JSON.stringify(out, null, 2));
  console.log("\nSaved tests/bench-results.json  — now run `npm run seed` to reset the data.");
  await pool.end();
})();
