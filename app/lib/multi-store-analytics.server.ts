export type StoreMetricInput = {
  shop: string;
  currency: string;
  revenue: number;
  profit: number;
  orders: number;
  adSpend: number;
};

export type CurrencyStoreSummary = {
  currency: string;
  storeCount: number;
  stores: Array<{ shop: string; revenue: number; profit: number; orders: number; adSpend: number }>;
  revenue: number;
  profit: number;
  orders: number;
  adSpend: number;
};

function finiteNonNegative(value: number): number {
  return Number.isFinite(value) && value >= 0 ? value : 0;
}

/**
 * Combines only stores explicitly belonging to the requested account.
 * Results remain separated by currency; no implicit FX conversion occurs.
 */
export function aggregateMerchantStores(
  accountId: string,
  memberships: Array<{ accountId: string; shop: string; status: string }>,
  metrics: StoreMetricInput[],
): CurrencyStoreSummary[] {
  if (!accountId.trim()) throw new Error("Merchant account is required.");
  const allowed = new Set(
    memberships
      .filter((membership) => membership.accountId === accountId && membership.status === "active")
      .map((membership) => membership.shop.toLowerCase()),
  );
  const grouped = new Map<string, CurrencyStoreSummary>();
  const seen = new Set<string>();

  for (const metric of metrics) {
    const shop = metric.shop.trim().toLowerCase();
    const currency = metric.currency.trim().toUpperCase();
    if (!shop || !allowed.has(shop) || !/^[A-Z]{3}$/.test(currency) || seen.has(shop)) continue;
    seen.add(shop);
    const store = {
      shop,
      revenue: finiteNonNegative(metric.revenue),
      profit: Number.isFinite(metric.profit) ? metric.profit : 0,
      orders: Math.floor(finiteNonNegative(metric.orders)),
      adSpend: finiteNonNegative(metric.adSpend),
    };
    const summary = grouped.get(currency) ?? {
      currency, storeCount: 0, stores: [], revenue: 0, profit: 0, orders: 0, adSpend: 0,
    };
    summary.storeCount += 1;
    summary.stores.push(store);
    summary.revenue += store.revenue;
    summary.profit += store.profit;
    summary.orders += store.orders;
    summary.adSpend += store.adSpend;
    grouped.set(currency, summary);
  }
  return [...grouped.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}
