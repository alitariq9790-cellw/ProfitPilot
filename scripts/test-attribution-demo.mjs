import assert from "node:assert/strict";
import { buildAttributionDemoReport } from "../app/lib/attribution-demo.server.ts";

const report = buildAttributionDemoReport();
assert.equal(report.mode, "demo");
assert.equal(report.currency, "USD");
assert.equal(report.orderCount, 6);
assert.equal(report.touchpointCount, 12);
assert.equal(report.totalRevenue, 1195);
assert.equal(report.totalSpend, 545);
assert.ok(Math.abs(report.blendedRoas - (1195 / 545)) < 1e-10);
for (const model of Object.values(report.modelTotals)) {
  assert.ok(Math.abs(model - report.totalRevenue) < 1e-8, "each attribution model must conserve total revenue");
}
const campaignLinearTotal = report.campaigns.reduce((sum, row) => sum + row.linearRevenue, 0);
const campaignWeightedTotal = report.campaigns.reduce((sum, row) => sum + row.weightedRevenue, 0);
assert.ok(Math.abs(campaignLinearTotal - report.totalRevenue) < 1e-8);
assert.ok(Math.abs(campaignWeightedTotal - report.totalRevenue) < 1e-8);
assert.equal(report.campaigns.length, 4);
assert.ok(report.journeys.some((journey) => journey.touchCount === 3));
assert.ok(report.campaigns.every((row) => row.spend >= 0 && row.linearRoas !== null));
console.log("Attribution demo regression tests passed.");
