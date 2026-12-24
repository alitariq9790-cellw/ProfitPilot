import assert from "node:assert/strict";
import { analyzeCreativePerformance } from "../app/lib/creative-intelligence.server.ts";
const rows = [];
for (let creative = 1; creative <= 4; creative++) {
  for (let day = 0; day < 14; day++) {
    const recent = day >= 7;
    const spend = 100;
    const impressions = 5000;
    const ctr = creative === 1 && recent ? 0.006 : 0.012;
    const clicks = Math.round(impressions * ctr);
    const purchases = creative === 1 && recent ? 3 : 8;
    rows.push({ externalAccountId: "act_1", currency: "USD", adId: "ad_" + creative, adName: "Creative " + creative,
      spendDate: new Date(Date.UTC(2026, 0, 1 + day)), spend, impressions, clicks, purchases,
      purchaseValue: purchases * (creative === 1 ? 20 : 35), frequency: creative === 1 && recent ? 3 : 1.5 });
  }
}
const result = analyzeCreativePerformance(rows);
assert.equal(result.benchmarks[0].eligibleCreatives, 4);
assert.equal(result.comparisons.length, 4);
assert.ok(result.fatigue.some((item) => item.adId === "ad_1"));
assert.equal(analyzeCreativePerformance(rows.filter((r) => r.externalAccountId === "act_2")).benchmark.eligibleCreatives, 0);
assert.equal(analyzeCreativePerformance(rows, { minImpressions: 100000 }).comparisons[0].label, "Insufficient benchmark sample");
const currencies = analyzeCreativePerformance([...rows, ...rows.map((r) => ({ ...r, currency: "EUR" }))]);
assert.equal(currencies.comparisons.length, 8);
console.log("Creative intelligence regression tests passed.");
