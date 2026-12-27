/**
 * PUCTrack API test suite — black-box tests against a RUNNING server.
 *
 * How to run (from the server/ folder):
 *   1. npm run seed        (resets the database to the known demo data)
 *   2. npm run dev         (in another terminal, server must be up)
 *   3. npm test
 *
 * Prints a pass/fail table and saves it to tests/results.json.
 * Note: the last test floods the login endpoint on purpose to prove the
 * rate limiter works, so restart the server afterwards before using the app.
 */
const fs = require("fs");
const path = require("path");

const BASE = process.env.API_URL || "http://localhost:5000/api";
const results = [];

async function call(method, url, { token, body, raw } = {}) {
  const res = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (raw) return res;
  const data = await res.json().catch(() => ({}));
  return { status: res.status, data, headers: res.headers };
}

async function test(id, category, description, expected, fn) {
  let pass = false, actual = "";
  try {
    const r = await fn();
    pass = r.pass;
    actual = r.actual;
  } catch (err) {
    actual = `Error: ${err.message}`;
  }
  results.push({ id, category, description, expected, actual, pass });
  console.log(`${pass ? "PASS" : "FAIL"}  ${id}  ${description}  -> ${actual}`);
}

const login = async (email, password = "password123") => {
  const r = await call("POST", "/auth/login", { body: { email, password } });
  return { token: r.data.token, user: r.data.user, status: r.status };
};

