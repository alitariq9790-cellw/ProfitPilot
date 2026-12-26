import prisma from "../db.server.js";
import { reconcileRefunds } from "./refund-reconciliation.server.js";
import { assessProfitDataQuality } from "./profit-quality.server.js";
import { allocateProductProfit, detectProfitAlerts } from "./profit-intelligence.server.js";

type Money = { amount: string; currencyCode: string };
type GraphQLResult<T> = { data?: T; errors?: Array<{ message: string }> };
type ProductTotals = {
  id: string;
  title: string;
  variantTitle: string;
  revenue: number;
  cost: number;
  units: number;
  missingCostUnits: number;
};

const ORDER_QUERY = `#graphql
  query ProfitDashboardOrders($query: String!, $after: String) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges {
        cursor
        node {
          id
          name
          createdAt
          cancelledAt
          currentSubtotalPriceSet { shopMoney { amount currencyCode } }
          currentTotalPriceSet { shopMoney { amount currencyCode } }
          taxesIncluded
          shippingLines(first: 50) { edges { node { discountedPriceSet { shopMoney { amount currencyCode } } } } }
          refunds(first: 250) {
            edges {
              node {
                id
                createdAt
                processedAt
                totalRefundedSet { shopMoney { amount currencyCode } }
                transactions(first: 250) { edges { node { kind status amountSet { shopMoney { amount currencyCode } } } } pageInfo { hasNextPage } }
                refundLineItems(first: 250) { edges { node { quantity subtotalSet { shopMoney { amount currencyCode } } restockType lineItem { id } } } pageInfo { hasNextPage } }
                refundShippingLines(first: 250) { edges { node { subtotalAmountSet { shopMoney { amount currencyCode } } taxAmountSet { shopMoney { amount currencyCode } } } } pageInfo { hasNextPage } }
              }
            }
            pageInfo { hasNextPage }
          }
          lineItems(first: 250) {
            edges {
              cursor
              node {
                id
                title
                quantity
                currentQuantity
                discountedUnitPriceSet { shopMoney { amount currencyCode } }
                originalUnitPriceSet { shopMoney { amount currencyCode } }
                variant {
                  id
                  title
                  inventoryItem { unitCost { amount currencyCode } }
                }
              }
            }
            pageInfo { hasNextPage endCursor }
          }
        }
      }
      pageInfo { hasNextPage endCursor }
    }
  }`;

const LINE_ITEMS_QUERY = `#graphql
  query ProfitDashboardOrderLines($id: ID!, $after: String) {
    order(id: $id) {
      lineItems(first: 250, after: $after) {
        edges {
          cursor
          node {
            id
            title
            quantity
            currentQuantity
            discountedUnitPriceSet { shopMoney { amount currencyCode } }
            originalUnitPriceSet { shopMoney { amount currencyCode } }
            variant {
              id
              title
              inventoryItem { unitCost { amount currencyCode } }
            }
          }
        }
        pageInfo { hasNextPage endCursor }
      }
    }
  }`;

function amount(money?: Money | null) {
  const value = Number(money?.amount ?? 0);
  return Number.isFinite(value) ? value : 0;
}

function categoryTotal(expenses: Array<{ category: string; amount: number }>, terms: string[]) {
  return expenses
    .filter((expense) => terms.some((term) => expense.category.trim().toLowerCase().includes(term)))
    .reduce((sum, expense) => sum + expense.amount, 0);
}

async function graphQL<T>(admin: any, query: string, variables: Record<string, unknown>) {
  const response = await admin.graphql(query, { variables });
  const body = (await response.json()) as GraphQLResult<T>;
  if (body.errors?.length) {
    throw new Error(body.errors.map((error) => error.message).join("; "));
  }
  if (!body.data) throw new Error("Shopify returned an empty GraphQL response.");
  return body.data;
}

