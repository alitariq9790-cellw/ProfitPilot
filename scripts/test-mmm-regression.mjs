import assert from "node:assert/strict";
import { buildDailyRevenueSeries, detectDailySpikes, evaluateMmmDecisionReadiness, mergeDailySpend, validateCurrentOrderRevenue, fitBayesianRidge, solve, transformSpendWithAdstock } from "../app/lib/mmm.server.ts";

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


// End-to-end synthetic pipeline: train on the first 80%, score the untouched
// final 20%, compare with a training-only mean baseline, then apply the decision gate.
const pipelineRows = [];
const pipelineTarget = [];
for (let day = 0; day < 250; day++) {
  const channelA = 12 + (day * 23 % 79);
  const channelB = 8 + (day * 31 % 61);
  pipelineRows.push([1, channelA, channelB]);
  pipelineTarget.push(90 + 2.8 * channelA + 1.1 * channelB + 2 * Math.sin(day * 2 * Math.PI / 7));
}
const split = 200;
const pipelineFit = fitBayesianRidge(pipelineRows.slice(0, split), pipelineTarget.slice(0, split), 0.001);
assert.ok(pipelineFit, "end-to-end training fit should succeed");
const holdoutPredictions = pipelineRows.slice(split).map((row) => row.reduce((sum, value, index) => sum + value * pipelineFit.beta[index], 0));
const holdoutActual = pipelineTarget.slice(split);
const wape = holdoutActual.reduce((sum, value, index) => sum + Math.abs(value - holdoutPredictions[index]), 0) /
  holdoutActual.reduce((sum, value) => sum + Math.abs(value), 0) * 100;
const trainingMean = pipelineTarget.slice(0, split).reduce((sum, value) => sum + value, 0) / split;
const meanWape = holdoutActual.reduce((sum, value) => sum + Math.abs(value - trainingMean), 0) /
  holdoutActual.reduce((sum, value) => sum + Math.abs(value), 0) * 100;
assert.ok(wape < meanWape, "MMM should outperform the training-only mean on stable synthetic holdout data");
const readiness = evaluateMmmDecisionReadiness({
  modelAvailable: true,
  mmmBeatsBaseline: true,
  baselineImprovementPercent: (meanWape - wape) / meanWape * 100,
  holdoutWape: wape,
  holdoutCoverage: 95,
  residualLagOne: 0.05,
  residualLagSeven: 0.05,
  residualBiasPercent: 0.5,
  unstableRankingCount: 0,
  bootstrapUncertainCount: 0,
  unstablePriorCount: 0,
  highCorrelationCount: 0,
  severeVifCount: 0,
  adstockValidationFolds: 3,
  adstockValidationWape: wape,
});
assert.equal(readiness.decisionReady, true, "reliable synthetic MMM should pass the decision gate");
const rejected = evaluateMmmDecisionReadiness({
  modelAvailable: true,
  mmmBeatsBaseline: false,
  baselineImprovementPercent: -8,
  holdoutWape: 61,
  holdoutCoverage: 72,
  residualLagOne: 0.42,
  residualLagSeven: 0.31,
  residualBiasPercent: 14,
  unstableRankingCount: 2,
  bootstrapUncertainCount: 1,
  unstablePriorCount: 1,
  highCorrelationCount: 1,
  severeVifCount: 1,
  adstockValidationFolds: 1,
  adstockValidationWape: null,
});
assert.equal(rejected.decisionReady, false, "unreliable synthetic MMM must fail the decision gate");
assert.ok(rejected.reasons.length >= 10, "failed gate should explain multiple reliability failures");
const missingDiagnostics = evaluateMmmDecisionReadiness({
  modelAvailable: true,
  mmmBeatsBaseline: true,
  baselineImprovementPercent: null,
  holdoutWape: 12,
  holdoutCoverage: 93,
  residualLagOne: null,
  residualLagSeven: null,
  residualBiasPercent: null,
  unstableRankingCount: 0,
  bootstrapUncertainCount: 0,
  unstablePriorCount: 0,
  highCorrelationCount: 0,
  severeVifCount: 0,
  adstockValidationFolds: 3,
  adstockValidationWape: 12,
});
assert.equal(missingDiagnostics.decisionReady, false, "missing residual and baseline diagnostics must block budget decisions");
assert.ok(missingDiagnostics.reasons.some((reason) => reason.includes("One-day residual autocorrelation is missing")));
assert.ok(missingDiagnostics.reasons.some((reason) => reason.includes("Weekly residual autocorrelation is missing")));
assert.ok(missingDiagnostics.reasons.some((reason) => reason.includes("Mean holdout bias is missing")));


const cleanDiagnostics = {
  modelAvailable: true,
  mmmBeatsBaseline: true,
  baselineImprovementPercent: 12,
  holdoutWape: 18,
  holdoutCoverage: 94,
  residualLagOne: 0.05,
  residualLagSeven: 0.04,
  residualBiasPercent: 1,
  unstableRankingCount: 0,
  bootstrapUncertainCount: 0,
  unstablePriorCount: 0,
  highCorrelationCount: 0,
  severeVifCount: 0,
  adstockValidationFolds: 3,
  adstockValidationWape: 18,
};
assert.equal(evaluateMmmDecisionReadiness(cleanDiagnostics).decisionReady, true,
  "clean validated diagnostics should remain eligible");
