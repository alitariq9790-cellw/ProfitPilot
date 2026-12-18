export type ProductProfitInput = {
  id: string;
  title: string;
  variantTitle?: string;
  revenue: number;
  cost: number;
  units: number;
  missingCostUnits: number;
};

/**
 * Allocates store-level shipping revenue and recorded operating costs to
 * products in proportion to net product revenue. This is an allocation model,
 * not a claim that Shopify supplies each product's actual carrier or gateway fee.
 */
export function allocateProductProfit(
  products: ProductProfitInput[],
  totals: { revenue: number; shippingRevenue: number; expenses: number },
) {
  const denominator = products.reduce((sum, product) => sum + Math.max(0, product.revenue), 0);
  return products.map((product) => {
    const share = denominator > 0 ? Math.max(0, product.revenue) / denominator : 0;
    const allocatedShippingRevenue = totals.shippingRevenue * share;
    const allocatedExpenses = totals.expenses * share;
    const netProfit = product.revenue + allocatedShippingRevenue - product.cost - allocatedExpenses;
    const complete = product.missingCostUnits === 0;
    return {
      ...product,
      profit: product.revenue - product.cost,
      margin: complete && product.revenue > 0
        ? ((product.revenue - product.cost) / product.revenue) * 100
        : null,
      allocatedShippingRevenue,
      allocatedExpenses,
      netProfit: complete ? netProfit : null,
      netMargin: complete && product.revenue + allocatedShippingRevenue > 0
        ? (netProfit / (product.revenue + allocatedShippingRevenue)) * 100
        : null,
    };
  }).sort((a, b) => b.revenue - a.revenue);
}

export function detectProfitAlerts(input: {
  products: Array<{ title: string; netProfit: number | null; netMargin: number | null }>;
  revenue: number;
  grossProductSales: number;
  refundedProductSales: number;
  revenueVariance: number;
  metaAds: Array<{ adName: string; spend: number; purchaseValue: number; currency: string }>;
}) {
  const alerts: Array<{ severity: "warning" | "critical"; title: string; detail: string }> = [];
  const lossProducts = input.products.filter((product) => product.netProfit != null && product.netProfit < 0);
  if (lossProducts.length) alerts.push({
    severity: "critical",
    title: "Products with negative allocated net profit",
    detail: `${lossProducts.length} product(s) are negative after known product costs and their allocated share of recorded store costs. Review pricing, fulfillment costs and advertising allocation.`,
  });
  const lowMarginProducts = input.products.filter((product) => product.netMargin != null && product.netMargin < 10);
  if (lowMarginProducts.length) alerts.push({
    severity: "warning",
    title: "Products with low net margins",
    detail: `${lowMarginProducts.length} product(s) have an allocated net margin below 10%.`,
  });
  const refundRate = input.grossProductSales > 0 ? input.refundedProductSales / input.grossProductSales : 0;
  if (refundRate >= 0.15) alerts.push({
    severity: "warning",
    title: "High product refund rate",
    detail: `${(refundRate * 100).toFixed(1)}% of gross product sales were refunded in this period. Review affected products and return reasons.`,
  });
  const varianceThreshold = Math.max(5, input.revenue * 0.02);
  if (Math.abs(input.revenueVariance) > varianceThreshold) alerts.push({
    severity: "warning",
    title: "Shopify revenue reconciliation difference",
    detail: `ProfitPilot's refunded-line calculation differs from Shopify's current subtotal benchmark by ${input.revenueVariance.toFixed(2)}. Compare the same date range, timezone and order edits before relying on the result.`,
  });
  const weakAds = input.metaAds.filter((ad) => ad.spend > 0 && ad.purchaseValue / ad.spend < 1);
  if (weakAds.length) alerts.push({
    severity: "warning",
    title: "Meta ads with reported ROAS below 1.0x",
    detail: `${weakAds.length} ad(s) have Meta-reported purchase value below ad spend. Meta attribution is not the same as reconciled Shopify profit; investigate before changing budgets.`,
  });
  return alerts;
}
