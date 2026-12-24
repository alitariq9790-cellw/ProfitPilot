import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { buildAttributionDemoReport } from "../lib/attribution-demo.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  await authenticate.admin(request);
  return buildAttributionDemoReport();
};

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

export default function AttributionDemo() {
  const d = useLoaderData<typeof loader>();
  return <s-page heading="Attribution demo mode">
    <s-section>
      <s-banner tone="info">Demo data only — these sample orders, journeys and campaign costs are generated locally for this report. Nothing is written to your Shopify store, attribution tables, or marketing spend records.</s-banner>
      <s-paragraph>Use this sandbox to verify attribution calculations before connecting real marketing campaigns. The sample contains six orders, twelve campaign touchpoints and four campaigns. All amounts are illustrative USD values.</s-paragraph>
      <s-button href="/app/attribution">Return to live attribution</s-button>
    </s-section>
    <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
      <s-grid-item><s-section heading="Sample revenue"><s-heading>{money(d.totalRevenue,d.currency)}</s-heading><s-text>{d.orderCount} demo orders</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Sample marketing spend"><s-heading>{money(d.totalSpend,d.currency)}</s-heading><s-text>Four demo campaigns</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Blended ROAS"><s-heading>{d.blendedRoas?.toFixed(2)}x</s-heading><s-text>Revenue divided by demo spend</s-text></s-section></s-grid-item>
      <s-grid-item><s-section heading="Recorded touchpoints"><s-heading>{d.touchpointCount}</s-heading><s-text>Across {d.orderCount} linked journeys</s-text></s-section></s-grid-item>
    </s-grid>
    <s-section heading="Attribution model comparison">
      <s-paragraph>Each model allocates the same total demo revenue using a different crediting rule. The weighted model uses 40% first, 20% middle and 40% last touch; for two-touch journeys, first and last weights are normalized.</s-paragraph>
      <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Model</s-table-header><s-table-header>Attributed revenue</s-table-header></s-table-header-row>
        <s-table-body>
          <s-table-row><s-table-cell>First touch</s-table-cell><s-table-cell>{money(d.modelTotals.firstTouchRevenue,d.currency)}</s-table-cell></s-table-row>
          <s-table-row><s-table-cell>Last touch</s-table-cell><s-table-cell>{money(d.modelTotals.lastTouchRevenue,d.currency)}</s-table-cell></s-table-row>
          <s-table-row><s-table-cell>Linear</s-table-cell><s-table-cell>{money(d.modelTotals.linearRevenue,d.currency)}</s-table-cell></s-table-row>
          <s-table-row><s-table-cell>Weighted positional</s-table-cell><s-table-cell>{money(d.modelTotals.weightedRevenue,d.currency)}</s-table-cell></s-table-row>
        </s-table-body>
      </s-table>
    </s-section>
    <s-section heading="Campaign performance">
      <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Campaign</s-table-header><s-table-header>First touch</s-table-header><s-table-header>Last touch</s-table-header><s-table-header>Linear</s-table-header><s-table-header>Weighted</s-table-header><s-table-header>Spend</s-table-header><s-table-header>Linear ROAS</s-table-header></s-table-header-row>
        <s-table-body>{d.campaigns.map((row) => <s-table-row key={row.key}>
          <s-table-cell>{row.channel} · {row.campaign}</s-table-cell>
          <s-table-cell>{money(row.firstTouchRevenue,d.currency)}</s-table-cell>
          <s-table-cell>{money(row.lastTouchRevenue,d.currency)}</s-table-cell>
          <s-table-cell>{money(row.linearRevenue,d.currency)}</s-table-cell>
          <s-table-cell>{money(row.weightedRevenue,d.currency)}</s-table-cell>
          <s-table-cell>{money(row.spend,d.currency)}</s-table-cell>
          <s-table-cell>{row.linearRoas?.toFixed(2)}x</s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table>
    </s-section>
    <s-section heading="Sample customer journeys">
      <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Demo order</s-table-header><s-table-header>Journey</s-table-header><s-table-header>Touchpoints</s-table-header><s-table-header>Revenue</s-table-header></s-table-header-row>
        <s-table-body>{d.journeys.map((journey) => <s-table-row key={journey.id}>
          <s-table-cell>{journey.id}</s-table-cell><s-table-cell>{journey.path}</s-table-cell>
          <s-table-cell>{journey.touchCount}</s-table-cell><s-table-cell>{money(journey.revenue,d.currency)}</s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table>
    </s-section>
    <s-section slot="aside" heading="What this validates">
      <s-paragraph>Checks first-touch, last-touch, linear and configurable positional allocation; campaign-level aggregation; revenue conservation; spend matching; and indicative ROAS calculations.</s-paragraph>
      <s-paragraph>It does not validate Shopify pixel installation, consent handling, browser event delivery, real order identity matching, ad platform APIs, or actual campaign spend reconciliation. Those still require a connected development store and test traffic.</s-paragraph>
    </s-section>
  </s-page>;
}

export const headers: HeadersFunction = (args) => boundary.headers(args);
