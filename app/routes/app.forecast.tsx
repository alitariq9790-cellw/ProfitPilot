import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { forecastRevenue, detectGrowthAlerts } from "../lib/growth-forecast.server";
import { calculateCashFlowOutlook } from "../lib/cash-flow-forecast.server";
import { getProfitSnapshot } from "../lib/profit.server";
import prisma from "../db.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const snapshot = await getProfitSnapshot(admin, session.shop, "30");
  const start = new Date();
  start.setUTCHours(0, 0, 0, 0);
  start.setUTCDate(start.getUTCDate() - 69);
  const query = `#graphql
    query ProfitPilotForecastOrders($after: String, $query: String!) {
      orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: false, query: $query) {
        edges { cursor node { createdAt cancelledAt customer { id } currentSubtotalPriceSet { shopMoney { amount currencyCode } } } }
        pageInfo { hasNextPage endCursor }
      }
      shop { currencyCode }
    }`;
  const daily = new Map<string, number>();
  for (let offset = 0; offset < 70; offset++) {
    const date = new Date(start.getTime() + offset * 86400000).toISOString().slice(0, 10);
    daily.set(date, 0);
  }
  let after: string | null = null, hasMore = true, loaded = 0;
  let currency = snapshot.currency;
  const now = new Date();
  now.setUTCHours(0, 0, 0, 0);
  const nowMs = now.getTime();
  const currentStartMs = nowMs - 30 * 86400000;
  const previousStartMs = nowMs - 60 * 86400000;
  const seenCustomers = new Set<string>();
  const currentNewCustomers = new Set<string>();
  const previousNewCustomers = new Set<string>();
  while (hasMore && loaded < 10000) {
    const response = await admin.graphql(query, { variables: { after, query: `created_at:>=${start.toISOString()}` } });
    const body: any = await response.json();
    if (body.errors?.length) throw new Error(body.errors.map((error: any) => error.message).join("; "));
    currency = body.data?.shop?.currencyCode || currency;
    const connection = body.data?.orders;
    for (const edge of connection?.edges ?? []) {
      const order = edge.node;
      loaded++;
      const createdAtMs = new Date(order.createdAt).getTime();
      const customerId = order.customer?.id ? String(order.customer.id) : null;
      if (customerId && !seenCustomers.has(customerId)) {
        seenCustomers.add(customerId);
        if (createdAtMs >= currentStartMs) currentNewCustomers.add(customerId);
        else if (createdAtMs >= previousStartMs) previousNewCustomers.add(customerId);
      }
      if (order.cancelledAt) continue;
      const date = new Date(order.createdAt).toISOString().slice(0, 10);
      const amount = Number(order.currentSubtotalPriceSet?.shopMoney?.amount ?? 0);
      const orderCurrency = order.currentSubtotalPriceSet?.shopMoney?.currencyCode || currency;
      if (daily.has(date) && orderCurrency === currency && Number.isFinite(amount) && amount >= 0) daily.set(date, (daily.get(date) ?? 0) + amount);
    }
    hasMore = Boolean(connection?.pageInfo?.hasNextPage);
    after = connection?.pageInfo?.endCursor ?? null;
    if (!after && hasMore) throw new Error("Forecast order pagination stopped unexpectedly.");
  }
  const points = [...daily.entries()].map(([date, revenue]) => ({ date, revenue, orders: 0 }));
  const [adRows, expenseRows, previousSnapshot, futureSettlements, futurePurchaseOrders, cashExpenses, cashAdSpend] = await Promise.all([
    prisma.adSpendDaily.findMany({ where: { shop: session.shop, spendDate: { gte: new Date(previousStartMs) } }, select: { spendDate: true, spend: true, currency: true } }),
    prisma.expense.findMany({ where: { shop: session.shop, incurredAt: { gte: new Date(previousStartMs) }, OR: [{ currencyCode: null }, { currencyCode: currency }] }, select: { incurredAt: true, amount: true } }),
    prisma.profitTrendSnapshot.findFirst({ where: { shop: session.shop, rangeDays: 30, snapshotDate: { lte: new Date(nowMs - 21 * 86400000) } }, orderBy: { snapshotDate: "desc" } }),
    prisma.settlementRecord.findMany({ where: { shop: session.shop, settlementDate: { gte: new Date(nowMs) } }, select: { expectedAmount: true, receivedAmount: true, currency: true, settlementDate: true, status: true }, take: 500 }),
    prisma.purchaseOrder.findMany({ where: { shop: session.shop, status: { in: ["ordered", "partially_received"] }, expectedAt: { gte: new Date(nowMs) } }, select: { currency: true, status: true, expectedAt: true, subtotal: true, freight: true, duties: true, otherCosts: true, lines: { select: { quantity: true, receivedQuantity: true, unitCost: true } } }, take: 500 }),
    prisma.expense.findMany({ where: { shop: session.shop, currencyCode: currency, incurredAt: { gte: new Date(nowMs - 30 * 86400000), lt: new Date(nowMs) } }, select: { amount: true, incurredAt: true } }),
    prisma.adSpendDaily.findMany({ where: { shop: session.shop, currency, spendDate: { gte: new Date(nowMs - 30 * 86400000), lt: new Date(nowMs) } }, select: { spend: true, spendDate: true } }),
  ]);
  const sumPeriod = (rows: Array<{ spendDate?: Date; incurredAt?: Date; spend?: number; amount?: number }>, start: number, end: number) =>
    rows.reduce((sum, row) => {
      const date = (row.spendDate ?? row.incurredAt)?.getTime() ?? 0;
      const value = row.spend ?? row.amount ?? 0;
      return date >= start && date < end && Number.isFinite(value) && value >= 0 ? sum + value : sum;
    }, 0);
  const currentRevenue = [...daily.entries()].reduce((sum, [date, value]) => {
    const dateMs = new Date(date + "T00:00:00.000Z").getTime();
    return dateMs >= currentStartMs && dateMs < nowMs ? sum + value : sum;
  }, 0);
  const currentMetrics = {
    revenue: currentRevenue, estimatedProfit: snapshot.estimatedProfit, marginPercent: snapshot.storeMargin,
    adSpend: sumPeriod(adRows.filter((row) => row.currency === currency), currentStartMs, nowMs),
    newCustomers: currentNewCustomers.size,
    expenses: sumPeriod(expenseRows, currentStartMs, nowMs),
  };
  const previousRevenue = [...daily.entries()].reduce((sum, [date, value]) => {
    const dateMs = new Date(date + "T00:00:00.000Z").getTime();
    return dateMs >= previousStartMs && dateMs < currentStartMs ? sum + value : sum;
  }, 0);
  const previousMetrics = previousSnapshot ? {
    revenue: previousRevenue,
    estimatedProfit: previousSnapshot.estimatedProfit,
    marginPercent: previousSnapshot.margin,
    adSpend: sumPeriod(adRows.filter((row) => row.currency === currency), previousStartMs, currentStartMs),
    newCustomers: previousNewCustomers.size,
    expenses: sumPeriod(expenseRows, previousStartMs, currentStartMs),
  } : null;
  const forecast = loaded >= 10000 && hasMore
    ? { ...forecastRevenue(points), status: "insufficient_data" as const, reason: "The Shopify order safety limit was reached; this forecast is withheld because the history may be incomplete." }
    : forecastRevenue(points);
  const cashFlow = calculateCashFlowOutlook({
    now: new Date(nowMs), currency, horizonDays: 30,
    settlements: futureSettlements, purchaseOrders: futurePurchaseOrders,
    expenses: cashExpenses, adSpend: cashAdSpend,
  });
  const calculatedAlerts = detectGrowthAlerts(currentMetrics, previousMetrics);
  const alerts = [
    ...snapshot.alerts.map((alert: { severity: "warning" | "critical"; title: string; detail: string }) => ({
      key: `snapshot-${alert.title}`, severity: alert.severity, title: alert.title, detail: alert.detail,
    })),
    ...calculatedAlerts.filter((alert) => !snapshot.alerts.some((existing: { title: string }) => existing.title === alert.title)),
  ];
  return {
    currency, forecast, alerts, comparisonReady: Boolean(previousMetrics), estimatedMarginPercent: snapshot.storeMargin,
    projectedProfit: forecast.status === "ready" ? (forecast.projectedRevenue ?? 0) * snapshot.storeMargin / 100 : null,
    loadedOrders: loaded, profitDataQuality: snapshot.profitDataQuality, cashFlow,
  };
};

