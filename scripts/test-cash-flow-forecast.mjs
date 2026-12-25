import assert from "node:assert/strict";
import { calculateCashFlowOutlook } from "../app/lib/cash-flow-forecast.server.ts";

const now = new Date("2026-12-25T00:00:00.000Z");
const result = calculateCashFlowOutlook({
  now, currency: "USD",
  settlements: [
    { expectedAmount: 1200, receivedAmount: 200, currency: "USD", settlementDate: new Date("2026-12-30T00:00:00.000Z"), status: "needs_review" },
    { expectedAmount: 900, receivedAmount: 900, currency: "USD", settlementDate: new Date("2026-12-28T00:00:00.000Z"), status: "matched" },
    { expectedAmount: 500, receivedAmount: 0, currency: "EUR", settlementDate: new Date("2026-12-29T00:00:00.000Z"), status: "needs_review" },
    { expectedAmount: 100, receivedAmount: 0, currency: "USD", settlementDate: new Date("2027-02-01T00:00:00.000Z"), status: "needs_review" },
  ],
  purchaseOrders: [
    { currency: "USD", status: "ordered", expectedAt: new Date("2026-12-31T00:00:00.000Z"), subtotal: 1000, freight: 100, duties: 0, otherCosts: 0,
      lines: [{ quantity: 10, receivedQuantity: 4, unitCost: 100 }] },
    { currency: "USD", status: "draft", expectedAt: new Date("2026-12-30T00:00:00.000Z"), subtotal: 500, freight: 0, duties: 0, otherCosts: 0, lines: [{ quantity: 5, receivedQuantity: 0, unitCost: 100 }] },
    { currency: "USD", status: "ordered", expectedAt: new Date("2026-12-29T00:00:00.000Z"), subtotal: 250, freight: 25, duties: 0, otherCosts: 0, lines: [] },
  ],
  expenses: [
    { amount: 300, incurredAt: new Date("2026-12-01T00:00:00.000Z") },
    { amount: 600, incurredAt: new Date("2026-12-24T00:00:00.000Z") },
    { amount: 999, incurredAt: new Date("2026-10-01T00:00:00.000Z") },
  ],
  adSpend: [{ spend: 150, spendDate: new Date("2026-12-20T00:00:00.000Z") }],
});
assert.equal(result.expectedPayouts, 1000);
assert.equal(result.supplierCommitments, 935);
assert.equal(result.projectedRecordedExpenses, 900);
assert.equal(result.projectedMarketingSpend, 150);
assert.equal(result.projectedNetMovement, -560);
assert.equal(result.scheduledPayoutCount, 1);
assert.equal(result.supplierCommitmentCount, 2);
assert.equal(result.excludesOpeningCashBalance, true);
assert.throws(() => calculateCashFlowOutlook({
  now, currency: "usd", settlements: [], purchaseOrders: [], expenses: [], adSpend: [],
}), /settings are invalid/);
console.log("Cash-flow forecast regression tests passed.");