async function getAllOrders(admin: any, query: string) {
  const orders: any[] = [];
  let after: string | null = null;
  let hasNextPage = true;
  // Safety ceiling prevents a single dashboard request from running indefinitely.
  const maxOrders = 10000;

  while (hasNextPage && orders.length < maxOrders) {
    const data: any = await graphQL<any>(admin, ORDER_QUERY, { query, after });
    const connection: any = data.orders;
    const edges = connection?.edges ?? [];
    for (const edge of edges) {
      const order = edge.node;
      const lineConnection = order.lineItems;
      const lines = [...(lineConnection?.edges ?? []).map((item: any) => item.node)];
      let lineAfter: string | null = lineConnection?.pageInfo?.endCursor ?? null;
      let lineHasNext = Boolean(lineConnection?.pageInfo?.hasNextPage);
      while (lineHasNext) {
        const lineData = await graphQL<any>(admin, LINE_ITEMS_QUERY, { id: order.id, after: lineAfter });
        const nextConnection = lineData.order?.lineItems;
        lines.push(...(nextConnection?.edges ?? []).map((item: any) => item.node));
        lineAfter = nextConnection?.pageInfo?.endCursor ?? null;
        lineHasNext = Boolean(nextConnection?.pageInfo?.hasNextPage);
      }
      orders.push({ ...order, allLineItems: lines });
      if (orders.length >= maxOrders) break;
    }
    hasNextPage = Boolean(connection?.pageInfo?.hasNextPage) && orders.length < maxOrders;
    after = connection?.pageInfo?.endCursor ?? null;
    if (!after && hasNextPage) throw new Error("Shopify pagination did not return an order cursor.");
  }
  return { orders, reachedSafetyLimit: orders.length >= maxOrders };
}

export type ProfitRange = "7" | "30" | "90" | "365";