function money(value: number, currency: string) {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 0 }).format(value); }
  catch { return value.toFixed(0) + " " + currency; }
}

export default function Forecasting() {
  const data = useLoaderData<typeof loader>();
  return <s-page heading="Forecasting & growth alerts">
    <s-section>
      <s-paragraph>Revenue projections use 56 consecutive days of Shopify order history, comparing the latest 28 days with the prior 28 days. Trend is dampened and a volatility range is shown. Profit is a directional estimate using the current recorded-cost margin; it is not a cash-flow statement or a guarantee.</s-paragraph>
      {data.forecast.status === "ready" ? <>
        <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
          <s-grid-item><s-section heading="Projected next 30-day revenue"><s-heading>{money(data.forecast.projectedRevenue ?? 0, data.currency)}</s-heading></s-section></s-grid-item>
          <s-grid-item><s-section heading="Projected profit (estimate)"><s-heading>{data.projectedProfit == null ? "—" : money(data.projectedProfit, data.currency)}</s-heading></s-section></s-grid-item>
          <s-grid-item><s-section heading="Recent daily revenue"><s-heading>{money(data.forecast.recentDailyRevenue ?? 0, data.currency)}</s-heading></s-section></s-grid-item>
          <s-grid-item><s-section heading="Trend vs prior 28 days"><s-heading>{(data.forecast.trendPercent ?? 0).toFixed(1)}%</s-heading></s-section></s-grid-item>
        </s-grid>
        <s-banner tone="info" heading="Forecast range">{money(data.forecast.lowerRevenue ?? 0, data.currency)} – {money(data.forecast.upperRevenue ?? 0, data.currency)} · volatility-based directional range, not a statistical guarantee.</s-banner>
      </> : <s-banner tone="warning" heading="Not enough reliable history">{data.forecast.reason}</s-banner>}
      <s-paragraph>{data.loadedOrders.toLocaleString()} orders checked · {data.profitDataQuality.status} · current margin {data.estimatedMarginPercent.toFixed(1)}%.</s-paragraph>
    </s-section>
    <s-section heading="Profit and efficiency alerts">
      {data.alerts.length ? data.alerts.map((alert) => <s-banner key={alert.key} tone={alert.severity === "critical" ? "critical" : "warning"} heading={alert.title}>{alert.detail}</s-banner>) : <s-banner tone="info">No alerts were triggered by the available period comparison. Some comparisons require prior saved snapshots and complete ad-spend and expense records.</s-banner>}
      <s-paragraph>Inventory reorder forecasting remains available in Inventory Intelligence.</s-paragraph>
    </s-section>
    <s-section heading="30-day cash movement outlook">
      <s-paragraph>This is a cash-movement estimate, not a bank balance. It includes future-dated unreconciled payouts, ordered supplier purchase commitments, and a run-rate from the last 30 days of recorded expenses. Marketing spend is shown separately and excluded from the net movement to avoid possible double-counting with expenses.</s-paragraph>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Expected payout remainder"><s-heading>{money(data.cashFlow.expectedPayouts, data.currency)}</s-heading><s-paragraph>{data.cashFlow.scheduledPayoutCount} future payout records</s-paragraph></s-section></s-grid-item>
        <s-grid-item><s-section heading="Supplier commitments"><s-heading>{money(data.cashFlow.supplierCommitments, data.currency)}</s-heading><s-paragraph>{data.cashFlow.supplierCommitmentCount} ordered purchase orders</s-paragraph></s-section></s-grid-item>
        <s-grid-item><s-section heading="Recorded expense run-rate"><s-heading>{money(data.cashFlow.projectedRecordedExpenses, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Marketing spend run-rate"><s-heading>{money(data.cashFlow.projectedMarketingSpend, data.currency)}</s-heading></s-section></s-grid-item>
      </s-grid>
      <s-banner tone={data.cashFlow.projectedNetMovement < 0 ? "warning" : "info"} heading="Projected net cash movement (partial)">{money(data.cashFlow.projectedNetMovement, data.currency)} over the next 30 days, before opening cash balance, unrecorded payables, taxes, payroll and other cash flows.</s-banner>
      <s-paragraph>Only records with matching store currency are included. Add future payout dates and ordered purchase orders in Suppliers &amp; Payouts to improve this outlook. Historical expense and ad-spend run-rates are estimates, not scheduled bills.</s-paragraph>
    </s-section>
    <s-section slot="aside" heading="Next actions">
      <s-link href="/app/insights">Ask the AI growth assistant</s-link>
      <s-link href="/app/measurement">Open MMM and incrementality lab</s-link>
      <s-link href="/app/reports">Download executive report</s-link>
      <s-link href="/app/inventory">Review inventory forecasts</s-link>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
