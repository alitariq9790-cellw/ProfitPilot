/**
 * Reconciles Shopify refund records against successfully completed refund
 * transactions. A Refund object alone is not proof that money was returned.
 */
function moneyAmount(value) {
  const parsed = Number(value?.amount ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function reconcileRefunds(refunds, taxesIncluded) {
  let refundedProductSales = 0;
  let refundedShipping = 0;
  let refundDataIncomplete = false;
  const refundedByLine = new Map();
  const nonRestockedRefundQtyByLine = new Map();

  for (const refund of refunds ?? []) {
    const transactions = refund.transactions?.edges?.map((edge) => edge.node) ?? [];
    const successfulRefundAmount = transactions
      .filter((transaction) => transaction.kind === "REFUND" && transaction.status === "SUCCESS")
      .reduce((sum, transaction) => sum + moneyAmount(transaction.amountSet?.shopMoney), 0);
    const recordedRefundAmount = moneyAmount(refund.totalRefundedSet?.shopMoney);
    const isSuccessfullyProcessed = recordedRefundAmount > 0 && successfulRefundAmount + 0.01 >= recordedRefundAmount;
    if (!isSuccessfullyProcessed) refundDataIncomplete = true;
    if (refund.transactions?.pageInfo?.hasNextPage || refund.refundLineItems?.pageInfo?.hasNextPage
      || refund.refundShippingLines?.pageInfo?.hasNextPage) refundDataIncomplete = true;

    for (const edge of refund.refundLineItems?.edges ?? []) {
      const item = edge.node;
      const lineId = item.lineItem?.id;
      const quantity = Math.max(0, Number(item.quantity ?? 0));
      if (lineId && (!isSuccessfullyProcessed || String(item.restockType ?? "") === "NO_RESTOCK")) {
        nonRestockedRefundQtyByLine.set(lineId, (nonRestockedRefundQtyByLine.get(lineId) ?? 0) + quantity);
      }
      if (isSuccessfullyProcessed) {
        const lineRefund = moneyAmount(item.subtotalSet?.shopMoney);
        refundedProductSales += lineRefund;
        if (lineId) refundedByLine.set(lineId, (refundedByLine.get(lineId) ?? 0) + lineRefund);
      }
    }
    if (isSuccessfullyProcessed) {
      for (const edge of refund.refundShippingLines?.edges ?? []) {
        const shippingRefund = edge.node;
        refundedShipping += moneyAmount(shippingRefund.subtotalAmountSet?.shopMoney);
        if (taxesIncluded) refundedShipping += moneyAmount(shippingRefund.taxAmountSet?.shopMoney);
      }
    }
  }
  return { refundedProductSales, refundedShipping, refundDataIncomplete, refundedByLine, nonRestockedRefundQtyByLine };
}
