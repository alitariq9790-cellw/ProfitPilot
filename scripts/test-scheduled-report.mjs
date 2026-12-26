import assert from "node:assert/strict";
import { buildExecutiveReportHtml, isExecutiveReportDue } from "../app/lib/scheduled-report.server.ts";

const now = new Date("2026-12-25T09:00:00.000Z");
assert.equal(isExecutiveReportDue("daily", null, now), true);
assert.equal(isExecutiveReportDue("weekly", null, now), true);
assert.equal(isExecutiveReportDue("daily", new Date("2026-12-24T08:59:59.000Z"), now), true);
assert.equal(isExecutiveReportDue("daily", new Date("2026-12-24T09:00:01.000Z"), now), false);
assert.equal(isExecutiveReportDue("weekly", new Date("2026-12-18T09:00:00.000Z"), now), true);
assert.equal(isExecutiveReportDue("monthly", null, now), false);
const html = buildExecutiveReportHtml("<merchant&store>", "USD", {
  revenue: 1000, estimatedProfit: 250, margin: 25, shippingFees: 20,
  paymentFees: 10, refundRate: 0.05, snapshotDate: now,
});
assert.ok(html.includes("&lt;merchant&amp;store&gt;"));
assert.ok(html.includes("$1,000.00"));
assert.ok(html.includes("not audited accounts"));
console.log("Scheduled executive report tests passed.");
