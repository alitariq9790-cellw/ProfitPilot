export type CashFlowSettlement = {
  expectedAmount: number; receivedAmount: number; currency: string;
  settlementDate: Date; status: string;
};
export type CashFlowPurchaseOrder = {
  currency: string; status: string; expectedAt: Date | null;
  subtotal: number; freight: number; duties: number; otherCosts: number;
  lines: Array<{ quantity: number; receivedQuantity: number; unitCost: number }>;
};
export type CashFlowExpense = { amount: number; incurredAt: Date };
export type CashFlowInput = {
  now: Date; currency: string; horizonDays?: number;
  settlements: CashFlowSettlement[];
  purchaseOrders: CashFlowPurchaseOrder[];
  expenses: CashFlowExpense[];
  adSpend: Array<{ spend: number; spendDate: Date }>;
};

export function calculateCashFlowOutlook(input: CashFlowInput) {
  const horizonDays = input.horizonDays ?? 30;
  const invalid = !Number.isFinite(input.now.getTime()) ||
    !/^[A-Z]{3}$/.test(input.currency) ||
    !Number.isInteger(horizonDays) || horizonDays < 1 || horizonDays > 90;
  if (invalid) throw new Error("Cash-flow forecast settings are invalid.");
  const start = input.now.getTime();
  const end = start + horizonDays * 86400000;
  const due = (date: Date | null) => date instanceof Date &&
    Number.isFinite(date.getTime()) && date.getTime() >= start && date.getTime() < end;
  const validAmount = (value: number) => Number.isFinite(value) && value >= 0;

  const payoutRows = input.settlements.filter((row) =>
    row.currency === input.currency && due(row.settlementDate) &&
    row.status !== "matched" && validAmount(row.expectedAmount) &&
    validAmount(row.receivedAmount));
  const expectedPayouts = payoutRows.reduce((sum, row) =>
    sum + Math.max(0, row.expectedAmount - row.receivedAmount), 0);

  const purchaseOrderRows = input.purchaseOrders.filter((row) =>
    row.currency === input.currency && due(row.expectedAt) &&
    ["ordered", "partially_received"].includes(row.status) &&
    [row.subtotal, row.freight, row.duties, row.otherCosts].every(validAmount));
  const supplierCommitments = purchaseOrderRows.reduce((sum, order) => {
    const lineTotal = order.lines.reduce((lineSum, line) => {
      if (!Number.isInteger(line.quantity) || line.quantity < 0 ||
          !Number.isInteger(line.receivedQuantity) || line.receivedQuantity < 0 ||
          line.receivedQuantity > line.quantity || !validAmount(line.unitCost)) return lineSum;
      return lineSum + (line.quantity - line.receivedQuantity) * line.unitCost;
    }, 0);
    const outstandingItems = order.lines.length === 0
      ? order.subtotal
      : lineTotal;
    const ratio = order.subtotal > 0
      ? Math.min(1, outstandingItems / order.subtotal)
      : (outstandingItems > 0 ? 1 : 0);
    return sum + outstandingItems + (order.freight + order.duties + order.otherCosts) * ratio;
  }, 0);

  const expenseRows = input.expenses.filter((row) =>
    row.incurredAt instanceof Date && Number.isFinite(row.incurredAt.getTime()) &&
    row.incurredAt.getTime() < start &&
    row.incurredAt.getTime() >= start - 30 * 86400000 && validAmount(row.amount));
  const trailingExpenses = expenseRows.reduce((sum, row) => sum + row.amount, 0);
  const projectedRecordedExpenses = trailingExpenses / 30 * horizonDays;

  const adRows = input.adSpend.filter((row) =>
    row.spendDate instanceof Date && Number.isFinite(row.spendDate.getTime()) &&
    row.spendDate.getTime() < start && row.spendDate.getTime() >= start - 30 * 86400000 &&
    validAmount(row.spend));
  const projectedMarketingSpend = adRows.reduce((sum, row) => sum + row.spend, 0) / 30 * horizonDays;

  return {
    currency: input.currency, horizonDays,
    expectedPayouts, supplierCommitments, projectedRecordedExpenses,
    projectedMarketingSpend,
    projectedNetMovement: expectedPayouts - supplierCommitments - projectedRecordedExpenses,
    scheduledPayoutCount: payoutRows.length,
    supplierCommitmentCount: purchaseOrderRows.length,
    recordedExpenseDays: new Set(expenseRows.map((row) => row.incurredAt.toISOString().slice(0, 10))).size,
    marketingSpendDays: new Set(adRows.map((row) => row.spendDate.toISOString().slice(0, 10))).size,
    excludesOpeningCashBalance: true as const,
    marketingSpendExcludedFromNetMovementToAvoidPossibleDoubleCounting: true as const,
  };
}
