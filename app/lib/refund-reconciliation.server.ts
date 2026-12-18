/**
 * Reconciles Shopify refund records against successfully completed refund
 * transactions. A Refund object alone is not proof that money was returned.
 */
function moneyAmount(value?: { amount?: string | number } | null): number {
  const parsed = Number(value?.amount ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
}

export type RefundReconciliation = {
  refundedProductSales: number;
  refundedShipping: number;
  refundDataIncomplete: boolean;
  refundedByLine: Map<string, number>;
  nonRestockedRefundQtyByLine: Map<string, number>;
};

export function reconcileRefunds(refunds: any[], taxesIncluded: boolean): RefundReconciliation {
  let refundedProductSales = 0;
  let refundedShipping = 0;
  let refundDataIncomplete = false;
  const refundedByLine = new Map<string, number>();
  const nonRestockedRefundQtyByLine = new Map<string, number>();

  for (const refund of refunds ?? []) {
    const transactions = refund.transactions?.edges?.map((edge: any) => edge.node) ?? [];
    const successfulRefundAmount = transactions
      .filter((transaction: any) => transaction.kind === "REFUND" && transaction.status === "SUCCESS")
      .reduce((sum: number, transaction: any) => sum + moneyAmount(transaction.amountSet?.shopMoney), 0);
    const recordedRefundAmount = moneyAmount(refund.totalRefundedSet?.shopMoney);
    // Shopify's Refund object may exist even when its payment transaction failed
    // or is still pending. Do not reduce revenue until the full amount succeeded.
    const isSuccessfullyProcessed = recordedRefundAmount > 0 && successfulRefundAmount + 0.01 >= recordedRefundAmount;
    if (!isSuccessfullyProcessed) refundDataIncomplete = true;

    if (
      refund.transactions?.pageInfo?.hasNextPage ||
      refund.refundLineItems?.pageInfo?.hasNextPage ||
      refund.refundShippingLines?.pageInfo?.hasNextPage
    ) refundDataIncomplete = true;

    for (const edge of refund.refundLineItems?.edges ?? []) {
      const item = edge.node;
      const lineId = item.lineItem?.id;
      const quantity = Math.max(0, Number(item.quantity ?? 0));
      if (lineId && (!isSuccessfullyProcessed || String(item.restockType ?? "") === "NO_RESTOCK")) {
        // CurrentQuantity excludes refunded units. Add these back to COGS when
        // the item was not restocked, or when the refund payment is unconfirmed.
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
