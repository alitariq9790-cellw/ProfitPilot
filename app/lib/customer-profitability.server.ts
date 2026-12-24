export type CustomerCostOrder = {
  customerId?: string | null;
  currentSubtotalPriceSet?: { shopMoney?: { amount?: string | number; currencyCode?: string } };
  currentTotalPriceSet?: { shopMoney?: { amount?: string | number; currencyCode?: string } };
  lineItems?: { edges?: Array<{ node?: {
    quantity?: number;
    currentQuantity?: number;
    variant?: { inventoryItem?: { unitCost?: { amount?: string | number; currencyCode?: string } | null } | null } | null;
  } | null }> };
};

export type CustomerCostSummary = {
  cogs: number;
  costedUnits: number;
  totalUnits: number;
  coveredRevenue: number;
  merchandiseRevenue: number;
  customers: Map<string, { revenue: number; cogs: number; costedUnits: number; totalUnits: number }>;
};

export function summarizeCustomerCosts(orders: CustomerCostOrder[], shopCurrency: string): CustomerCostSummary {
  const summary: CustomerCostSummary = {
    cogs: 0, costedUnits: 0, totalUnits: 0, coveredRevenue: 0, merchandiseRevenue: 0, customers: new Map(),
  };
  for (const order of orders) {
    const money = order.currentSubtotalPriceSet?.shopMoney ?? order.currentTotalPriceSet?.shopMoney;
    const revenue = Number(money?.amount ?? 0);
    const validRevenue = Number.isFinite(revenue) ? revenue : 0;
    summary.merchandiseRevenue += validRevenue;
    const customerId = order.customerId ?? null;
    const customer = customerId ? (summary.customers.get(customerId) ?? { revenue: 0, cogs: 0, costedUnits: 0, totalUnits: 0 }) : null;
    if (customer) customer.revenue += validRevenue;
    let orderCostedUnits = 0;
    const edges = order.lineItems?.edges ?? [];
    for (const edge of edges) {
      const line = edge?.node;
      if (!line) continue;
      const quantity = Number(line.currentQuantity ?? line.quantity ?? 0);
      if (!Number.isFinite(quantity) || quantity <= 0) continue;
      summary.totalUnits += quantity;
      if (customer) customer.totalUnits += quantity;
      const unitCost = line.variant?.inventoryItem?.unitCost;
      const amount = Number(unitCost?.amount);
      if (!unitCost || unitCost.currencyCode !== shopCurrency || !Number.isFinite(amount) || amount < 0) continue;
      const lineCost = amount * quantity;
      summary.cogs += lineCost;
      summary.costedUnits += quantity;
      orderCostedUnits += quantity;
      if (customer) { customer.cogs += lineCost; customer.costedUnits += quantity; }
    }
    if (orderCostedUnits > 0 && orderCostedUnits === edges.reduce((sum, edge) => {
      const q = Number(edge?.node?.currentQuantity ?? edge?.node?.quantity ?? 0);
      return sum + (Number.isFinite(q) && q > 0 ? q : 0);
    }, 0)) summary.coveredRevenue += validRevenue;
    if (customer) summary.customers.set(customerId!, customer);
  }
  return summary;
}
