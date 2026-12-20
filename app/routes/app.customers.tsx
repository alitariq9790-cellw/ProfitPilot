import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";

const QUERY = `#graphql
  query CustomerIntelligenceOrders($after: String, $query: String!) {
    orders(first: 100, after: $after, sortKey: CREATED_AT, reverse: true, query: $query) {
      edges { cursor node { id createdAt currentTotalPriceSet { shopMoney { amount currencyCode } } customer { id numberOfOrders amountSpent { amount currencyCode } } } }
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
  const orders: any[] = []; let after: string | null = null; let hasNext = true; let capped = false;
  while (hasNext && orders.length < 10000) {
    const data = await fetchPage(admin, after, query);
    orders.push(...(data.orders.edges ?? []).map((e: any) => e.node));
    hasNext = Boolean(data.orders.pageInfo.hasNextPage); after = data.orders.pageInfo.endCursor ?? null;
    if (!after && hasNext) throw new Error("Shopify customer analytics pagination stopped unexpectedly.");
  }
  capped = orders.length >= 10000 && hasNext;
  const buyers = new Map<string, { orders: number; revenue: number; lifetimeSpend: number; orderCountLifetime: number; lastOrderAt: Date }>();
  let guestOrders = 0; let revenue = 0; const shopResponse = await admin.graphql("#graphql query CustomerAnalyticsShopCurrency { shop { currencyCode } }"); const shopBody = await shopResponse.json(); const currency = shopBody.data?.shop?.currencyCode ?? "USD";
  for (const order of orders) {
    const value = Number(order.currentTotalPriceSet?.shopMoney?.amount ?? 0);
    if (!Number.isFinite(value) || !order.customer?.id) { guestOrders++; revenue += Number.isFinite(value) ? value : 0; continue; }
    revenue += value;
    const id = order.customer.id; const c = buyers.get(id) ?? { orders: 0, revenue: 0, lifetimeSpend: Number(order.customer.amountSpent?.amount ?? 0), orderCountLifetime: Number(order.customer.numberOfOrders ?? 0), lastOrderAt: new Date(order.createdAt) };
    c.orders++; c.revenue += value; c.lifetimeSpend = Math.max(c.lifetimeSpend, Number(order.customer.amountSpent?.amount ?? 0));
    c.orderCountLifetime = Math.max(c.orderCountLifetime, Number(order.customer.numberOfOrders ?? 0)); if (new Date(order.createdAt) > c.lastOrderAt) c.lastOrderAt = new Date(order.createdAt); buyers.set(id, c);
  }
  const customers = [...buyers.values()];
  const firstTime = customers.filter(c => c.orderCountLifetime <= 1).length;
  const repeat = customers.length - firstTime;
  const lifetimeValues = customers.map(c => c.lifetimeSpend).filter(v => Number.isFinite(v)).sort((a,b)=>a-b);
  const averageLifetimeValue = lifetimeValues.length ? lifetimeValues.reduce((a,b)=>a+b,0) / lifetimeValues.length : 0;
  const vipThreshold = lifetimeValues.length ? lifetimeValues[Math.floor((lifetimeValues.length - 1) * 0.75)] : 0;
  const segments = { active: 0, atRisk: 0, lapsed: 0, vip: 0 };
  let atRiskValue = 0; let lapsedValue = 0;
  for (const c of customers) {
    const recency = Math.max(0, (Date.now() - c.lastOrderAt.getTime()) / 86400000);
    if (recency <= 30) segments.active++;
    else if (recency <= 60) { segments.atRisk++; atRiskValue += c.lifetimeSpend; }
    else { segments.lapsed++; lapsedValue += c.lifetimeSpend; }
    if (c.lifetimeSpend >= vipThreshold && c.orderCountLifetime >= 2) segments.vip++;
  }
  return { days, currency, orderCount: orders.length, buyerCount: customers.length, firstTime, repeat, repeatRate: customers.length ? repeat / customers.length * 100 : 0, averageOrderValue: orders.length ? revenue / orders.length : 0, averageLifetimeValue, guestOrders, revenue, capped, segments, atRiskValue, lapsedValue, vipThreshold };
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
    <s-section heading="Customer revenue"><s-heading>{money(d.revenue,d.currency)}</s-heading><s-text>{d.orderCount} orders · {d.guestOrders} guest orders without a customer profile</s-text></s-section>
    <s-section slot="aside" heading="Metric definitions"><s-paragraph>Repeat customer rate uses Shopify's lifetime numberOfOrders, not just repeat orders in the selected window. Average lifetime spend uses Shopify's customer amountSpent. This report does not yet calculate cohort retention curves or customer-level contribution margin.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