async function computeProfitSnapshot(admin: any, shop: string, range: ProfitRange = "30") {
  const now = new Date();
  const since = new Date(now);
  since.setDate(since.getDate() - Number(range));
  const previousSince = new Date(since);
  previousSince.setDate(previousSince.getDate() - Number(range));
  const queryDate = since.toISOString();
  const [orderResult, allExpenses, syncQueue, metaAdRows] = await Promise.all([
    getAllOrders(admin, `created_at:>=${queryDate}`),
    prisma.expense.findMany({
      where: { shop, incurredAt: { gte: previousSince, lt: now } },
      orderBy: { incurredAt: "desc" },
    }),
    prisma.orderSyncJob.groupBy({ by: ["status"], where: { shop }, _count: { _all: true } }),
    prisma.metaAdInsightDaily.findMany({
      where: { shop, spendDate: { gte: since, lt: now } },
      orderBy: { spendDate: "desc" },
    }),
  ]);

  const orders = orderResult.orders;
  let expenses = allExpenses.filter((expense) => expense.incurredAt >= since);
  let previousExpenses = allExpenses.filter((expense) => expense.incurredAt < since);

  // Persist the first observed unit cost per order line. New orders are also
  // captured by the orders/create webhook; this path backfills older orders.
  // Backfilled records are explicitly labeled first-seen, not true historical costs.
  const snapshotCandidates = orders.flatMap((order: any) =>
    (order.allLineItems as any[]).flatMap((line: any) => {
      const unitCostMoney = line.variant?.inventoryItem?.unitCost;
      if (!line.id) return [];
      const parsedCost = unitCostMoney ? Number(unitCostMoney.amount) : null;
      const unitCost = parsedCost != null && Number.isFinite(parsedCost) ? parsedCost : null;
      return [{
        shop, orderId: order.id, orderName: order.name ?? null,
        orderLineItemId: line.id, productVariantId: line.variant?.id ?? null,
        productTitle: line.title || "Untitled product", variantTitle: line.variant?.title ?? null,
        quantityAtCapture: Number(line.currentQuantity ?? line.quantity ?? 0),
        unitCost, currencyCode: unitCostMoney?.currencyCode ?? null,
        orderCreatedAt: new Date(order.createdAt), captureSource: "dashboard_first_seen",
      }];
    }),
  );
  const snapshotByLineId = new Map<string, { unitCost: number | null; currencyCode: string | null; captureSource: string }>();
  for (let offset = 0; offset < snapshotCandidates.length; offset += 400) {
    const batch = snapshotCandidates.slice(offset, offset + 400);
    const existing = await prisma.orderLineCostSnapshot.findMany({
      where: { shop, orderLineItemId: { in: batch.map((item) => item.orderLineItemId) } },
      select: { orderLineItemId: true, unitCost: true, currencyCode: true, captureSource: true },
    });
    for (const item of existing) snapshotByLineId.set(item.orderLineItemId, item);
    const existingIds = new Set(existing.map((item) => item.orderLineItemId));
    const missing = batch.filter((item) => !existingIds.has(item.orderLineItemId) && item.unitCost != null);
    if (missing.length) {
      try { await prisma.orderLineCostSnapshot.createMany({ data: missing }); }
      catch (error) { console.warn("Some cost snapshots may have been created by a concurrent dashboard request.", error); }
      const created = await prisma.orderLineCostSnapshot.findMany({
        where: { shop, orderLineItemId: { in: missing.map((item) => item.orderLineItemId) } },
        select: { orderLineItemId: true, unitCost: true, currencyCode: true, captureSource: true },
      });
      for (const item of created) snapshotByLineId.set(item.orderLineItemId, item);
    }
  }

  // Prefer the shop's presentment-independent shop currency. Order data is a
  // fallback for stores with no orders in the selected period.
  let currency = orders[0]?.currentSubtotalPriceSet?.shopMoney?.currencyCode
    ?? orders[0]?.currentTotalPriceSet?.shopMoney?.currencyCode
    ?? "USD";
  try {
    const shopData = await graphQL<any>(admin, `#graphql query ProfitShopCurrency { shop { currencyCode } }`, {});
    currency = shopData.shop?.currencyCode ?? currency;
  } catch {
    // Keep the currency reported by the orders if the shop query is unavailable.
  }
  // Exclude explicitly foreign-currency expenses from store-currency profit
  // totals until a verified FX conversion is available. Legacy/manual rows
  // without a currency continue to be treated as store currency.
  expenses = expenses.filter((expense) => !expense.currencyCode || expense.currencyCode === currency);
  previousExpenses = previousExpenses.filter((expense) => !expense.currencyCode || expense.currencyCode === currency);
  let revenue = 0;
  let grossProductSales = 0;
  let shopifySubtotalBenchmark = 0;
  let refundedProductSales = 0;
  let shippingRevenue = 0;
  let refundedShipping = 0;
  let cogs = 0;
  let missingCostLines = 0;
  let totalCogsUnits = 0;
  let knownCostUnits = 0;
  let missingCostUnits = 0;
  let skippedCancelledOrders = 0;
  let refundDataIncomplete = false;
  const productMap = new Map<string, ProductTotals>();
  const orderContributionRows: Array<{
    id: string; name: string; createdAt: string; revenue: number; shippingRevenue: number;
    cogs: number; missingCostUnits: number; linkedShippingCost: number;
  }> = [];

  for (const order of orders) {
    // Cancelled orders should not contribute sales or cost of goods sold.
    if (order.cancelledAt) {
      skippedCancelledOrders += 1;
      continue;
    }

    // Use discounted line prices and subtract refunded product-line
    // subtotals. This avoids treating tax as product revenue and keeps refunds
    // visible instead of silently folding them into a total.
    shopifySubtotalBenchmark += amount(order.currentSubtotalPriceSet?.shopMoney);
    const refundReconciliation = reconcileRefunds(
      (order.refunds?.edges ?? []).map((edge: any) => edge.node),
      Boolean(order.taxesIncluded),
    );
    refundedProductSales += refundReconciliation.refundedProductSales;
    refundedShipping += refundReconciliation.refundedShipping;
    refundDataIncomplete ||= Boolean(order.refunds?.pageInfo?.hasNextPage) || refundReconciliation.refundDataIncomplete;
    const refundedByLine = refundReconciliation.refundedByLine;
    const nonRestockedRefundQtyByLine = refundReconciliation.nonRestockedRefundQtyByLine;
    const refundedShippingForOrder = refundReconciliation.refundedShipping;
    let orderNetRevenue = 0;
    let orderShippingRevenue = 0;
    let orderCogs = 0;
    let orderMissingCostUnits = 0;
    for (const edge of order.shippingLines?.edges ?? []) {
      const lineShipping = amount(edge.node.discountedPriceSet?.shopMoney);
      shippingRevenue += lineShipping;
      orderShippingRevenue += lineShipping;
    }
    shippingRevenue -= refundedShippingForOrder;
    orderShippingRevenue = Math.max(0, orderShippingRevenue - refundedShippingForOrder);

    for (const line of order.allLineItems as any[]) {
      const soldQuantity = Number(line.quantity ?? 0);
      const quantity = Math.max(0, Number(line.currentQuantity ?? line.quantity ?? 0));
      const cogsQuantity = quantity + (nonRestockedRefundQtyByLine.get(line.id) ?? 0);
      if (soldQuantity <= 0 && cogsQuantity <= 0) continue;
      totalCogsUnits += cogsQuantity;
      const unitPrice = line.discountedUnitPriceSet?.shopMoney
        ?? line.originalUnitPriceSet?.shopMoney;
      const lineRevenue = amount(unitPrice) * soldQuantity;
      grossProductSales += lineRevenue;
      const savedCost = line.id ? snapshotByLineId.get(line.id) : undefined;
      const liveCostMoney = line.variant?.inventoryItem?.unitCost;
      const unitCost = savedCost
        ? savedCost.unitCost
        : liveCostMoney ? amount(liveCostMoney) : null;
      const variantTitle = line.variant?.title && line.variant.title !== "Default Title"
        ? line.variant.title
        : "";
      const title = line.title || "Untitled product";
      const key = line.variant?.id ?? `${title}::${variantTitle}`;
      const item = productMap.get(key) ?? {
        id: key,
        title,
        variantTitle,
        revenue: 0,
        cost: 0,
        units: 0,
        missingCostUnits: 0,
      };
      const netLineRevenue = Math.max(0, lineRevenue - (refundedByLine.get(line.id) ?? 0));
      item.revenue += netLineRevenue;
      orderNetRevenue += netLineRevenue;
      item.units += quantity;
      if (unitCost != null) {
        const lineCost = unitCost * cogsQuantity;
        item.cost += lineCost;
        orderCogs += lineCost;
        cogs += lineCost;
        knownCostUnits += cogsQuantity;
      } else {
        item.missingCostUnits += cogsQuantity;
        orderMissingCostUnits += cogsQuantity;
        missingCostUnits += cogsQuantity;
        missingCostLines += 1;
      }
      productMap.set(key, item);
    }
    const linkedShippingCost = expenses
      .filter((expense) => expense.orderId === order.id && isShippingExpenseCategory(expense.category))
      .reduce((sum, expense) => sum + expense.amount, 0);
    orderContributionRows.push({
      id: String(order.id), name: String(order.name ?? order.id), createdAt: String(order.createdAt),
      revenue: orderNetRevenue, shippingRevenue: orderShippingRevenue, cogs: orderCogs,
      missingCostUnits: orderMissingCostUnits, linkedShippingCost,
    });
  }

  revenue = Math.max(0, Array.from(productMap.values()).reduce((sum, item) => sum + item.revenue, 0));
  const manualAdSpend = expenses
    .filter((expense) => expense.category.trim().toLowerCase() === "advertising")
    .reduce((sum, expense) => sum + expense.amount, 0);
  const metaCurrencyRows = metaAdRows.filter((row) => row.currency === currency);
  const metaAdSpend = metaCurrencyRows.reduce((sum, row) => sum + row.spend, 0);
  const adSpend = metaAdSpend > 0 ? metaAdSpend : manualAdSpend;
  const metaCurrencyMismatch = metaAdRows.some((row) => row.currency !== currency);
  const expenseTotalWithoutAds = expenses
    .filter((expense) => expense.category.trim().toLowerCase() !== "advertising")
    .reduce((sum, expense) => sum + expense.amount, 0);
  // When synced Meta spend exists, use it instead of the manual Advertising
  // category to avoid counting the same spend twice. Otherwise use manual spend.
  const expenseTotal = expenseTotalWithoutAds + (metaAdSpend > 0 ? metaAdSpend : manualAdSpend);
  const expenseBreakdownMap = expenses.reduce<Record<string, number>>((acc, expense) => {
    if (expense.category.trim().toLowerCase() === "advertising") return acc;
    acc[expense.category] = (acc[expense.category] ?? 0) + expense.amount;
    return acc;
  }, {});
  if (adSpend > 0) expenseBreakdownMap.Advertising = adSpend;
  const expenseBreakdown = Object.entries(expenseBreakdownMap).map(([category, value]) => ({ category, amount: value }))
    .sort((a, b) => b.amount - a.amount);

  const estimatedProfit = revenue + shippingRevenue - cogs - expenseTotal;
  const paymentFeeCategories = ["payment", "processing", "gateway"];
  const isPaymentFee = (category: string) => paymentFeeCategories.some((name) => category.trim().toLowerCase().includes(name));
  const unlinkedPaymentFees = expenses.filter((expense) => !expense.orderId && isPaymentFee(expense.category)).reduce((sum, expense) => sum + expense.amount, 0);
  const orderAdAllocationPool = adSpend;
  const orderPaymentFeeAllocationPool = unlinkedPaymentFees;
  const orderContributions = orderContributionRows.map((order) => {
    const revenueShare = revenue > 0 ? order.revenue / revenue : 0;
    const directPaymentFees = expenses.filter((expense) => expense.orderId === order.id && isPaymentFee(expense.category)).reduce((sum, expense) => sum + expense.amount, 0);
    const allocatedAdvertising = orderAdAllocationPool * revenueShare;
    const allocatedPaymentFees = orderPaymentFeeAllocationPool * revenueShare;
    const contribution = order.revenue + order.shippingRevenue - order.cogs - order.linkedShippingCost - directPaymentFees - allocatedAdvertising - allocatedPaymentFees;
    return {
      ...order, directPaymentFees, allocatedAdvertising, allocatedPaymentFees, contribution,
      margin: order.revenue > 0 ? contribution / order.revenue * 100 : null,
      costComplete: order.missingCostUnits === 0,
    };
  }).sort((left, right) => right.contribution - left.contribution);
  const products = allocateProductProfit(Array.from(productMap.values()), {
    revenue, shippingRevenue, expenses: expenseTotal,
  });
  const currentShippingFees = expenses.filter((item) => isShippingExpenseCategory(item.category)).reduce((sum, item) => sum + item.amount, 0);
  const previousShippingFees = previousExpenses.filter((item) => isShippingExpenseCategory(item.category)).reduce((sum, item) => sum + item.amount, 0);
  const currentPaymentFees = categoryTotal(expenses, paymentFeeCategories);
  const previousPaymentFees = categoryTotal(previousExpenses, paymentFeeCategories);
  const storeMargin = revenue > 0 ? estimatedProfit / revenue * 100 : 0;
  const snapshotDate = new Date();
  snapshotDate.setUTCHours(0, 0, 0, 0);
  const previousSnapshot = await prisma.profitTrendSnapshot.findFirst({
    where: {
      shop,
      rangeDays: Number(range),
      snapshotDate: { lt: snapshotDate, gte: new Date(snapshotDate.getTime() - 7 * 86400000) },
    },
    orderBy: { snapshotDate: "desc" },
  });
  await prisma.profitTrendSnapshot.upsert({
    where: { shop_rangeDays_snapshotDate: { shop, rangeDays: Number(range), snapshotDate } },
    create: {
      shop, rangeDays: Number(range), snapshotDate, revenue,
      estimatedProfit, margin: storeMargin,
      shippingFees: currentShippingFees, paymentFees: currentPaymentFees,
      refundRate: grossProductSales > 0 ? refundedProductSales / grossProductSales : 0,
    },
    update: {
      revenue, estimatedProfit, margin: storeMargin,
      shippingFees: currentShippingFees, paymentFees: currentPaymentFees,
      refundRate: grossProductSales > 0 ? refundedProductSales / grossProductSales : 0,
    },
  });
  const trendSnapshots = await prisma.profitTrendSnapshot.findMany({
    where: { shop, rangeDays: Number(range) },
    orderBy: { snapshotDate: "desc" },
    take: 14,
    select: { snapshotDate: true, revenue: true, estimatedProfit: true, margin: true, shippingFees: true, paymentFees: true, refundRate: true },
  });
  const recordedExpenseCount = expenses.length + (metaAdSpend > 0 ? 1 : 0);
  const profitDataQuality = assessProfitDataQuality({
    totalCogsUnits, knownCostUnits, missingCostUnits, refundDataIncomplete,
    reachedSafetyLimit: orderResult.reachedSafetyLimit, expenseCount: recordedExpenseCount,
  });
  const alerts: Array<{ severity: "warning" | "critical"; title: string; detail: string }> = [];
  if (missingCostLines > 0) alerts.push({
    severity: "warning",
    title: "Some product costs are missing",
    detail: `${missingCostLines} order line(s) have no Shopify unit cost. Add costs before relying on product-level net profit.`,
  });
  if (refundDataIncomplete) alerts.push({
    severity: "warning",
    title: "Refund reconciliation is incomplete",
    detail: "At least one refund has no fully successful refund transaction, or a refund connection exceeded Shopify's 250-item page. Unconfirmed refunds are not deducted from sales or shipping; review these orders in Shopify before relying on net profit.",
  });
  if (revenue > 0 && adSpend / revenue > 0.15) alerts.push({
    severity: "warning",
    title: "Advertising is a large share of revenue",
    detail: `Recorded advertising spend is ${(adSpend / revenue * 100).toFixed(1)}% of product revenue.`,
  });
  const adById = new Map<string, { adName: string; spend: number; purchaseValue: number; currency: string }>();
  for (const row of metaCurrencyRows) {
    const ad = adById.get(row.adId) ?? { adName: row.adName, spend: 0, purchaseValue: 0, currency: row.currency };
    ad.spend += row.spend;
    ad.purchaseValue += row.purchaseValue;
    adById.set(row.adId, ad);
  }
  alerts.push(...detectProfitAlerts({
    products,
    revenue,
    grossProductSales,
    refundedProductSales,
    revenueVariance: revenue - shopifySubtotalBenchmark,
    metaAds: Array.from(adById.values()),
  }));
  if (metaCurrencyMismatch) alerts.push({
    severity: "warning",
    title: "Meta Ads currency mismatch",
    detail: "Some Meta ad rows use a different currency from the Shopify store. They were not included in the store-currency profit calculation.",
  });
  if (previousSnapshot && previousSnapshot.margin - storeMargin >= 2.5) alerts.push({
    severity: "warning",
    title: "Store profit margin is falling",
    detail: `Estimated margin fell ${(previousSnapshot.margin - storeMargin).toFixed(1)} percentage points compared with the previous saved ${range}-day snapshot.`,
  });
  if (previousShippingFees > 0 && currentShippingFees > previousShippingFees * 1.2 && currentShippingFees - previousShippingFees >= 5) alerts.push({
    severity: "warning",
    title: "Shipping costs increased",
    detail: `Recorded shipping/fulfillment costs increased ${((currentShippingFees / previousShippingFees - 1) * 100).toFixed(1)}% versus the previous ${range}-day period.`,
  });
  if (previousPaymentFees > 0 && currentPaymentFees > previousPaymentFees * 1.2 && currentPaymentFees - previousPaymentFees >= 5) alerts.push({
    severity: "warning",
    title: "Payment fees increased",
    detail: `Recorded payment-processing fees increased ${((currentPaymentFees / previousPaymentFees - 1) * 100).toFixed(1)}% versus the previous ${range}-day period.`,
  });
  if (orderResult.reachedSafetyLimit) alerts.push({
    severity: "warning",
    title: "Reporting safety limit reached",
    detail: "The dashboard loaded 10,000 orders. Use background syncing for larger reporting periods.",
  });
  const lossProducts = products.filter((product) => product.netProfit != null && product.netProfit < 0);

  const insights = [
    ...(missingCostLines > 0 ? ["Add missing unit costs in Shopify before relying on the profit margin."] : []),
    ...(adSpend > 0
      ? [`You recorded ${adSpend.toFixed(2)} ${currency} in advertising costs. Product-level ad cost is allocated by each product's share of revenue; this is blended allocation, not SKU-level ad attribution.`]
      : ["Add advertising expenses or connect Meta Ads to include acquisition costs in product contribution."]),
    ...(lossProducts.length
      ? [`Review ${lossProducts.map((product) => product.title).slice(0, 3).join(", ")} because allocated store costs leave negative product contribution.`]
      : []),
    ...(estimatedProfit < 0
      ? ["Recorded costs exceed revenue in this period. Review product pricing and expense categories."]
      : ["Profit is an estimate based on Shopify product costs and expenses manually recorded in this app."]),
  ];

  return {
    shop,
    since,
    rangeDays: Number(range),
    orderCount: orders.length - skippedCancelledOrders,
    revenue,
    grossProductSales,
    refundedProductSales,
    refundedShipping,
    refundDataIncomplete,
    shippingRevenue,
    shopifySubtotalBenchmark,
    revenueVariance: revenue - shopifySubtotalBenchmark,
    cogs,
    expenseTotal,
    estimatedProfit,
    storeMargin,
    previousStoreMargin: previousSnapshot?.margin ?? null,
    trendSnapshots: trendSnapshots.reverse().map((item) => ({ ...item, snapshotDate: item.snapshotDate.toISOString() })),
    currentShippingFees,
    previousShippingFees,
    currentPaymentFees,
    previousPaymentFees,
    currency,
    products,
    orderContributions,
    orderContributionMethod: "Order contribution includes net product sales, customer-paid shipping after refunds, known line COGS, order-linked shipping charges, directly linked payment fees, and revenue-share allocations of advertising and unlinked payment fees. It excludes unlinked overhead and other operating expenses; missing COGS makes the order estimate incomplete.",
    missingCostLines,
    missingCostUnits,
    totalCogsUnits,
    knownCostUnits,
    profitDataQuality,
    expenseCount: recordedExpenseCount,
    adSpend,
    metaAdSpend,
    adSpendSource: metaAdSpend > 0 ? "Meta Ads synced data" : "Manually recorded Advertising expenses",
    productProfitMethod: "Shipping revenue and recorded store expenses are allocated to products by each product's share of net product revenue. This is an estimate, not SKU-level carrier, payment-gateway or ad attribution.",
    expenseBreakdown,
    alerts,
    insights,
    hasApiErrors: false,
    reachedSafetyLimit: orderResult.reachedSafetyLimit,
    skippedCancelledOrders,
    syncQueue: Object.fromEntries(syncQueue.map((item) => [item.status, item._count._all])),
  };
}


