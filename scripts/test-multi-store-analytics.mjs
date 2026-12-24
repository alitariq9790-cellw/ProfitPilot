import assert from "node:assert/strict";
import { aggregateMerchantStores } from "../app/lib/multi-store-analytics.server.ts";

const memberships = [
  { accountId: "merchant-a", shop: "alpha.myshopify.com", status: "active" },
  { accountId: "merchant-a", shop: "beta.myshopify.com", status: "active" },\n  { accountId: "merchant-a", shop: "euro.myshopify.com", status: "active" },
  { accountId: "merchant-a", shop: "paused.myshopify.com", status: "suspended" },
  { accountId: "merchant-b", shop: "private.myshopify.com", status: "active" },
];
const result = aggregateMerchantStores("merchant-a", memberships, [
  { shop: "alpha.myshopify.com", currency: "USD", revenue: 1000, profit: 250, orders: 10, adSpend: 100 },
  { shop: "beta.myshopify.com", currency: "USD", revenue: 500, profit: -20, orders: 5, adSpend: 80 },
  { shop: "beta.myshopify.com", currency: "USD", revenue: 500, profit: -20, orders: 5, adSpend: 80 },
  { shop: "paused.myshopify.com", currency: "USD", revenue: 900, profit: 400, orders: 9, adSpend: 0 },
  { shop: "private.myshopify.com", currency: "USD", revenue: 9999, profit: 9999, orders: 99, adSpend: 999 },
  { shop: "euro.myshopify.com", currency: "EUR", revenue: 200, profit: 40, orders: 2, adSpend: 20 },
]);
assert.equal(result.length, 2);
const usd = result.find((row) => row.currency === "USD");
assert.deepEqual({ stores: usd.stores.length, revenue: usd.revenue, profit: usd.profit, orders: usd.orders, adSpend: usd.adSpend },
  { stores: 2, revenue: 1500, profit: 230, orders: 15, adSpend: 180 });
const eur = result.find((row) => row.currency === "EUR");
assert.equal(eur.revenue, 200);
assert.equal(eur.storeCount, 1);
assert.throws(() => aggregateMerchantStores("", memberships, []), /Merchant account/);
console.log("Multi-store analytics regression tests passed.");