(async () => {
  // ---- Setup: sign in as the seeded accounts ----
  const admin = await login("admin@puctrack.in");
  const owner1 = await login("mahender@example.com"); // vehicle TS 09 EQ 4471 (expiring)
  const owner2 = await login("rithvik@example.com"); // vehicle TS 07 FA 8821 (valid)
  const owner3 = await login("raghuveera@example.com"); // vehicle AP 28 BT 1190 (expired)

  const adminVehicles = (await call("GET", "/vehicles", { token: admin.token })).data.vehicles;
  const vOf = (reg) => adminVehicles.find((v) => v.reg_number === reg);
  const v1 = vOf("TS 09 EQ 4471"), v2 = vOf("TS 07 FA 8821"), v3 = vOf("AP 28 BT 1190");

  // ================= AUTHENTICATION =================
  await test("T01", "Authentication", "Register a new vehicle-owner account", "201 + JWT returned", async () => {
    const r = await call("POST", "/auth/register", { body: { name: "Test Owner", email: `t${Date.now()}@test.com`, password: "secret12" } });
    return { pass: r.status === 201 && !!r.data.token && r.data.user.role === "user", actual: `${r.status}, role=${r.data.user?.role}` };
  });
  await test("T02", "Authentication", "Register with an already-used email", "409 Conflict", async () => {
    const r = await call("POST", "/auth/register", { body: { name: "Dup", email: "mahender@example.com", password: "secret12" } });
    return { pass: r.status === 409, actual: String(r.status) };
  });
  await test("T03", "Authentication", "Register with a password shorter than 6 characters", "400 Bad Request", async () => {
    const r = await call("POST", "/auth/register", { body: { name: "Short", email: `s${Date.now()}@test.com`, password: "123" } });
    return { pass: r.status === 400, actual: String(r.status) };
  });
  await test("T04", "Authentication", "Login with valid admin credentials", "200 + role = admin", async () => {
    return { pass: admin.status === 200 && admin.user.role === "admin", actual: `${admin.status}, role=${admin.user?.role}` };
  });
  await test("T05", "Authentication", "Login with a wrong password", "401 Unauthorized", async () => {
    const r = await call("POST", "/auth/login", { body: { email: "admin@puctrack.in", password: "wrong" } });
    return { pass: r.status === 401, actual: String(r.status) };
  });
  await test("T06", "Authentication", "Open a protected route without a token", "401 Unauthorized", async () => {
    const r = await call("GET", "/vehicles");
    return { pass: r.status === 401, actual: String(r.status) };
  });
  await test("T07", "Authentication", "Open a protected route with a forged token", "401 Unauthorized", async () => {
    const r = await call("GET", "/vehicles", { token: "forged.token.value" });
    return { pass: r.status === 401, actual: String(r.status) };
  });
  await test("T08", "Authentication", "SQL-injection attempt in the login email field", "401 (handled safely, no 500)", async () => {
    const r = await call("POST", "/auth/login", { body: { email: "' OR '1'='1' --", password: "x" } });
    return { pass: r.status === 401, actual: String(r.status) };
  });

  // ================= ACCESS CONTROL / DATA ISOLATION =================
  await test("T09", "Access control", "Owner lists vehicles — sees only their own", "Only vehicles with owner_id = self", async () => {
    const r = await call("GET", "/vehicles", { token: owner1.token });
    const all = r.data.vehicles;
    return { pass: r.status === 200 && all.length >= 1 && all.every((v) => v.owner_id === owner1.user.id), actual: `${all.length} vehicle(s), all owned by self` };
  });
  await test("T10", "Access control", "Admin lists vehicles — sees the whole fleet", "total >= 3 vehicles", async () => {
    const r = await call("GET", "/vehicles", { token: admin.token });
    return { pass: r.data.total >= 3 && adminVehicles.length >= 3, actual: `total=${r.data.total}` };
  });
  await test("T11", "Access control", "Owner opens ANOTHER owner's vehicle by ID", "403 Forbidden", async () => {
    const r = await call("GET", `/vehicles/${v2.id}`, { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T12", "Access control", "Owner reads ANOTHER owner's fines", "403 Forbidden", async () => {
    const r = await call("GET", `/vehicles/${v3.id}/fines`, { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T13", "Access control", "Owner reads ANOTHER owner's PUC records", "403 Forbidden", async () => {
    const r = await call("GET", `/vehicles/${v3.id}/puc`, { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T14", "Access control", "Owner tries to issue a fine (admin-only action)", "403 Forbidden", async () => {
    const r = await call("POST", `/vehicles/${v1.id}/fines`, { token: owner1.token, body: { reason: "x", amount: 1 } });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T15", "Access control", "Owner tries to issue a PUC certificate (admin-only)", "403 Forbidden", async () => {
    const r = await call("POST", `/vehicles/${v1.id}/puc`, { token: owner1.token, body: { certificate_no: "X1", issue_date: "2026-01-01", expiry_date: "2027-01-01" } });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T16", "Access control", "Owner opens the admin statistics endpoint", "403 Forbidden", async () => {
    const r = await call("GET", "/admin/stats", { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T17", "Access control", "Owner opens the audit log", "403 Forbidden", async () => {
    const r = await call("GET", "/admin/audit-log", { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });

  // ================= PUC STATUS LOGIC =================
  const byReg = (reg) => adminVehicles.find((v) => v.reg_number === reg);
  await test("T18", "PUC logic", "Certificate expiring in 8 days is classified 'expiring'", "puc_status = expiring", async () => {
    return { pass: byReg("TS 09 EQ 4471").puc_status === "expiring", actual: byReg("TS 09 EQ 4471").puc_status };
  });
  await test("T19", "PUC logic", "Certificate expired 45 days ago is classified 'expired'", "puc_status = expired", async () => {
    return { pass: byReg("AP 28 BT 1190").puc_status === "expired", actual: byReg("AP 28 BT 1190").puc_status };
  });
  await test("T20", "PUC logic", "Certificate valid for 150 more days is classified 'valid'", "puc_status = valid", async () => {
    return { pass: byReg("TS 07 FA 8821").puc_status === "valid", actual: byReg("TS 07 FA 8821").puc_status };
  });
  await test("T21", "PUC logic", "Admin renews an expired vehicle's PUC -> status becomes 'valid'", "201, then puc_status = valid", async () => {
    const exp = new Date(); exp.setFullYear(exp.getFullYear() + 1);
    const r = await call("POST", `/vehicles/${v3.id}/puc`, { token: admin.token, body: { certificate_no: `PUCC-T-${Date.now()}`, issue_date: new Date().toISOString().slice(0, 10), expiry_date: exp.toISOString().slice(0, 10) } });
    const after = (await call("GET", "/vehicles", { token: admin.token })).data.vehicles.find((v) => v.id === v3.id);
    return { pass: r.status === 201 && after.puc_status === "valid", actual: `${r.status}, now ${after.puc_status}` };
  });

  // ================= FINES =================
  let fineId;
  await test("T22", "Fines", "Admin issues a fine against a vehicle", "201, status = unpaid", async () => {
    const r = await call("POST", `/vehicles/${v2.id}/fines`, { token: admin.token, body: { reason: "Test fine", amount: 250 } });
    fineId = r.data.fine?.id;
    return { pass: r.status === 201 && r.data.fine.status === "unpaid", actual: `${r.status}, ${r.data.fine?.status}` };
  });
  await test("T23", "Fines", "Receipt requested for an UNPAID fine", "409 Conflict", async () => {
    const r = await call("GET", `/fines/${fineId}/receipt`, { token: owner2.token, raw: true });
    return { pass: r.status === 409, actual: String(r.status) };
  });
  await test("T24", "Fines", "A different owner tries to pay this fine", "403 Forbidden", async () => {
    const r = await call("PATCH", `/fines/${fineId}/pay`, { token: owner1.token, body: {} });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T25", "Fines", "The vehicle's owner pays the fine", "200, status = paid, QR reference stamped", async () => {
    const r = await call("PATCH", `/fines/${fineId}/pay`, { token: owner2.token, body: {} });
    return { pass: r.status === 200 && r.data.fine.status === "paid" && !!r.data.fine.qr_ref, actual: `${r.status}, ${r.data.fine?.status}, ref=${r.data.fine?.qr_ref}` };
  });
  await test("T26", "Fines", "Pay the same fine a second time", "409 Conflict (no double payment)", async () => {
    const r = await call("PATCH", `/fines/${fineId}/pay`, { token: owner2.token, body: {} });
    return { pass: r.status === 409, actual: String(r.status) };
  });
  await test("T27", "Fines", "Owner downloads the receipt for the paid fine", "200, application/pdf, file starts with %PDF", async () => {
    const r = await call("GET", `/fines/${fineId}/receipt`, { token: owner2.token, raw: true });
    const buf = Buffer.from(await r.arrayBuffer());
    return { pass: r.status === 200 && r.headers.get("content-type").includes("pdf") && buf.slice(0, 4).toString() === "%PDF", actual: `${r.status}, ${r.headers.get("content-type")}, ${buf.length} bytes` };
  });
  await test("T28", "Fines", "A different owner downloads that receipt", "403 Forbidden", async () => {
    const r = await call("GET", `/fines/${fineId}/receipt`, { token: owner1.token, raw: true });
    return { pass: r.status === 403, actual: String(r.status) };
  });

  // ================= PARKING =================
  const slots = (await call("GET", "/parking/slots", { token: owner1.token })).data.slots;
  const freeSlots = slots.filter((s) => s.status === "free");
  let bookingId;
  await test("T29", "Parking", "List parking slots", "200 + list of slots", async () => {
    return { pass: slots.length > 0, actual: `${slots.length} slots, ${freeSlots.length} free` };
  });
  await test("T30", "Parking", "Owner books a free slot for their own vehicle", "201, slot becomes occupied", async () => {
    const r = await call("POST", "/parking/bookings", { token: owner1.token, body: { slot_id: freeSlots[0].id, vehicle_id: v1.id } });
    bookingId = r.data.booking?.id;
    const after = (await call("GET", "/parking/slots", { token: owner1.token })).data.slots.find((s) => s.id === freeSlots[0].id);
    return { pass: r.status === 201 && after.status === "occupied", actual: `${r.status}, slot now ${after.status}` };
  });
  await test("T31", "Parking", "Book a slot that is already occupied", "409 Conflict", async () => {
    const r = await call("POST", "/parking/bookings", { token: owner1.token, body: { slot_id: freeSlots[0].id, vehicle_id: v1.id } });
    return { pass: r.status === 409, actual: String(r.status) };
  });
  await test("T32", "Parking", "Book parking for ANOTHER owner's vehicle", "403 Forbidden", async () => {
    const r = await call("POST", "/parking/bookings", { token: owner1.token, body: { slot_id: freeSlots[1].id, vehicle_id: v2.id } });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T33", "Parking", "End the booking -> slot is freed", "200, slot becomes free", async () => {
    const r = await call("PATCH", `/parking/bookings/${bookingId}/end`, { token: owner1.token, body: {} });
    const after = (await call("GET", "/parking/slots", { token: owner1.token })).data.slots.find((s) => s.id === freeSlots[0].id);
    return { pass: r.status === 200 && after.status === "free", actual: `${r.status}, slot now ${after.status}` };
  });
  await test("T34", "Parking", "Race condition: 2 owners book the SAME free slot at the same instant", "Exactly one succeeds (201), the other gets 409", async () => {
    const target = freeSlots[0].id;
    const [a, b] = await Promise.all([
      call("POST", "/parking/bookings", { token: owner1.token, body: { slot_id: target, vehicle_id: v1.id } }),
      call("POST", "/parking/bookings", { token: owner2.token, body: { slot_id: target, vehicle_id: v2.id } }),
    ]);
    const codes = [a.status, b.status].sort();
    return { pass: codes[0] === 201 && codes[1] === 409, actual: `statuses = ${codes.join(" & ")}` };
  });

  // ================= ECOSCORE =================
  await test("T35", "EcoScore", "Score is within 0-100 and a clean valid vehicle scores higher than a fined, expiring one", "score(valid) > score(expiring + unpaid fines)", async () => {
    const s2 = (await call("GET", `/vehicles/${v2.id}/ecoscore`, { token: owner2.token })).data.ecoscore.score;
    const s1 = (await call("GET", `/vehicles/${v1.id}/ecoscore`, { token: owner1.token })).data.ecoscore.score;
    return { pass: s2 >= 0 && s2 <= 100 && s1 >= 0 && s1 <= 100 && s2 > s1, actual: `valid=${s2}, expiring+fined=${s1}` };
  });

  // ================= ADMIN FEATURES =================
  await test("T36", "Admin", "Admin registers a vehicle on behalf of an existing owner", "201, owner_id = chosen owner", async () => {
    const r = await call("POST", "/vehicles", { token: admin.token, body: { reg_number: `TS 99 ZZ ${Math.floor(1000 + Math.random() * 9000)}`, vehicle_type: "car", model: "Test", owner_id: owner3.user.id } });
    return { pass: r.status === 201 && r.data.vehicle.owner_id === owner3.user.id, actual: `${r.status}, owner_id=${r.data.vehicle?.owner_id}` };
  });
  await test("T37", "Admin", "Admin onboards a new owner; the temp password actually works for login", "201, then login = 200", async () => {
    const email = `onb${Date.now()}@test.com`;
    const r = await call("POST", "/admin/users", { token: admin.token, body: { name: "Onboarded", email } });
    const l = await call("POST", "/auth/login", { body: { email, password: r.data.temp_password } });
    return { pass: r.status === 201 && l.status === 200, actual: `${r.status}, login ${l.status}` };
  });
  await test("T38", "Admin", "Admin statistics endpoint returns fleet counts", "200 + total_vehicles >= 3", async () => {
    const r = await call("GET", "/admin/stats", { token: admin.token });
    return { pass: r.status === 200 && r.data.total_vehicles >= 3, actual: `${r.status}, total=${r.data.total_vehicles}, expiring=${r.data.puc_expiring}` };
  });
  await test("T39", "Admin", "Fines-over-time analytics endpoint", "200 + timeline array", async () => {
    const r = await call("GET", "/admin/analytics/fines-timeline", { token: admin.token });
    return { pass: r.status === 200 && Array.isArray(r.data.timeline), actual: `${r.status}, ${r.data.timeline?.length} week(s)` };
  });
  await test("T40", "Admin", "Audit log recorded the admin's actions (fine issued, PUC issued, etc.)", "Entries include fine_issued and puc_issued", async () => {
    const r = await call("GET", "/admin/audit-log", { token: admin.token });
    const actions = new Set(r.data.entries.map((e) => e.action));
    return { pass: r.status === 200 && actions.has("fine_issued") && actions.has("puc_issued"), actual: `${r.data.entries.length} entries: ${[...actions].join(", ")}` };
  });
  await test("T41", "Admin", "Trigger PUC-expiry reminder emails (works even without SMTP configured)", "200 + checked >= 1", async () => {
    const r = await call("POST", "/admin/notifications/send-expiry-reminders", { token: admin.token, body: {} });
    return { pass: r.status === 200 && r.data.checked >= 1, actual: `${r.status}, checked=${r.data.checked}, sent=${r.data.sent}, failed=${r.data.failed}` };
  });

  await test("T42", "Admin", "Pagination: ?limit=2 returns 2 rows but reports the full total", "2 rows, total >= 3", async () => {
    const r = await call("GET", "/vehicles?page=1&limit=2", { token: admin.token });
    return { pass: r.data.vehicles.length === 2 && r.data.total >= 3, actual: `${r.data.vehicles.length} rows of ${r.data.total}` };
  });
  await test("T43", "Admin", "Search: ?search=TS 07 finds a vehicle by registration prefix", "Only matching vehicles returned", async () => {
    const r = await call("GET", "/vehicles?search=" + encodeURIComponent("TS 07"), { token: admin.token });
    return { pass: r.data.vehicles.length >= 1 && r.data.vehicles.every((v) => v.reg_number.includes("TS 07")), actual: `${r.data.vehicles.length} match(es)` };
  });
  await test("T44", "Admin", "Filter: ?status=expiring returns only expiring vehicles", "Every row has puc_status = expiring", async () => {
    const r = await call("GET", "/vehicles?status=expiring", { token: admin.token });
    return { pass: r.data.vehicles.length >= 1 && r.data.vehicles.every((v) => v.puc_status === "expiring"), actual: `${r.data.vehicles.length} row(s), all expiring` };
  });

  // ================= PHASE 2: LAPSE-RISK (ML) =================
  const vDil = vOf("TS 10 AA 1001"), vChr = vOf("TS 10 BB 2002"), vNotDue = vOf("TS 07 FA 8821");
  await test("T45", "Risk (ML)", "Registering a vehicle stores a valid manufacture year and ignores an invalid one", "2018 kept; 1800 -> null", async () => {
    const a = await call("POST", "/vehicles", { token: admin.token, body: { reg_number: `TS 98 YR ${Math.floor(1000 + Math.random() * 9000)}`, manufacture_year: 2018, owner_id: owner3.user.id } });
    const b = await call("POST", "/vehicles", { token: admin.token, body: { reg_number: `TS 97 YR ${Math.floor(1000 + Math.random() * 9000)}`, manufacture_year: 1800, owner_id: owner3.user.id } });
    return { pass: a.status === 201 && a.data.vehicle.manufacture_year === 2018 && b.status === 201 && b.data.vehicle.manufacture_year === null, actual: `year=${a.data.vehicle?.manufacture_year}, invalid=${b.data.vehicle?.manufacture_year}` };
  });
  await test("T46", "Risk (ML)", "Risk endpoint without a token", "401 Unauthorized", async () => {
    const r = await call("GET", `/vehicles/${v1.id}/risk`);
    return { pass: r.status === 401, actual: String(r.status) };
  });
  await test("T47", "Risk (ML)", "Owner reads the risk of their own in-window vehicle (ML service must be running)", "200, status in_window, source ml, risk in 0..1", async () => {
    const r = await call("GET", `/vehicles/${v1.id}/risk`, { token: owner1.token });
    const k = r.data.risk || {};
    return { pass: r.status === 200 && k.status === "in_window" && k.source === "ml" && k.risk >= 0 && k.risk <= 1, actual: `${r.status}, ${k.status}, source=${k.source}, risk=${k.risk}` };
  });
  await test("T48", "Risk (ML)", "Owner reads the risk of ANOTHER owner's vehicle", "403 Forbidden", async () => {
    const r = await call("GET", `/vehicles/${vChr.id}/risk`, { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T49", "Risk (ML)", "Chronically late owner is rated higher risk than a reliable owner", "risk(late) > risk(reliable); levels high vs low", async () => {
    const r = await call("GET", `/admin/risk?ids=${vChr.id},${vDil.id}`, { token: admin.token });
    const c = r.data.risks?.[vChr.id], d = r.data.risks?.[vDil.id];
    return { pass: r.status === 200 && c.risk > d.risk && c.level === "high" && d.level === "low", actual: `late ${c?.risk} (${c?.level}) vs reliable ${d?.risk} (${d?.level})` };
  });
  await test("T50", "Risk (ML)", "Vehicles outside the reminder window get a status, not a score", "not_due and expired, risk = null", async () => {
    // a vehicle whose only certificate expired 20 days ago (independent of earlier tests that renew seeded vehicles)
    const nv = await call("POST", "/vehicles", { token: admin.token, body: { reg_number: `TS 96 EX ${Math.floor(1000 + Math.random() * 9000)}`, owner_id: owner3.user.id } });
    const day = (n) => new Date(Date.now() + n * 86400000).toISOString().slice(0, 10);
    await call("POST", `/vehicles/${nv.data.vehicle.id}/puc`, { token: admin.token, body: { certificate_no: `PUCC-EXP-${Date.now()}`, issue_date: day(-200), expiry_date: day(-20) } });
    const r = await call("GET", `/admin/risk?ids=${vNotDue.id},${nv.data.vehicle.id}`, { token: admin.token });
    const a = r.data.risks?.[vNotDue.id], b = r.data.risks?.[nv.data.vehicle.id];
    return { pass: a.status === "not_due" && a.risk === null && b.status === "expired" && b.risk === null, actual: `${a?.status}, ${b?.status}` };
  });
  await test("T51", "Risk (ML)", "Fallback: with force_fallback the Phase 1 EcoScore rule answers and says so", "source = rule_based_fallback, level set, risk null", async () => {
    const r = await call("GET", `/vehicles/${v1.id}/risk?force_fallback=1`, { token: owner1.token });
    const k = r.data.risk || {};
    return { pass: r.status === 200 && k.source === "rule_based_fallback" && ["low", "medium", "high"].includes(k.level) && k.risk === null, actual: `${k.source}, level=${k.level}` };
  });
  await test("T52", "Risk (ML)", "Owner cannot use the administrator batch-risk endpoint; admin response leaks no raw features", "403 for owner; admin rows have no 'features'", async () => {
    const o = await call("GET", `/admin/risk?ids=${v1.id}`, { token: owner1.token });
    const a = await call("GET", `/admin/risk?ids=${v1.id}`, { token: admin.token });
    return { pass: o.status === 403 && a.status === 200 && a.data.risks[v1.id] && !("features" in a.data.risks[v1.id]), actual: `owner ${o.status}, admin ${a.status}` };
  });
  await test("T53", "Risk (ML)", "Reasons come from the vehicle's own history", "mentions late renewals 3 of 3 and unpaid fines", async () => {
    const r = await call("GET", `/vehicles/${vChr.id}/risk`, { token: admin.token });
    const txt = (r.data.risk?.reasons || []).join(" | ");
    return { pass: /3 of 3/.test(txt) && /unpaid fine/.test(txt), actual: txt.slice(0, 90) };
  });
  await test("T54", "Risk (ML)", "Administrator ML-status endpoint reports the model service", "available = true, model_version present", async () => {
    const r = await call("GET", "/admin/ml-status", { token: admin.token });
    return { pass: r.status === 200 && r.data.available === true && !!r.data.model_version, actual: `available=${r.data.available}, ${r.data.model_version}` };
  });

  await test("T55", "Priority", "Owner cannot open the administrator priority list", "403 Forbidden", async () => {
    const r = await call("GET", "/admin/risk/priority", { token: owner1.token });
    return { pass: r.status === 403, actual: String(r.status) };
  });
  await test("T56", "Priority", "Priority list ranks the chronically late vehicle above the reliable one (no raw features leaked)", "late vehicle earlier in list; source ml; counts present", async () => {
    const r = await call("GET", "/admin/risk/priority?limit=20", { token: admin.token });
    const list = r.data.priority || [];
    const iLate = list.findIndex((x) => x.vehicle_id === vChr.id), iOk = list.findIndex((x) => x.vehicle_id === vDil.id);
    return { pass: r.status === 200 && iLate >= 0 && iOk >= 0 && iLate < iOk && r.data.source === "ml" && r.data.counts.high >= 1 && !list.some((x) => "features" in x), actual: `late at #${iLate + 1}, reliable at #${iOk + 1}, counts=${JSON.stringify(r.data.counts)}` };
  });
  await test("T57", "Priority", "Risk-based reminder sweep reports a full summary and includes the high-risk vehicle", "summary fields present; by_level.high >= 1", async () => {
    const r = await call("POST", "/admin/notifications/send-expiry-reminders", { token: admin.token, body: {} });
    const d = r.data;
    return { pass: r.status === 200 && ["checked", "sent", "logged", "failed", "skipped_recent"].every((k) => typeof d[k] === "number") && d.by_level.high >= 1, actual: `checked=${d.checked}, high=${d.by_level?.high}, logged=${d.logged}, skipped=${d.skipped_recent}` };
  });
  await test("T58", "Priority", "Cool-down: an owner reminded a moment ago is skipped by the next sweep", "skipped_recent >= 1", async () => {
    const { query } = require("../config/db");
    await query("INSERT INTO reminders (vehicle_id, expiry_date, level) SELECT $1, MAX(expiry_date), 'high' FROM puc_records WHERE vehicle_id = $1", [vChr.id]);
    const r = await call("POST", "/admin/notifications/send-expiry-reminders", { token: admin.token, body: {} });
    return { pass: r.status === 200 && r.data.skipped_recent >= 1, actual: `skipped_recent=${r.data.skipped_recent}, checked=${r.data.checked}` };
  });

  // ================= SECURITY =================
  await test("T59", "Security", "Server does not leak the X-Powered-By header (Helmet)", "Header absent", async () => {
    const r = await call("GET", "/health", { raw: true });
    return { pass: r.headers.get("x-powered-by") === null && r.headers.get("x-content-type-options") === "nosniff", actual: `x-powered-by=${r.headers.get("x-powered-by")}, nosniff=${r.headers.get("x-content-type-options")}` };
  });
  await test("T60", "Security", "Brute-force protection: repeated failed logins get rate-limited", "429 Too Many Requests within 25 attempts", async () => {
    let got429 = 0;
    for (let i = 1; i <= 25; i++) {
      const r = await call("POST", "/auth/login", { body: { email: "admin@puctrack.in", password: "bad" + i } });
      if (r.status === 429) { got429 = i; break; }
    }
    return { pass: got429 > 0, actual: got429 ? `blocked on attempt #${got429}` : "never blocked" };
  });

  // ---- Summary ----
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n==== ${passed}/${results.length} tests passed ====`);
  fs.writeFileSync(path.join(__dirname, "results.json"), JSON.stringify({ ran_at: new Date().toISOString(), passed, total: results.length, results }, null, 2));
  process.exit(passed === results.length ? 0 : 1);
})();
