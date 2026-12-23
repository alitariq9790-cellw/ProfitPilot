import assert from "node:assert/strict";
import { evaluateGeoIncrementality } from "../app/lib/incrementality.server.ts";

const observations = [];
for (let pair = 0; pair < 12; pair++) {
  const noise = (pair % 3) - 1;
  observations.push({
    pairId: `pair-${pair}`, geoId: `t-${pair}`, treatment: "treatment",
    preDailyRevenue: Array(28).fill(100 + noise),
    postDailyRevenue: Array(28).fill(115 + noise),
  });
  observations.push({
    pairId: `pair-${pair}`, geoId: `c-${pair}`, treatment: "control",
    preDailyRevenue: Array(28).fill(80 + noise),
    postDailyRevenue: Array(28).fill(85 + noise),
  });
}
const result = evaluateGeoIncrementality(observations);
assert.equal(result.status, "estimate_only");
assert.equal(result.matchedPairs, 12);
assert.ok(Math.abs(result.estimate - 10) < 1e-9, "DiD should remove the shared control trend");
assert.ok(Math.abs(result.liftPercent - 10) < 1e-9, "lift should use treatment pre-period daily revenue");
assert.ok(result.confidenceInterval95[0] <= result.estimate && result.confidenceInterval95[1] >= result.estimate);
assert.ok(result.pValue >= 0 && result.pValue <= 1);
assert.equal(result.preTrendStatus, "no_obvious_drift", "flat pre-periods should pass the placebo screen");
assert.ok(Math.abs(result.placeboEstimate) < 1e-9, "flat pre-periods should have a zero placebo effect");

const preTrendDrift = structuredClone(observations);
for (const item of preTrendDrift) {
  if (item.treatment === "treatment") {
    item.preDailyRevenue = [...Array(14).fill(90), ...Array(14).fill(110)];
  }
}
const driftResult = evaluateGeoIncrementality(preTrendDrift);
assert.equal(driftResult.preTrendStatus, "warning", "large pre-treatment placebo effects should raise a warning");

assert.equal(evaluateGeoIncrementality(observations.slice(0, 12)).status, "insufficient_data", "too few complete geo pairs must not produce a decision");
const missingDays = structuredClone(observations);
missingDays[0].preDailyRevenue = [100];
assert.equal(evaluateGeoIncrementality(missingDays).status, "invalid_data", "short pre-period must be rejected");
const negativeRevenue = structuredClone(observations);
negativeRevenue[0].postDailyRevenue[0] = -1;
assert.equal(evaluateGeoIncrementality(negativeRevenue).status, "invalid_data", "negative revenue must be rejected");
const duplicateGeo = structuredClone(observations);
duplicateGeo[1].geoId = duplicateGeo[0].geoId;
assert.equal(evaluateGeoIncrementality(duplicateGeo).matchedPairs, 11, "duplicate geos must not form a matched pair");
const zeroBase = structuredClone(observations).map((item) => item.treatment === "treatment"
  ? { ...item, preDailyRevenue: Array(28).fill(0) }
  : item);
assert.equal(evaluateGeoIncrementality(zeroBase).status, "insufficient_data", "zero treatment baseline cannot yield percentage lift");

console.log("Geo incrementality regression tests passed.");
