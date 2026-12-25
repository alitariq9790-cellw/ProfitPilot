import assert from "node:assert/strict";
import { calculateOrderAttribution } from "../app/lib/attribution-model.server.ts";
const at = (daysAgo) => new Date(Date.UTC(2026, 0, 31) - daysAgo * 86_400_000);
const orderCreatedAt = at(0);
const touch = (daysAgo, eventName, utmSource, utmCampaign, extra = {}) => ({ occurredAt: at(daysAgo), eventName, utmSource, utmMedium: "paid", utmCampaign, referrer: null, ...extra });
const weights = { first: 40, middle: 20, last: 40 };
const result = calculateOrderAttribution({ orderRevenue: 100, orderCreatedAt, weights, touchpoints: [
  touch(20, "page_viewed", "meta", "Spring"), touch(19, "product_viewed", "meta", "Spring"),
  touch(10, "page_viewed", "google", "Brand"), touch(0, "checkout_completed", null, null),
  touch(-1, "page_viewed", "tiktok", "Future"), touch(91, "page_viewed", "email", "Too old"),
]});
assert.ok(result); assert.equal(result.touchpointCount, 3); assert.equal(result.touches.length, 2);
assert.equal(result.touches[0].campaign, "Spring"); assert.equal(result.touches[0].touchpoints, 2);
assert.equal(result.conversionDays, 20);
for (const field of ["firstTouchRevenue", "lastTouchRevenue", "linearRevenue", "weightedRevenue"]) assert.ok(Math.abs(result.touches.reduce((s, x) => s + x[field], 0) - 100) < 1e-9, field);
assert.ok(Math.abs(result.touches.reduce((s, x) => s + x.attributedOrders, 0) - 1) < 1e-9);
assert.ok(Math.abs(result.touches.reduce((s, x) => s + x.weightedOrders, 0) - 1) < 1e-9);
const one = calculateOrderAttribution({ orderRevenue: 50, orderCreatedAt, weights, touchpoints: [touch(1, "page_viewed", "klaviyo", "Welcome", { utmMedium: "email" })] });
assert.equal(one.touches[0].weightedRevenue, 50);
const two = calculateOrderAttribution({ orderRevenue: 100, orderCreatedAt, weights: { first: 100, middle: 0, last: 0 }, touchpoints: [touch(2, "page_viewed", "meta", "A"), touch(1, "page_viewed", "google", "B")] });
assert.equal(two.touches[0].weightedRevenue, 100, "first-touch weight applies to the first campaign"); assert.equal(two.touches[1].weightedRevenue, 0, "middle weight is unused in a two-campaign journey");
assert.equal(calculateOrderAttribution({ orderRevenue: 100, orderCreatedAt, weights, touchpoints: [touch(91, "page_viewed", "meta", "Expired")] }), null);
assert.equal(calculateOrderAttribution({ orderRevenue: -1, orderCreatedAt, weights, touchpoints: [touch(1, "page_viewed", "meta", "Bad")] }), null);
console.log("Attribution model regression tests passed.");
