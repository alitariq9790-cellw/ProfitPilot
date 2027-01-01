import assert from "node:assert/strict";
import { calculateSupplierReorderPlan } from "../app/lib/reorder-planning.server.ts";

const standard = calculateSupplierReorderPlan({
  forecastDaily: 2,
  demandVolatility: 0,
  availableStock: 20,
  leadTimeDays: 10,
  targetCoverDays: 20,
  minimumOrderQuantity: 1,
  orderMultiple: 1,
});
assert.equal(standard.reorderPoint, 20);
assert.equal(standard.targetStock, 60);
assert.equal(standard.rawReorderQuantity, 40);
assert.equal(standard.suggestedReorder, 40);

const supplierMinimum = calculateSupplierReorderPlan({
  forecastDaily: 1,
  demandVolatility: 0,
  availableStock: 0,
  leadTimeDays: 5,
  targetCoverDays: 10,
  minimumOrderQuantity: 24,
  orderMultiple: 6,
});
assert.equal(supplierMinimum.rawReorderQuantity, 15);
assert.equal(supplierMinimum.suggestedReorder, 24);

const supplierMultiple = calculateSupplierReorderPlan({
  forecastDaily: 1,
  demandVolatility: 0,
  availableStock: 0,
  leadTimeDays: 5,
  targetCoverDays: 10,
  minimumOrderQuantity: 1,
  orderMultiple: 8,
});
assert.equal(supplierMultiple.rawReorderQuantity, 15);
assert.equal(supplierMultiple.suggestedReorder, 16);

const noReorder = calculateSupplierReorderPlan({
  forecastDaily: 0.1,
  demandVolatility: 0,
  availableStock: 100,
  leadTimeDays: 5,
  targetCoverDays: 10,
  minimumOrderQuantity: 50,
  orderMultiple: 12,
});
assert.equal(noReorder.suggestedReorder, 0);

const longerLeadTime = calculateSupplierReorderPlan({
  forecastDaily: 2,
  demandVolatility: 1,
  availableStock: 0,
  leadTimeDays: 30,
  targetCoverDays: 20,
});
assert.ok(longerLeadTime.reorderPoint > standard.reorderPoint);
assert.ok(longerLeadTime.safetyStock > 0);

const bounded = calculateSupplierReorderPlan({
  forecastDaily: 1,
  demandVolatility: 0,
  availableStock: 0,
  leadTimeDays: 999,
  targetCoverDays: -10,
  minimumOrderQuantity: 0,
  orderMultiple: 0,
});
assert.equal(bounded.leadTimeDays, 180);
assert.equal(bounded.targetCoverDays, 1);
assert.equal(bounded.minimumOrderQuantity, 1);
assert.equal(bounded.orderMultiple, 1);

process.stdout.write("Supplier reorder planning tests passed (6 cases).\n");
