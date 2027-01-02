/**
 * Deterministic operational intelligence used as the calculation layer for
 * Vexomera. These functions never fabricate missing inputs: callers must pass
 * observed Shopify, supplier, settlement and expense data.
 */

export type DailyDemand = { date: string; units: number };
export type SupplierOption = {
  id: string;
  name: string;
  unitCost: number;
  leadTimeDays: number;
  minimumOrderQuantity?: number;
};

export function forecastInventory(input: {
  sku: string;
  title: string;
  currentStock: number;
  dailySales: DailyDemand[];
  suppliers?: SupplierOption[];
  safetyStockDays?: number;
  targetCoverDays?: number;
}) {
  const sales = [...input.dailySales]
    .filter((row) => Number.isFinite(row.units) && row.units >= 0)
    .sort((a, b) => a.date.localeCompare(b.date));
  const recent = sales.slice(-7);
  const previous = sales.slice(-14, -7);
  const recentDaily = recent.length ? recent.reduce((s, r) => s + r.units, 0) / recent.length : 0;
  const previousDaily = previous.length ? previous.reduce((s, r) => s + r.units, 0) / previous.length : recentDaily;
  const dailyDemand = sales.length ? sales.slice(-30).reduce((s, r) => s + r.units, 0) / Math.min(30, sales.length) : 0;
  const trend = previousDaily > 0 ? (recentDaily - previousDaily) / previousDaily : 0;
  const adjustedDemand = Math.max(0, dailyDemand * (1 + Math.max(-0.5, Math.min(0.5, trend * 0.5))));
  const safetyDays = Math.max(0, input.safetyStockDays ?? 7);
  const daysUntilStockout = adjustedDemand > 0 ? input.currentStock / adjustedDemand : null;
  const targetCoverDays = Math.max(0, input.targetCoverDays ?? 14);
  const rawReorder = Math.max(0, Math.ceil(adjustedDemand * (safetyDays + targetCoverDays)) - input.currentStock);
  const supplierOptions = (input.suppliers ?? [])
    .filter((s) => s.unitCost >= 0 && s.leadTimeDays >= 0)
    .map((s) => {
      const supplierReorder = Math.max(0, Math.ceil(adjustedDemand * (s.leadTimeDays + safetyDays + targetCoverDays)) - input.currentStock);
      const recommendedQuantity = supplierReorder > 0
        ? Math.max(supplierReorder, s.minimumOrderQuantity ?? 0)
        : 0;
      return {
        ...s,
        recommendedQuantity,
        estimatedPurchaseCost: recommendedQuantity * s.unitCost,
        safeBeforeStockout: daysUntilStockout === null || daysUntilStockout > s.leadTimeDays + safetyDays,
      };
    })
    .sort((a, b) => Number(b.safeBeforeStockout) - Number(a.safeBeforeStockout)
      || a.estimatedPurchaseCost - b.estimatedPurchaseCost
      || a.leadTimeDays - b.leadTimeDays);
  const preferredSupplier = supplierOptions.find((s) => s.safeBeforeStockout) ?? supplierOptions[0] ?? null;
  return {
    sku: input.sku,
    title: input.title,
    currentStock: input.currentStock,
    averageDailyDemand: Number(adjustedDemand.toFixed(2)),
    demandTrendPercent: Number((trend * 100).toFixed(1)),
    daysUntilStockout: daysUntilStockout === null ? null : Number(daysUntilStockout.toFixed(1)),
    recommendedReorderQuantity: preferredSupplier?.recommendedQuantity ?? rawReorder,
    preferredSupplier,
    supplierOptions,
    explanation: adjustedDemand <= 0
      ? "No recent unit sales were supplied; no reorder quantity is recommended."
      : rawReorder <= 0
        ? "Current stock covers the estimated lead time, safety stock and target cover."
        : preferredSupplier
          ? `Reorder ${preferredSupplier.recommendedQuantity} units from ${preferredSupplier.name}; estimate uses recent demand, supplier lead time, safety stock and minimum order quantity.`
          : `Reorder ${rawReorder} units. Add supplier lead times and costs to compare vendors and estimate purchase cost.`,
  };
}

