import assert from "node:assert/strict";
import { recalculateGeoSnapshot } from "../app/lib/geo-snapshot.server.ts";

const orders = [];
for (let day = 0; day < 28; day++) {
  const date = new Date("2026-01-01T00:00:00.000Z");
  date.setUTCDate(date.getUTCDate() + day);
  const key = date.toISOString().slice(0, 10);
  for (const region of ["US-CA", "US-NY"]) {
    const pre = day < 14;
    orders.push({ date: key, region, revenue: pre ? 100 : 120 });
  }
  for (const region of ["US-TX", "US-FL"]) {
    const pre = day < 14;
    orders.push({ date: key, region, revenue: pre ? 80 : 90 });
  }
}
const result = recalculateGeoSnapshot({
  orders, treatment: ["US-CA", "US-NY"], control: ["US-TX", "US-FL"],
  preStart: "2026-01-01", postStart: "2026-01-15", postEnd: "2026-01-28", preDays: 14,
});
assert.equal(result.available, true);
assert.equal(result.treatmentPre, 100);
assert.equal(result.treatmentPost, 120);
assert.equal(result.controlPre, 80);
assert.equal(result.controlPost, 90);
assert.equal(result.liftPerRegionDay, 10);
assert.equal(result.incrementalRevenue, 280);
assert.equal(result.postDays, 14);
assert.equal(result.source, undefined, "source provenance belongs to the persisted row, not client input");
assert.throws(() => recalculateGeoSnapshot({
  orders, treatment: ["US-CA", "US-TX"], control: ["US-TX", "US-FL"],
  preStart: "2026-01-01", postStart: "2026-01-15", postEnd: "2026-01-28", preDays: 14,
}), /Invalid geo experiment inputs/);
assert.throws(() => recalculateGeoSnapshot({
  orders: [...orders, { date: "2026-02-30", region: "US-CA", revenue: 10 }],
  treatment: ["US-CA", "US-NY"], control: ["US-TX", "US-FL"],
  preStart: "2026-01-01", postStart: "2026-01-15", postEnd: "2026-01-28", preDays: 14,
}), /Invalid geo experiment inputs/);
assert.throws(() => recalculateGeoSnapshot({
  orders: [...orders, { date: "2026-01-01", region: "US-CA", revenue: -1 }],
  treatment: ["US-CA", "US-NY"], control: ["US-TX", "US-FL"],
  preStart: "2026-01-01", postStart: "2026-01-15", postEnd: "2026-01-28", preDays: 14,
}), /Invalid geo experiment inputs/);
console.log("Geo snapshot server-recalculation regression tests passed.");
