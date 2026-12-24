import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { summarizeCustomerCosts } from "../lib/customer-profitability.server";
import { calculateBlendedLtvCac } from "../lib/customer-acquisition.server";
import prisma from "../db.server";

const QUERY = `#graphql
  query CustomerIntelligenceOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges { cursor node { id createdAt currentTotalPriceSet { shopMoney { amount currencyCode } } currentSubtotalPriceSet { shopMoney { amount currencyCode } } lineItems(first: 100) { edges { node { quantity currentQuantity variant { inventoryItem { unitCost { amount currencyCode } } } } } } customer { id numberOfOrders amountSpent { amount currencyCode } } } }
      pageInfo { hasNextPage endCursor }
    }
    shop { currencyCode }
  }`;
async function fetchPage(admin: any, after: string | null, query: string) {
  const response = await admin.graphql(QUERY, { variables: { after, query } });
  const body = await response.json();
  if (body.errors?.length) throw new Error(body.errors.map((e: any) => e.message).join("; "));
  return body.data;
}
export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin } = await authenticate.admin(request);
  const url = new URL(request.url);
  const raw = url.searchParams.get("range");
  const days = ["30", "90", "365"].includes(raw ?? "") ? Number(raw) : 90;
  const since = new Date(); since.setDate(since.getDate() - days);
  const query = `created_at:>=${since.toISOString()}`;
  const orders: any[] = []; let after: string | null = null; let hasNext = true; let capped = false; let currency = "USD";
  while (hasNext && orders.length < 10000) {
    const data = await fetchPage(admin, after, query);
    currency = data.shop?.currencyCode ?? currency;
    orders.push(...(data.orders.edges ?? []).map((e: any) => e.node));
    hasNext = Boolean(data.orders.pageInfo.hasNextPage); after = data.orders.pageInfo.endCursor ?? null;
    if (!after && hasNext) throw new Error("Shopify customer analytics pagination stopped unexpectedly.");
  }
  capped = orders.length >= 10000 && hasNext;
  const marketingSpendRows = await prisma.marketingSpend.findMany({ where: { shop: (await authenticate.admin(request)).session.shop, spendDate: { gte: since } }, select: { amount: true } });
  const marketingSpend = marketingSpendRows.reduce((sum, row) => sum + (Number.isFinite(row.amount) && row.amount > 0 ? row.amount : 0), 0);
  const costSummary = summarizeCustomerCosts(orders.map((order) => ({ ...order, customerId: order.customer?.id ?? null })), currency);
  const costedCustomerContributions = [...costSummary.customers.values()].filter((customer) => customer.totalUnits > 0 && customer.costedUnits === customer.totalUnits).map((customer) => customer.revenue - customer.cogs);
  const averageFullyCostedCustomerContribution = costedCustomerContributions.length ? costedCustomerContributions.reduce((sum, value) => sum + value, 0) / costedCustomerContributions.length : null;
  const buyers = new Map<string, { orders: number; revenue: number; lifetimeSpend: number; orderCountLifetime: number; lastOrderAt: Date }>();
  let guestOrders = 0; let revenue = 0;
  for (const order of orders) {
    const value = Number(order.currentTotalPriceSet?.shopMoney?.amount ?? 0);
    if (!Number.isFinite(value) || !order.customer?.id) { guestOrders++; revenue += Number.isFinite(value) ? value : 0; continue; }
    revenue += value;
    const id = order.customer.id; const c = buyers.get(id) ?? { orders: 0, revenue: 0, lifetimeSpend: Number(order.customer.amountSpent?.amount ?? 0), orderCountLifetime: Number(order.customer.numberOfOrders ?? 0), lastOrderAt: new Date(order.createdAt) };
    c.orders++; c.revenue += value; c.lifetimeSpend = Math.max(c.lifetimeSpend, Number(order.customer.amountSpent?.amount ?? 0));
    c.orderCountLifetime = Math.max(c.orderCountLifetime, Number(order.customer.numberOfOrders ?? 0)); if (new Date(order.createdAt) > c.lastOrderAt) c.lastOrderAt = new Date(order.createdAt); buyers.set(id, c);
  }
  const customers = [...buyers.values()];
  // Cohorts are based on each customer's first order observed inside the selected
  // reporting window. Older orders outside that window are intentionally not inferred.
  const cohortCustomers = new Map<string, { ids: Set<string>; activeByMonth: Map<number, Set<string>>; revenueByMonth: Map<number, number> }>();
  const customerFirstMonth = new Map<string, number>();
  const monthIndex = (date: Date) => date.getUTCFullYear() * 12 + date.getUTCMonth();
  for (const order of orders) {
    if (!order.customer?.id) continue;
    const id = String(order.customer.id);
    const month = monthIndex(new Date(order.createdAt));
    customerFirstMonth.set(id, Math.min(customerFirstMonth.get(id) ?? month, month));
  }
  for (const order of orders) {
    if (!order.customer?.id) continue;
    const id = String(order.customer.id);
    const month = monthIndex(new Date(order.createdAt));
    const firstMonth = customerFirstMonth.get(id);
    if (firstMonth === undefined) continue;
    const key = String(firstMonth);
    const cohort = cohortCustomers.get(key) ?? { ids: new Set<string>(), activeByMonth: new Map<number, Set<string>>(), revenueByMonth: new Map<number, number>() };
    cohort.ids.add(id);
    const offset = month - firstMonth;
    const active = cohort.activeByMonth.get(offset) ?? new Set<string>();
    active.add(id);
    cohort.activeByMonth.set(offset, active);
    const amount = Number(order.currentTotalPriceSet?.shopMoney?.amount ?? 0);
    cohort.revenueByMonth.set(offset, (cohort.revenueByMonth.get(offset) ?? 0) + (Number.isFinite(amount) ? amount : 0));
    cohortCustomers.set(key, cohort);
  }
  const cohorts = [...cohortCustomers.entries()]
    .map(([month, cohort]) => {
      const index = Number(month);
      const cohortDate = new Date(Date.UTC(Math.floor(index / 12), index % 12, 1));
      const size = cohort.ids.size;
      const observedMonths = Math.max(0, monthIndex(new Date()) - index);
      const baselineRevenue = cohort.revenueByMonth.get(0) ?? 0;
      const retention = [1, 2, 3].map((offset) => {
        const active = cohort.activeByMonth.get(offset)?.size ?? 0;
        const periodRevenue = cohort.revenueByMonth.get(offset) ?? 0;
        return {
          offset,
          active,
          rate: size ? active / size * 100 : 0,
          periodRevenue,
          revenueRate: baselineRevenue > 0 ? periodRevenue / baselineRevenue * 100 : 0,
          observed: observedMonths >= offset,
        };
      });
      return { month: cohortDate.toLocaleDateString("en-US", { month: "short", year: "numeric", timeZone: "UTC" }), sortKey: index, size, revenue: baselineRevenue, retention };
    })
    .sort((a, b) => b.sortKey - a.sortKey)
    .slice(0, 12);
  const firstTime = customers.filter(c => c.orderCountLifetime <= 1).length;
  const repeat = customers.length - firstTime;
  const lifetimeValues = customers.map(c => c.lifetimeSpend).filter(v => Number.isFinite(v)).sort((a,b)=>a-b);
  const averageLifetimeValue = lifetimeValues.length ? lifetimeValues.reduce((a,b)=>a+b,0) / lifetimeValues.length : 0;
  const vipThreshold = lifetimeValues.length ? lifetimeValues[Math.floor((lifetimeValues.length - 1) * 0.75)] : 0;
  const acquisitionEfficiency = calculateBlendedLtvCac({ lifetimeRevenue: lifetimeValues, marketingSpend, acquiredCustomers: firstTime });
  const segments = { active: 0, atRisk: 0, lapsed: 0, vip: 0 };
  let atRiskValue = 0; let lapsedValue = 0;
  for (const c of customers) {
    const recency = Math.max(0, (Date.now() - c.lastOrderAt.getTime()) / 86400000);
    if (recency <= 30) segments.active++;
    else if (recency <= 60) { segments.atRisk++; atRiskValue += c.lifetimeSpend; }
    else { segments.lapsed++; lapsedValue += c.lifetimeSpend; }
    if (c.lifetimeSpend >= vipThreshold && c.orderCountLifetime >= 2) segments.vip++;
  }
  return { days, currency, cohorts, orderCount: orders.length, buyerCount: customers.length, firstTime, repeat, repeatRate: customers.length ? repeat / customers.length * 100 : 0, averageOrderValue: orders.length ? revenue / orders.length : 0, averageLifetimeValue, guestOrders, revenue, capped, segments, atRiskValue, lapsedValue, vipThreshold, estimatedCogs: costSummary.cogs, costedUnits: costSummary.costedUnits, totalUnits: costSummary.totalUnits, costCoveragePercent: costSummary.totalUnits ? costSummary.costedUnits / costSummary.totalUnits * 100 : 0, fullyCostedCustomerCount: costedCustomerContributions.length, averageFullyCostedCustomerContribution, marketingSpend, acquisitionEfficiency };
};
function money(value: number, currency: string) { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
export default function CustomerIntelligence() {
  const d = useLoaderData<typeof loader>();
  return <s-page heading="Customer intelligence">
    <s-section><s-paragraph>Customer-level insights based on Shopify order and customer records for the last {d.days} days. Lifetime spend and lifetime order counts come from Shopify customer records; guest checkouts are not included in customer counts.</s-paragraph><s-stack direction="inline" gap="small"><s-button href="/app/customers?range=30" variant={d.days===30?"primary":"secondary"}>30 days</s-button><s-button href="/app/customers?range=90" variant={d.days===90?"primary":"secondary"}>90 days</s-button><s-button href="/app/customers?range=365" variant={d.days===365?"primary":"secondary"}>12 months</s-button></s-stack></s-section>
    {d.capped && <s-section><s-banner tone="warning" heading="Large store limit">The report reached its 10,000-order safety limit. Results may be incomplete.</s-banner></s-section>}
    <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
      <s-grid-item><s-section heading="Unique customers"><s-heading>{d.buyerCount.toLocaleString()}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Repeat customer rate"><s-heading>{d.repeatRate.toFixed(1)}%</s-heading><s-text>{d.repeat} repeat · {d.firstTime} one-order customers</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Average order value"><s-heading>{money(d.averageOrderValue,d.currency)}</s-heading></s-section></s-grid-item>
      <s-grid-item><s-section heading="Average lifetime spend"><s-heading>{money(d.averageLifetimeValue,d.currency)}</s-heading><s-text>Among identified customers in this period</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Retention segments"><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Recently active"><s-heading>{d.segments.active}</s-heading><s-text>Last order within 30 days</s-text></s-section></s-grid-item><s-grid-item><s-section heading="At risk"><s-heading>{d.segments.atRisk}</s-heading><s-text>31–60 days since latest observed order · lifetime spend {money(d.atRiskValue,d.currency)}</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Lapsed"><s-heading>{d.segments.lapsed}</s-heading><s-text>Over 60 days · lifetime spend {money(d.lapsedValue,d.currency)}</s-text></s-section></s-grid-item><s-grid-item><s-section heading="VIP repeat customers"><s-heading>{d.segments.vip}</s-heading><s-text>Repeat buyers at/above 75th percentile lifetime spend ({money(d.vipThreshold,d.currency)})</s-text></s-section></s-grid-item></s-grid><s-paragraph>Use these segments to plan win-back and loyalty campaigns. No messages are sent automatically; segments are limited to customers seen in the selected reporting period.</s-paragraph></s-section>
    <s-section heading="Monthly customer cohorts">
      <s-paragraph>Customers are grouped by their first order observed in this selected reporting window. Customer retention shows the share who ordered again in each subsequent calendar month. Revenue retention compares each later month's cohort revenue with its starting-month revenue; it can exceed 100%. Recent cohorts may not have a complete observation period.</s-paragraph>
      {d.cohorts.length ? <s-table>
        <s-table-header-row><s-table-header>First observed order</s-table-header><s-table-header>Customers</s-table-header><s-table-header>Revenue in cohort month</s-table-header><s-table-header>M1 customer retention</s-table-header><s-table-header>M1 revenue retention</s-table-header><s-table-header>M2 customer retention</s-table-header><s-table-header>M2 revenue retention</s-table-header><s-table-header>M3 customer retention</s-table-header><s-table-header>M3 revenue retention</s-table-header></s-table-header-row>
        <s-table-body>{d.cohorts.map((cohort) => <s-table-row key={cohort.month}>
          <s-table-cell>{cohort.month}</s-table-cell><s-table-cell>{cohort.size.toLocaleString()}</s-table-cell><s-table-cell>{money(cohort.revenue,d.currency)}</s-table-cell>
          {cohort.retention.flatMap((period) => [
            <s-table-cell key={`customers-${period.offset}`}>{period.observed ? `${period.rate.toFixed(1)}% (${period.active})` : "Not mature"}</s-table-cell>,
            <s-table-cell key={`revenue-${period.offset}`}>{period.observed ? `${period.revenueRate.toFixed(1)}% · ${money(period.periodRevenue,d.currency)}` : "Not mature"}</s-table-cell>,
          ])}
        </s-table-row>)}</s-table-body>
      </s-table> : <s-paragraph>Not enough identified customer orders to build monthly cohorts.</s-paragraph>}
    </s-section>
    <s-section heading="Acquisition efficiency"><s-paragraph>Blended estimate using recorded marketing spend for this period and identified customers whose Shopify lifetime order count is one. The LTV figure is gross lifetime revenue, not gross profit or contribution LTV; this ratio is directional and not channel-attributed.</s-paragraph><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Marketing spend"><s-heading>{money(d.marketingSpend,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Blended CAC"><s-heading>{d.acquisitionEfficiency.cac === null ? "—" : money(d.acquisitionEfficiency.cac,d.currency)}</s-heading><s-text>Spend ÷ {d.firstTime} identified first-order customers</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Average revenue LTV"><s-heading>{d.acquisitionEfficiency.averageRevenueLtv === null ? "—" : money(d.acquisitionEfficiency.averageRevenueLtv,d.currency)}</s-heading><s-text>{d.acquisitionEfficiency.sampleSize} customers with Shopify lifetime spend</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Revenue LTV : CAC"><s-heading>{d.acquisitionEfficiency.ratio === null ? "—" : `${d.acquisitionEfficiency.ratio.toFixed(2)}x`}</s-heading><s-text>Not profit-adjusted or channel-specific</s-text></s-section></s-grid-item></s-grid></s-section>
    <s-section heading="Customer product-cost intelligence"><s-paragraph>Estimated product COGS uses Shopify variant inventory-item unit costs multiplied by current line quantities, in the shop currency. Missing or foreign-currency costs are excluded and reduce coverage. This is a merchandise contribution estimate, not net profit: advertising, payment fees, shipping, tax, overhead and other costs are not deducted.</s-paragraph><s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base"><s-grid-item><s-section heading="Estimated product COGS"><s-heading>{money(d.estimatedCogs,d.currency)}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Unit cost coverage"><s-heading>{d.costCoveragePercent.toFixed(1)}%</s-heading><s-text>{d.costedUnits.toLocaleString()} of {d.totalUnits.toLocaleString()} current units have a matching shop-currency cost</s-text></s-section></s-grid-item><s-grid-item><s-section heading="Fully costed customers"><s-heading>{d.fullyCostedCustomerCount.toLocaleString()}</s-heading></s-section></s-grid-item><s-grid-item><s-section heading="Average contribution (fully costed customers)"><s-heading>{d.averageFullyCostedCustomerContribution === null ? "—" : money(d.averageFullyCostedCustomerContribution,d.currency)}</s-heading><s-text>Selected-window merchandise revenue less estimated product COGS</s-text></s-section></s-grid-item></s-grid></s-section>\n    <s-section heading="Customer revenue"><s-heading>{money(d.revenue,d.currency)}</s-heading><s-text>{d.orderCount} orders · {d.guestOrders} guest orders without a customer profile</s-text></s-section>
    <s-section slot="aside" heading="Metric definitions"><s-paragraph>Repeat customer rate uses Shopify's lifetime numberOfOrders, not just repeat orders in the selected window. Average lifetime spend uses Shopify's customer amountSpent. Cohort retention uses the first order observed inside the selected reporting window, not necessarily the customer's true first-ever order. Customer-level contribution margin is not calculated.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
