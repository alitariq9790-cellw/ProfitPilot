import assert from "node:assert/strict";
import {
  normalizeShippingRates,
  selectShippingRate,
  validateShippingPurchase,
  resolveShopifyFulfillmentOrder,
  validateShopifyFulfillmentResponse,
  shippingExpenseReference,
  validateShippingRefund,
  shippingRefundExpenseReference,
  classifyShippingException,
} from "../app/lib/shipping.server.ts";

const shippoRates = normalizeShippingRates("shippo", {
  object_id: "shippo-shipment-1",
  rates: [
    { object_id: "rate-slow", provider: "USPS", servicelevel: { name: "Ground Advantage" }, amount: "8.25", currency: "USD", estimated_days: 4 },
    { object_id: "rate-fast", provider: "UPS", servicelevel: { name: "2nd Day Air" }, amount: "18.40", currency: "USD", estimated_days: 2 },
    { object_id: "bad-negative", amount: "-1", currency: "USD" },
    { object_id: "bad-empty", amount: "", currency: "USD" },
    { object_id: "", amount: "2.00", currency: "USD" },
  ],
});
assert.equal(shippoRates.length, 2, "invalid and negative Shippo rates are discarded");
assert.equal(shippoRates[0].id, "rate-slow", "rates sort by total cost");
assert.equal(shippoRates[0].amount, 8.25);
assert.equal(shippoRates[0].deliveryDays, 4);

const easyPostRates = normalizeShippingRates("easypost", {
  rates: [
    { id: "rate-ep-1", carrier: "USPS", service: "Priority", rate: "6.90", currency: "USD", delivery_days: 3 },
    { id: "rate-ep-bad", carrier: "Test", service: "Invalid", rate: "NaN" },
  ],
});
assert.equal(easyPostRates.length, 1);
assert.equal(easyPostRates[0].id, "rate-ep-1");
assert.throws(() => selectShippingRate(shippoRates, "not-in-this-quote"), /does not belong/);

// End-to-end mocked workflow: quote -> select -> carrier purchase -> tracking -> Shopify fulfillment -> expense key.
const selectedRate = selectShippingRate(shippoRates, "rate-slow");
assert.equal(selectedRate.carrier, "USPS");

const purchased = validateShippingPurchase("shippo", {
  status: "SUCCESS",
  object_id: "txn-123",
  label_url: "https://carrier.example/label.pdf",
  tracking_number: "9400111899223856920001",
  tracking_url_provider: "https://carrier.example/track/9400111899223856920001",
  tracker: { id: "tracker-123", tracking_code: "9400111899223856920001" },
});
assert.equal(purchased.purchasedId, "txn-123");
assert.equal(purchased.labelUrl, "https://carrier.example/label.pdf");
assert.equal(purchased.trackingCode, "9400111899223856920001");
assert.equal(purchased.trackingUrl.includes("/track/"), true);

assert.throws(() => validateShippingPurchase("shippo", {
  status: "QUEUED", object_id: "txn-pending", label_url: "https://carrier.example/pending.pdf",
}), /not confirmed/);
for (const status of ["ERROR", "INVALID", "FAILED"]) {
  assert.throws(() => validateShippingPurchase("shippo", { status, object_id: "bad", label_url: "https://carrier.example/bad.pdf" }), /rejected/);
}
assert.throws(() => validateShippingPurchase("easypost", {
  object_state: "purchased", id: "shp-no-label",
}), /confirmed label reference/);

const easyPostPurchase = validateShippingPurchase("easypost", {
  object_state: "purchased",
  id: "shp-purchased-1",
  postage_label: { label_url: "https://carrier.example/easypost-label.pdf" },
  tracker: { tracking_code: "EZ100", public_url: "https://carrier.example/EZ100" },
});
assert.equal(easyPostPurchase.purchasedId, "shp-purchased-1");
assert.equal(easyPostPurchase.trackingCode, "EZ100");

// Shopify must expose exactly one open fulfillment order; ambiguous multi-package orders fail closed.
assert.equal(resolveShopifyFulfillmentOrder([
  { id: "fo-closed", status: "CLOSED" },
  { id: "fo-open", status: "OPEN" },
]), "fo-open");
assert.throws(() => resolveShopifyFulfillmentOrder([]), /no open fulfillment/);
assert.throws(() => resolveShopifyFulfillmentOrder([
  { id: "fo-1", status: "OPEN" }, { id: "fo-2", status: "IN_PROGRESS" },
]), /multiple open fulfillment/);

const fulfillmentId = validateShopifyFulfillmentResponse({
  data: { fulfillmentCreate: { fulfillment: { id: "gid://shopify/Fulfillment/123", status: "SUCCESS" }, userErrors: [] } },
});
assert.equal(fulfillmentId, "gid://shopify/Fulfillment/123");
assert.throws(() => validateShopifyFulfillmentResponse({
  data: { fulfillmentCreate: { fulfillment: null, userErrors: [{ message: "Already fulfilled" }] } },
}), /Already fulfilled/);

// The external reference is deterministic: the database unique key makes expense reconciliation idempotent.
const expenseRef = shippingExpenseReference("shippo", purchased.purchasedId);
assert.equal(expenseRef, "shipping-label:shippo:txn-123");
assert.equal(shippingExpenseReference("shippo", purchased.purchasedId), expenseRef);
assert.throws(() => shippingExpenseReference("", "txn"), /required/);

console.log("Shipping workflow regression tests passed: quote normalization, rate selection, purchase confirmation, tracking persistence data, Shopify fulfillment validation, and idempotent expense reference.");

assert.deepEqual(validateShippingRefund("shippo", { object_id: "rf_1", status: "QUEUED" }), { id: "rf_1", status: "queued", completed: false });
assert.deepEqual(validateShippingRefund("shippo", { object_id: "rf_2", status: "SUCCESS" }), { id: "rf_2", status: "success", completed: true });
assert.throws(() => validateShippingRefund("shippo", { object_id: "rf_3", status: "ERROR" }));
assert.deepEqual(validateShippingRefund("easypost", { id: "shp_1", refund_status: "submitted" }), { id: "shp_1", status: "submitted", completed: false });
assert.deepEqual(validateShippingRefund("easypost", { id: "shp_1", refund_status: "refunded" }), { id: "shp_1", status: "refunded", completed: true });
assert.throws(() => validateShippingRefund("easypost", { id: "shp_1", refund_status: "rejected" }));
assert.equal(shippingRefundExpenseReference("shippo", "txn_123"), "shipping-refund:shippo:txn_123");
assert.equal(classifyShippingException("failure"), "failure");
assert.equal(classifyShippingException("return_to_sender"), "return_to_sender");
assert.equal(classifyShippingException("in_transit"), null);