export type SettlementInput = {
  channel: string;
  reference: string;
  expected: number;
  received: number;
  currency: string;
  settlementDate: string;
  status?: string;
};

export function reconcileCashFlow(rows: SettlementInput[], tolerance = 0.01) {
  const safe = rows.filter((r) => Number.isFinite(r.expected) && Number.isFinite(r.received));
  const items = safe.map((r) => {
    const variance = Number((r.received - r.expected).toFixed(2));
    return {
      ...r,
      variance,
      matchStatus: Math.abs(variance) <= tolerance ? "matched" : r.received === 0 ? "unpaid" : "needs_review",
    } as const;
  });
  const currencies = [...new Set(safe.map((r) => r.currency))];
  const totalsByCurrency = currencies.map((currency) => {
    const group = safe.filter((r) => r.currency === currency);
    return {
      currency,
      expected: Number(group.reduce((s, r) => s + r.expected, 0).toFixed(2)),
      received: Number(group.reduce((s, r) => s + r.received, 0).toFixed(2)),
      variance: Number(group.reduce((s, r) => s + r.received - r.expected, 0).toFixed(2)),
    };
  });
  return {
    items,
    totalsByCurrency,
    matchedCount: items.filter((r) => r.matchStatus === "matched").length,
    reviewCount: items.filter((r) => r.matchStatus !== "matched").length,
  };
}

export function calculateFulfillmentProfit(input: {
  revenue: number;
  refunds: number;
  productCost: number;
  shippingRevenue: number;
  shippingCost: number;
  packagingCost: number;
  fulfillmentFees: number;
  paymentFees: number;
}) {
  const netSales = input.revenue - input.refunds;
  const totalFulfillmentCost = input.shippingCost + input.packagingCost + input.fulfillmentFees;
  const contributionProfit = netSales + input.shippingRevenue - input.productCost
    - totalFulfillmentCost - input.paymentFees;
  const contributionMargin = netSales + input.shippingRevenue > 0
    ? contributionProfit / (netSales + input.shippingRevenue) * 100
    : null;
  return {
    netSales,
    totalFulfillmentCost,
    contributionProfit,
    contributionMargin: contributionMargin === null ? null : Number(contributionMargin.toFixed(1)),
    dataComplete: Object.values(input).every((v) => Number.isFinite(v) && v >= 0),
  };
}

export type CustomerActivity = {
  customerId: string;
  orders: number;
  revenue: number;
  lastOrderDate: string;
};

export function analyzeCustomerRetention(customers: CustomerActivity[], asOf = new Date()) {
  const valid = customers.filter((c) => c.orders > 0 && Number.isFinite(c.revenue));
  const daysSince = (date: string) => Math.max(0, Math.floor((asOf.getTime() - new Date(date).getTime()) / 86400000));
  const rows = valid.map((c) => {
    const recencyDays = daysSince(c.lastOrderDate);
    const segment = recencyDays <= 30 ? "active" : recencyDays <= 60 ? "at_risk" : "lapsed";
    return { ...c, recencyDays, segment, averageOrderValue: c.revenue / c.orders };
  });
  const total = rows.length;
  const repeat = rows.filter((c) => c.orders > 1).length;
  return {
    customers: rows,
    customerCount: total,
    repeatCustomerCount: repeat,
    repeatRate: total ? Number((repeat / total * 100).toFixed(1)) : 0,
    atRiskCount: rows.filter((c) => c.segment === "at_risk").length,
    lapsedCount: rows.filter((c) => c.segment === "lapsed").length,
    lifetimeRevenue: Number(rows.reduce((s, c) => s + c.revenue, 0).toFixed(2)),
  };
}