const DASHBOARD_CACHE_TTL_MS = 60_000;
const DASHBOARD_REFRESH_LOCK_MS = 10 * 60_000;

function restoreSnapshotDates(payload: any) {
  return { ...payload, since: new Date(payload.since) };
}

/**
 * Cache expensive Shopify-backed profit calculations per shop and range.
 * A database lease ensures only one request refreshes a cold/expired key.
 * Existing stale data is served while a refresh is in progress.
 */
const isShippingExpenseCategory = (category: string) => {
  const normalized = category.trim().toLowerCase().replace(/[^a-z0-9]+/g, " ");
  return ["shipping", "ship", "freight", "postage", "delivery", "carrier", "fulfillment", "fulfilment"]
    .some((term) => normalized.includes(term));
};

export async function getProfitSnapshot(admin: any, shop: string, range: ProfitRange = "30") {
  const cacheKey = `${shop}:${range}`;
  const now = new Date();
  const initial = await prisma.dashboardSnapshotCache.upsert({
    where: { cacheKey },
    create: { cacheKey, shop, rangeDays: Number(range), expiresAt: new Date(0) },
    update: {},
  });

  if (initial.payload && initial.expiresAt > now) {
    return restoreSnapshotDates(initial.payload);
  }

  const stalePayload = initial.payload;
  const leaseUntil = new Date(now.getTime() + DASHBOARD_REFRESH_LOCK_MS);
  // A unique lease token prevents an older refresh from overwriting a newer
  // owner if a lock expires while Shopify pagination is still in progress.
  const leaseToken = crypto.randomUUID();
  const lease = await prisma.dashboardSnapshotCache.updateMany({
    where: {
      cacheKey,
      expiresAt: { lt: now },
      OR: [
        { refreshLockUntil: null },
        { refreshLockUntil: { lt: now } },
      ],
    },
    data: { refreshLockUntil: leaseUntil, refreshLockToken: leaseToken },
  });

  if (lease.count > 0) {
    try {
      const fresh = await computeProfitSnapshot(admin, shop, range);
      await prisma.dashboardSnapshotCache.updateMany({
        where: { cacheKey, refreshLockToken: leaseToken },
        data: {
          payload: fresh as any,
          expiresAt: new Date(Date.now() + DASHBOARD_CACHE_TTL_MS),
          refreshLockUntil: null,
          refreshLockToken: null,
        },
      });
      return fresh;
    } catch (error) {
      await prisma.dashboardSnapshotCache.updateMany({
        where: { cacheKey, refreshLockToken: leaseToken },
        data: { refreshLockUntil: null, refreshLockToken: null },
      });
      if (stalePayload) return restoreSnapshotDates(stalePayload);
      throw error;
    }
  }

  // Stale-while-revalidate: other users get the last complete snapshot rather
  // than triggering duplicate Shopify pagination and database writes.
  if (stalePayload) return restoreSnapshotDates(stalePayload);

  // Cold-cache requests wait briefly for the single refresh owner.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 250));
    const current = await prisma.dashboardSnapshotCache.findUnique({
      where: { cacheKey },
      select: { payload: true, expiresAt: true },
    });
    if (current?.payload) return restoreSnapshotDates(current.payload);
  }

  throw new Response("The dashboard is preparing its first data snapshot. Please retry in a few seconds.", {
    status: 503,
    headers: { "Retry-After": "3", "Cache-Control": "no-store" },
  });
}
