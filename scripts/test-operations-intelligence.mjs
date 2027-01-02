import assert from "node:assert/strict";
import { forecastInventory, reconcileCashFlow, calculateFulfillmentProfit, analyzeCustomerRetention } from "../app/lib/operations-intelligence.server.ts";

const forecast = forecastInventory({
  sku: "SKU-1", title: "Test product", currentStock: 4,
  dailySales: Array.from({ length: 14 }, (_, i) => ({ date: new Date(Date.UTC(2026, 0, i + 1)).toISOString(), units: 2 })),
  suppliers: [{ id: "s1", name: "Fast supplier", unitCost: 5, leadTimeDays: 5, minimumOrderQuantity: 10 }],
});
assert.equal(forecast.preferredSupplier?.name, "Fast supplier");
assert.ok(forecast.recommendedReorderQuantity >= 10);
assert.ok(forecast.daysUntilStockout !== null);

const cash = reconcileCashFlow([
  { channel: "Shopify", reference: "p1", expected: 100, received: 100, currency: "USD", settlementDate: "2026-01-01" },
  { channel: "Shopify", reference: "p2", expected: 50, received: 45, currency: "USD", settlementDate: "2026-01-02" },
]);
assert.equal(cash.matchedCount, 1);
assert.equal(cash.reviewCount, 1);
assert.equal(cash.totalsByCurrency[0].variance, -5);

const fulfillment = calculateFulfillmentProfit({
  revenue: 200, refunds: 20, productCost: 60, shippingRevenue: 10,
  shippingCost: 12, packagingCost: 3, fulfillmentFees: 5, paymentFees: 6,
});
assert.equal(fulfillment.contributionProfit, 104);
assert.equal(fulfillment.dataComplete, true);

const retention = analyzeCustomerRetention([
  { customerId: "a", orders: 3, revenue: 150, lastOrderDate: "2026-12-20" },
  { customerId: "b", orders: 1, revenue: 30, lastOrderDate: "2026-10-01" },
], new Date("2027-01-01T00:00:00Z"));
assert.equal(retention.repeatRate, 50);
assert.equal(retention.lapsedCount, 1);

console.log("Operational intelligence tests passed.");