assert.equal(evaluateMmmDecisionReadiness({ ...cleanDiagnostics, dataQualityWarningCount: 1 }).decisionReady, false,
  "unreviewed revenue or spend anomalies must block budget recommendations");
assert.equal(evaluateMmmDecisionReadiness({ ...cleanDiagnostics, unstableRankingCount: Number.NaN }).decisionReady, false,
  "invalid stability diagnostic counts must fail closed");
assert.equal(evaluateMmmDecisionReadiness({ ...cleanDiagnostics, adstockValidationFolds: Number.NaN }).decisionReady, false,
  "invalid adstock validation fold counts must fail closed");

console.log("MMM end-to-end tests passed: training/holdout separation, baseline comparison, and decision-readiness gates.");


// Production daily-series and adstock helpers: aggregate duplicate order dates,
// fill missing dates with zero, ignore out-of-window orders, and reject invalid input.
const dailySeries = buildDailyRevenueSeries(
  ["2026-01-01", "2026-01-02", "2026-01-03", "2026-01-04"],
  [
    { date: "2026-01-01", revenue: 100 },
    { date: "2026-01-01", revenue: -20 }, // net adjustment/refund representation
    { date: "2026-01-03", revenue: 55 },
    { date: "2025-12-31", revenue: 999 }, // outside selected window
  ],
);
assert.deepEqual(dailySeries, [80, 0, 55, 0], "daily series should aggregate, retain net adjustments, and zero-fill missing dates");
assert.equal(buildDailyRevenueSeries(["2026-01-01"], [{ date: "bad-date", revenue: 1 }]), null, "invalid order dates should fail closed");
assert.equal(buildDailyRevenueSeries(["2026-01-01"], [{ date: "2026-01-01", revenue: Number.NaN }]), null, "invalid revenue should fail closed");

const adstock = transformSpendWithAdstock([10, 0, 0, 20, 0], 0.5, 4);
assert.ok(adstock && adstock.length === 5, "adstock should preserve every calendar day");
assert.ok(adstock[1] > 0 && adstock[2] > 0, "adstock should carry prior spend into subsequent days");
assert.ok(adstock[3] > adstock[2], "new spend should increase transformed exposure");
assert.equal(transformSpendWithAdstock([10, -1, 2], 0.5, 2), null, "negative spend should be rejected");
assert.equal(transformSpendWithAdstock([10, 2], 1, 2), null, "non-decaying unit persistence should be rejected");
assert.equal(transformSpendWithAdstock([10, 2], 0.5, 3), null, "scale window beyond series should be rejected");


// Abrupt changes are flagged for review, not silently removed: promotions and
// campaign launches can be genuine effects, while imports can also create spikes.
const spikeDates = Array.from({ length: 35 }, (_, index) => { const date = new Date(Date.UTC(2026, 2, 1 + index)); return date.toISOString().slice(0, 10); });
const stableThenBurst = Array(34).fill(100).concat([650]);
const detectedSpikes = detectDailySpikes(spikeDates, stableThenBurst);
assert.equal(detectedSpikes.length, 1, "a large one-day revenue/spend burst should be flagged");
assert.equal(detectedSpikes[0].date, spikeDates[34], "spike diagnostic should identify the exact date");
assert.equal(detectedSpikes[0].baseline, 100, "spike diagnostic should use prior-window median baseline");
assert.equal(detectDailySpikes(spikeDates, Array(35).fill(100)).length, 0, "stable series should not create spike warnings");
assert.equal(detectDailySpikes(spikeDates, Array(35).fill(-1)).length, 0, "invalid negative series should fail closed without spikes");

assert.equal(validateCurrentOrderRevenue(100), 100, "Shopify current total is already net of refunds and must not be reduced twice");
assert.equal(validateCurrentOrderRevenue(0), 0, "fully refunded orders should contribute zero current revenue");
assert.equal(validateCurrentOrderRevenue(-1), null, "negative current totals should be rejected");
assert.equal(validateCurrentOrderRevenue(Number.NaN), null, "invalid current totals should be rejected");


const mergedSpend = mergeDailySpend(
  [
    { date: "2026-01-01", channel: "Meta", amount: 40 },
    { date: "2026-01-01", channel: "Meta", amount: 10 },
    { date: "2026-01-02", channel: "Google", amount: 25 },
  ],
  [
    { date: "2026-01-01", channel: "Meta", amount: 999 },
    { date: "2026-01-01", channel: "Google", amount: 12 },
    { date: "2026-01-03", channel: "Meta", amount: -1 },
    { date: "bad-date", channel: "Meta", amount: 3 },
    { date: "2026-99-99", channel: "Meta", amount: 3 },
  ],
);
assert.equal(mergedSpend.points.find((point) => point.date === "2026-01-01" && point.channel === "Meta")?.amount, 50, "provider rows should aggregate and override same-key manual spend");
assert.equal(mergedSpend.points.find((point) => point.date === "2026-01-01" && point.channel === "Google")?.amount, 12, "manual spend should fill channels without provider data");
assert.equal(mergedSpend.manualRowsOverridden, 1, "provider precedence should be reported");
assert.equal(mergedSpend.invalidRows, 3, "negative amounts and malformed calendar dates should be rejected");
