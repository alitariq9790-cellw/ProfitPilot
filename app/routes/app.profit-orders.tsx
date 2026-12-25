import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { authenticate } from "../shopify.server";
import { getProfitSnapshot } from "../lib/profit.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const requestedRange = url.searchParams.get("range");
  const range = (["7", "30", "90", "365"].includes(requestedRange ?? "") ? requestedRange : "30") as "7" | "30" | "90" | "365";
  return getProfitSnapshot(admin, session.shop, range);
};

const money = (value: number, currency: string) => {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return value.toFixed(2) + " " + currency; }
};

export default function OrderProfitability() {
  const data = useLoaderData<typeof loader>();
  const completeOrders = data.orderContributions.filter((order: any) => order.costComplete).length;
  const incompleteOrders = data.orderContributions.length - completeOrders;
  const contributionTotal = data.orderContributions.reduce((sum: number, order: any) => sum + order.contribution, 0);
  return <s-page heading="Order-level profitability">
    <s-section>
      <s-paragraph>Estimated order contribution after net product sales, customer-paid shipping, known COGS, order-linked shipping charges, direct payment fees, and allocated advertising/unlinked payment fees. Allocations are estimates, not verified order-level ad attribution. Other unlinked overhead, taxes and duties are excluded.</s-paragraph>
      <s-stack direction="inline" gap="small">
        <s-button href="/app/profit-orders?range=7" variant={data.rangeDays === 7 ? "primary" : "secondary"}>7 days</s-button>
        <s-button href="/app/profit-orders?range=30" variant={data.rangeDays === 30 ? "primary" : "secondary"}>30 days</s-button>
        <s-button href="/app/profit-orders?range=90" variant={data.rangeDays === 90 ? "primary" : "secondary"}>90 days</s-button>
        <s-button href="/app/profit-orders?range=365" variant={data.rangeDays === 365 ? "primary" : "secondary"}>12 months</s-button>
      </s-stack>
    </s-section>
    <s-section heading="Data confidence and coverage">
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Product cost coverage"><s-heading>{data.profitDataQuality.costCoveragePercent == null ? "Unavailable" : data.profitDataQuality.costCoveragePercent.toFixed(1) + "%"}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Orders with complete COGS"><s-heading>{completeOrders} / {data.orderContributions.length}</s-heading></s-section></s-grid-item>
      </s-grid>
      <s-banner tone={data.profitDataQuality.status === "Good source coverage" ? "success" : "warning"}>{data.profitDataQuality.status}. This measures source coverage, not audited accounting accuracy.</s-banner>
      {data.profitDataQuality.issues.map((issue: string) => <s-paragraph key={issue}>• {issue}</s-paragraph>)}
      {data.reachedSafetyLimit && <s-banner tone="warning">The order query reached its safety limit; this period may be incomplete.</s-banner>}
    </s-section>
    <s-section heading="Order contribution ranking">
      <s-text>{data.orderContributions.length} orders · {completeOrders} complete-cost estimates · {incompleteOrders} incomplete-cost estimates · {money(contributionTotal, data.currency)} combined estimated contribution</s-text>
      {data.orderContributions.length === 0 ? <s-paragraph>No orders found in this period.</s-paragraph> : <s-table>
        <s-table-header-row>
          <s-table-header listSlot="primary">Order</s-table-header><s-table-header>Date</s-table-header><s-table-header>Net sales</s-table-header><s-table-header>COGS</s-table-header><s-table-header>Ad allocation</s-table-header><s-table-header>Shipping cost</s-table-header><s-table-header>Payment fees</s-table-header><s-table-header>Contribution</s-table-header><s-table-header>Margin</s-table-header><s-table-header>Data status</s-table-header>
        </s-table-header-row>
        <s-table-body>{data.orderContributions.map((order: any) => <s-table-row key={order.id}>
          <s-table-cell>{order.name}</s-table-cell>
          <s-table-cell>{new Date(order.createdAt).toLocaleDateString()}</s-table-cell>
          <s-table-cell>{money(order.revenue + order.shippingRevenue, data.currency)}</s-table-cell>
          <s-table-cell>{order.costComplete ? money(order.cogs, data.currency) : "Incomplete"}</s-table-cell>
          <s-table-cell>{money(order.allocatedAdvertising, data.currency)}</s-table-cell>
          <s-table-cell>{money(order.linkedShippingCost, data.currency)}</s-table-cell>
          <s-table-cell>{money(order.directPaymentFees + order.allocatedPaymentFees, data.currency)}</s-table-cell>
          <s-table-cell>{money(order.contribution, data.currency)}</s-table-cell>
          <s-table-cell>{order.margin == null ? "—" : order.margin.toFixed(1) + "%"}</s-table-cell>
          <s-table-cell>{order.costComplete ? "COGS covered" : order.missingCostUnits + " units missing cost"}</s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table>}
    </s-section>
    <s-section slot="aside" heading="Important limitations">
      <s-paragraph>Advertising and unlinked payment fees are allocated by each order's share of net sales. This is a blended estimate, not proof that a specific campaign caused an order.</s-paragraph>
      <s-paragraph>Historical COGS may use the first unit cost observed by ProfitPilot, not a verified historical inventory valuation. Missing costs are not guessed.</s-paragraph>
      <s-paragraph>Contribution excludes unlinked overhead, taxes, duties and any costs not recorded or synchronized. Use this to find orders for review, not as a tax or accounting statement.</s-paragraph>
    </s-section>
  </s-page>;
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
