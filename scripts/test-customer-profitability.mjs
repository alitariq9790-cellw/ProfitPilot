import assert from "node:assert/strict";
import { summarizeCustomerCosts } from "../app/lib/customer-profitability.server.ts";

const orders = [
  { customerId: "c1", currentSubtotalPriceSet: { shopMoney: { amount: "100", currencyCode: "USD" } }, lineItems: { edges: [
    { node: { quantity: 2, currentQuantity: 2, variant: { inventoryItem: { unitCost: { amount: "20", currencyCode: "USD" } } } } },
    { node: { quantity: 1, currentQuantity: 1, variant: { inventoryItem: { unitCost: { amount: "10", currencyCode: "USD" } } } } },
  ] } },
  { customerId: "c2", currentSubtotalPriceSet: { shopMoney: { amount: "50", currencyCode: "USD" } }, lineItems: { edges: [
    { node: { quantity: 1, currentQuantity: 1, variant: { inventoryItem: { unitCost: { amount: "5", currencyCode: "EUR" } } } } },
  ] } },
  { customerId: null, currentSubtotalPriceSet: { shopMoney: { amount: "25", currencyCode: "USD" } }, lineItems: { edges: [
    { node: { quantity: 1, currentQuantity: 0, variant: { inventoryItem: { unitCost: { amount: "99", currencyCode: "USD" } } } } },
  ] } },
];
const result = summarizeCustomerCosts(orders, "USD");
assert.equal(result.merchandiseRevenue, 175);
assert.equal(result.cogs, 50);
assert.equal(result.costedUnits, 3);
assert.equal(result.totalUnits, 4);
assert.equal(result.coveredRevenue, 100);
assert.equal(result.customers.get("c1")?.cogs, 50);
assert.equal(result.customers.get("c2")?.costedUnits, 0);
assert.equal(result.customers.get("c2")?.totalUnits, 1);
assert.equal(result.customers.has(""), false);
console.log("Customer profitability tests passed");
