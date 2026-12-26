import assert from "node:assert/strict";
import { calculateReorderPlan } from "../app/lib/inventory-intelligence.server.ts";

const plan = calculateReorderPlan({
  forecastDailyDemand: 10,
  dailyDemandStd: 3,
  leadTimeDays: 20,
  available: 100,
  incoming: 50,
});
assert.equal(plan.safetyStock, 23);
assert.equal(plan.reorderPoint, 223);
assert.equal(plan.orderUpToLevel, 363);
assert.equal(plan.inventoryPosition, 150);
assert.equal(plan.suggestedReorder, 213);

const covered = calculateReorderPlan({
  forecastDailyDemand: 2,
  dailyDemandStd: 0,
  leadTimeDays: 5,
  available: 100,
  incoming: 20,
});
assert.equal(covered.safetyStock, 0);
assert.equal(covered.suggestedReorder, 0);

const noDemand = calculateReorderPlan({
  forecastDailyDemand: 0,
  dailyDemandStd: 0,
  leadTimeDays: 30,
  available: 0,
  incoming: 0,
});
assert.equal(noDemand.suggestedReorder, null);

assert.throws(() => calculateReorderPlan({
  forecastDailyDemand: -1,
  dailyDemandStd: 2,
  leadTimeDays: 10,
  available: 4,
  incoming: 0,
}), /Invalid inventory reorder inputs/);
assert.throws(() => calculateReorderPlan({
  forecastDailyDemand: 1,
  dailyDemandStd: 1,
  leadTimeDays: 0,
  available: 4,
  incoming: 0,
}), /Invalid inventory reorder inputs/);

console.log("Inventory reorder intelligence regression tests passed.");
