/** Unit tests for the risk-based reminder policy (pure functions, no server or database needed). Run: npm run test:unit */
const assert = require("assert");
const { decide, coolDownPassed } = require("../utils/reminderPolicy");

const cases = [
  ["high risk is reminded 45 days before expiry", decide({ status: "in_window", level: "high", days_to_expiry: 45 }).remind, true],
  ["high risk is NOT reminded 46 days before expiry", decide({ status: "in_window", level: "high", days_to_expiry: 46 }).remind, false],
  ["medium risk is reminded at 30 days", decide({ status: "in_window", level: "medium", days_to_expiry: 30 }).remind, true],
  ["medium risk is NOT reminded at 31 days", decide({ status: "in_window", level: "medium", days_to_expiry: 31 }).remind, false],
  ["low risk keeps the Phase 1 rule: reminded at 14 days", decide({ status: "in_window", level: "low", days_to_expiry: 14 }).remind, true],
  ["low risk is NOT reminded at 15 days", decide({ status: "in_window", level: "low", days_to_expiry: 15 }).remind, false],
  ["expired 90 days ago is still chased", decide({ status: "expired", days_to_expiry: -90 }).remind, true],
  ["expired 91 days ago is dropped", decide({ status: "expired", days_to_expiry: -91 }).remind, false],
  ["not-due vehicles are never reminded", decide({ status: "not_due", days_to_expiry: 100 }).remind, false],
  ["no previous reminder -> cool-down passed", coolDownPassed("high", null), true],
  ["high: 2.9 days after last reminder -> still cooling down", coolDownPassed("high", new Date(Date.now() - 2.9 * 86400000)), false],
  ["high: 3.1 days after last reminder -> allowed", coolDownPassed("high", new Date(Date.now() - 3.1 * 86400000)), true],
  ["low: 6 days after last reminder -> still cooling down", coolDownPassed("low", new Date(Date.now() - 6 * 86400000)), false],
  ["low: 7.1 days after last reminder -> allowed", coolDownPassed("low", new Date(Date.now() - 7.1 * 86400000)), true],
];
let failed = 0;
for (const [name, actual, expected] of cases) {
  try { assert.strictEqual(actual, expected); console.log("PASS ", name); } catch (e) { failed++; console.log("FAIL ", name, "-> got", actual); }
}
console.log(`\n==== ${cases.length - failed}/${cases.length} unit tests passed ====`);
process.exit(failed ? 1 : 0);
