import assert from "node:assert/strict";
import { fitBayesianRidge, solve } from "../app/lib/mmm.server.ts";

const rows = [];
const target = [];
for (let day = 0; day < 240; day++) {
  const spendA = 20 + (day * 17 % 83);
  const spendB = 10 + (day * 29 % 71);
  const weeklyNoise = Math.sin(day * 2 * Math.PI / 7) * 1.5;
  rows.push([1, spendA, spendB, 0]);
  target.push(120 + 3.5 * spendA + 0.8 * spendB + weeklyNoise);
}
const knownEffects = fitBayesianRidge(rows, target, 0.001);
assert.ok(knownEffects, "known-effect synthetic model should fit");
assert.ok(Math.abs(knownEffects.beta[1] - 3.5) < 0.08, "known channel A coefficient should be recovered");
assert.ok(Math.abs(knownEffects.beta[2] - 0.8) < 0.08, "known channel B coefficient should be recovered");
assert.ok(Math.abs(knownEffects.beta[3]) < 1e-8, "zero-spend channel should not acquire a contribution");
assert.ok(knownEffects.r2 > 0.99, "synthetic known-effect fit should explain the generated signal");
assert.ok(knownEffects.betaScale.every(Number.isFinite), "posterior coefficient scales should be finite");

// Highly correlated spend channels must remain numerically solvable, while callers
// still surface VIF/correlation warnings rather than treating split contributions as causal.
const correlatedRows = [];
const correlatedTarget = [];
for (let day = 0; day < 240; day++) {
  const base = 15 + (day * 19 % 91);
  const slightDifference = (day % 5) - 2;
  correlatedRows.push([1, base, base + slightDifference]);
  correlatedTarget.push(80 + 2.2 * base + Math.cos(day / 4));
}
const correlatedFit = fitBayesianRidge(correlatedRows, correlatedTarget, 8);
assert.ok(correlatedFit, "correlated channel model should remain numerically fit-able");
assert.ok(correlatedFit.beta.every(Number.isFinite), "correlated fit coefficients should be finite");

// Invalid inputs and singular unregularized systems must fail closed.
assert.equal(fitBayesianRidge([[1, 2]], [3]), null, "insufficient observations should be rejected");
assert.equal(fitBayesianRidge([[1, Number.NaN], ...rows.slice(1)], target), null, "non-finite feature values should be rejected");
assert.equal(solve([[1, 2], [2, 4]], [3, 6]), null, "singular linear systems should be rejected");

console.log("MMM synthetic regression tests passed: known effects, zero-spend channel, correlated spend, and invalid inputs.");
