import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const requestedRange = url.searchParams.get("range");
  const range = (["7", "30", "90", "365"].includes(requestedRange ?? "") ? requestedRange : "30") as "7" | "30" | "90" | "365";
  return getProfitSnapshot(admin, session.shop, range);
};
function money(value: number, currency: string) { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
export default function ProductProfitability() {
  const data = useLoaderData<typeof loader>();
  return <s-page heading="Product profitability">
    <s-section><s-paragraph>Product variants are ranked by sales from the last {data.rangeDays} days. ProfitPilot calculates gross profit from net product sales and known product costs, then estimates product contribution after allocating shipping revenue and recorded store expenses (including Meta Ads spend when synced) by each product's share of revenue. This allocation is not SKU-level carrier, payment-gateway or ad attribution. Products with missing unit costs do not receive a net-profit figure.</s-paragraph></s-section>
    <s-section heading="Reporting period"><s-stack direction="inline" gap="small"><s-button href="/app/products?range=7" variant={data.rangeDays === 7 ? "primary" : "secondary"}>7 days</s-button><s-button href="/app/products?range=30" variant={data.rangeDays === 30 ? "primary" : "secondary"}>30 days</s-button><s-button href="/app/products?range=90" variant={data.rangeDays === 90 ? "primary" : "secondary"}>90 days</s-button><s-button href="/app/products?range=365" variant={data.rangeDays === 365 ? "primary" : "secondary"}>12 months</s-button></s-stack></s-section>
    <s-section heading="Product performance">
      {data.products.length === 0 ? <s-paragraph>No order data is available for this period.</s-paragraph> : <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Product</s-table-header><s-table-header>Units sold</s-table-header><s-table-header>Sales</s-table-header><s-table-header>Known COGS</s-table-header><s-table-header>Gross profit</s-table-header><s-table-header>Allocated shipping revenue</s-table-header><s-table-header>Allocated expenses</s-table-header><s-table-header>Net contribution</s-table-header><s-table-header>Net margin</s-table-header></s-table-header-row>
        <s-table-body>{data.products.map((p: {id: string; title: string; variantTitle: string; units: number; revenue: number; cost: number; profit: number; allocatedShippingRevenue: number; allocatedExpenses: number; netProfit: number | null; netMargin: number | null; missingCostUnits: number}) => <s-table-row key={p.id}><s-table-cell>{p.title}{p.variantTitle ? ` · ${p.variantTitle}` : ""}</s-table-cell><s-table-cell>{p.units}</s-table-cell><s-table-cell>{money(p.revenue, data.currency)}</s-table-cell><s-table-cell>{money(p.cost, data.currency)}</s-table-cell><s-table-cell>{p.missingCostUnits ? "Incomplete" : money(p.profit, data.currency)}</s-table-cell><s-table-cell>{money(p.allocatedShippingRevenue, data.currency)}</s-table-cell><s-table-cell>{money(p.allocatedExpenses, data.currency)}</s-table-cell><s-table-cell>{p.netProfit == null ? "Incomplete cost" : money(p.netProfit, data.currency)}</s-table-cell><s-table-cell>{p.netMargin == null ? "Add missing costs" : `${p.netMargin.toFixed(1)}%`}</s-table-cell></s-table-row>)}</s-table-body>
      </s-table>}
    </s-section>
    <s-section slot="aside" heading="How to read this"><s-paragraph>Gross profit means product sales less known inventory unit costs. Net contribution allocates customer-paid shipping revenue and recorded store expenses by each product's share of net product sales. It is a management estimate, not actual SKU-level shipping labels, payment fees or ad attribution. Missing product costs are never guessed.</s-paragraph></s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
