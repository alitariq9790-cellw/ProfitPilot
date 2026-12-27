import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const requestedRange = url.searchParams.get("range");
  const range = (["7", "30", "90", "365"].includes(requestedRange ?? "") ? requestedRange : "30") as "7" | "30" | "90" | "365";
  const snapshot = await getProfitSnapshot(admin, session.shop, range);
  const rawUplift = Number(url.searchParams.get("priceUplift") ?? 5);
  const priceUpliftPercent = Number.isFinite(rawUplift) ? Math.max(0, Math.min(50, rawUplift)) : 5;
  return { ...snapshot, priceUpliftPercent };
};

type DashboardOrderRow = { id: string; name: string; createdAt: string | Date; revenue: number; shippingRevenue: number; costComplete: boolean; cogs: number; missingCostUnits: number; linkedShippingCost: number; allocatedAdvertising: number; directPaymentFees: number; allocatedPaymentFees: number; contribution: number; margin: number | null };
type DashboardProductRow = { id: string; title: string; units: number; revenue: number; profit: number; missingCostUnits: number; netProfit: number | null; netMargin: number | null };

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

export default function ProfitDashboard() {
  const data = useLoaderData<typeof loader>();
  const totalNetRevenue = data.revenue + data.shippingRevenue;
  const margin = totalNetRevenue > 0 ? (data.estimatedProfit / totalNetRevenue) * 100 : 0;
  const adShare = data.revenue > 0 ? (data.adSpend / data.revenue) * 100 : 0;
  const lossMakingOrders = data.orderContributions.filter((order: DashboardOrderRow) => order.contribution < 0);
  const negativeOrderContribution = lossMakingOrders.reduce((total: number, order: DashboardOrderRow) => total + order.contribution, 0);
  const allProfitLeakProducts = data.products
    .filter((product: DashboardProductRow) => product.netProfit != null && (product.netProfit < 0 || (product.netMargin != null && product.netMargin < 10)))
    .sort((a: DashboardProductRow, b: DashboardProductRow) => (a.netProfit ?? 0) - (b.netProfit ?? 0));
  const profitLeakProducts = allProfitLeakProducts.slice(0, 10);
  const incompleteProductCosts = data.products.filter((product: DashboardProductRow) => product.missingCostUnits > 0).length;
  const scenarioRevenueLift = data.revenue * data.priceUpliftPercent / 100;
  const scenarioProfit = data.estimatedProfit + scenarioRevenueLift;
  const scenarioRevenue = totalNetRevenue + scenarioRevenueLift;
  const scenarioMargin = scenarioRevenue > 0 ? (scenarioProfit / scenarioRevenue) * 100 : 0;
  const averageOrderValue = data.orderCount > 0 ? data.revenue / data.orderCount : 0;
  const grossProfit = data.revenue - data.cogs;
  const grossMargin = data.revenue > 0 ? grossProfit / data.revenue * 100 : 0;
  const refundRate = data.grossProductSales > 0 ? data.refundedProductSales / data.grossProductSales * 100 : 0;
  const cogsRate = data.revenue > 0 ? data.cogs / data.revenue * 100 : 0;
  const expenseRate = data.revenue > 0 ? data.expenseTotal / data.revenue * 100 : 0;
  const topProductsByNet = [...data.products].filter((p: DashboardProductRow) => p.netProfit != null).sort((a: DashboardProductRow, b: DashboardProductRow) => (b.netProfit ?? 0) - (a.netProfit ?? 0)).slice(0, 5);
  return (
    <s-page heading="Profit dashboard">
      <s-section>
        <s-stack direction="inline" gap="base" alignItems="center">
          <s-badge tone="success">Shop connected</s-badge>
          <s-text color="subdued">{data.shop} · Last {data.rangeDays} days · {data.currency}</s-text>
        </s-stack>
        <s-paragraph>Product sales are calculated from discounted order lines less refunded product-line subtotals. Shipping charged to customers is shown separately. Actual carrier charges and payment processing fees must be entered under Expenses unless connected through a supported integration. Product costs are saved per order line; older backfills are first-seen estimates, not verified historical purchase costs.</s-paragraph>
        <s-stack direction="inline" gap="small">
          <s-button href="/app?range=7" variant={data.rangeDays === 7 ? "primary" : "secondary"}>7 days</s-button>
          <s-button href="/app?range=30" variant={data.rangeDays === 30 ? "primary" : "secondary"}>30 days</s-button>
          <s-button href="/app?range=90" variant={data.rangeDays === 90 ? "primary" : "secondary"}>90 days</s-button>
          <s-button href="/app?range=365" variant={data.rangeDays === 365 ? "primary" : "secondary"}>12 months</s-button>
        </s-stack>
      </s-section>
      {data.hasApiErrors && <s-section><s-banner tone="warning" heading="Some Shopify data could not be loaded">Check app permissions and Shopify API access.</s-banner></s-section>}
      <s-section heading="Executive performance overview">
        <s-paragraph>Start with the three numbers that matter most: what the store sold, what marketing cost, and what remained after recorded costs. Each panel links to its deeper workspace.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(3, minmax(0, 1fr))" gap="base">
          <s-grid-item>
            <s-box border="base" borderRadius="base" padding="base">
              <s-stack direction="block" gap="small" alignItems="center">
                <s-text color="subdued">Sales</s-text>
                <s-heading>{money(data.revenue, data.currency)}</s-heading>
                <s-text color="subdued">Net product sales · {data.orderCount} orders</s-text>
                <s-divider />
                <s-text>Gross product sales: {money(data.grossProductSales, data.currency)}</s-text>
                <s-text>Product refunds: −{money(data.refundedProductSales, data.currency)}</s-text>
                <s-text>Shipping collected: {money(data.shippingRevenue, data.currency)}</s-text>
                <s-button href="/app/reports">Explore sales &amp; reports</s-button>
              </s-stack>
            </s-box>
          </s-grid-item>
          <s-grid-item>
            <s-box border="base" borderRadius="base" padding="base">
              <s-stack direction="block" gap="small" alignItems="center">
                <s-text color="subdued">Marketing spend</s-text>
                <s-heading>{money(data.adSpend, data.currency)}</s-heading>
                <s-text color="subdued">{adShare.toFixed(1)}% of net product sales</s-text>
                <s-divider />
                <s-text>Spend source: {data.adSpendSource}</s-text>
                <s-text>Spend per order: {data.orderCount > 0 ? money(data.adSpend / data.orderCount, data.currency) : money(0, data.currency)}</s-text>
                <s-text>ROAS: {data.adSpend > 0 ? (data.revenue / data.adSpend).toFixed(2) + "x" : "Not available"}</s-text>
                <s-button href="/app/marketing">Explore marketing analytics</s-button>
              </s-stack>
            </s-box>
          </s-grid-item>
          <s-grid-item>
            <s-box border="base" borderRadius="base" padding="base">
              <s-stack direction="block" gap="small" alignItems="center">
                <s-text color="subdued">Profit bridge</s-text>
                <s-heading>{money(data.estimatedProfit, data.currency)}</s-heading>
                <s-text color="subdued">{margin.toFixed(1)}% estimated margin on net sales + shipping</s-text>
                <s-divider />
                <s-text>Net sales + shipping: {money(totalNetRevenue, data.currency)}</s-text>
                <s-text>Known product costs: −{money(data.cogs, data.currency)}</s-text>
                <s-text>Recorded expenses: −{money(data.expenseTotal, data.currency)}</s-text>
                <s-button href="/app/profit-orders">Explore profit bridge</s-button>
              </s-stack>
            </s-box>
          </s-grid-item>
        </s-grid>
        <s-text color="subdued">Reporting window: last {data.rangeDays} days. Marketing ROAS here is blended net product sales divided by the currently available advertising spend; it is not incrementality or attributed ROAS. Profit excludes costs that have not been recorded.</s-text>
      </s-section>
      <s-section heading="Risk & Opportunity Engine"><s-paragraph>Spot business concentration, simulate pricing decisions, recover cash trapped in slow inventory and manage AI recommendations.</s-paragraph><s-button href="/app/risk-opportunity" variant="primary">Open Risk &amp; Opportunity Engine</s-button></s-section>
      <s-section heading="Store health scorecard">
        <s-paragraph>A deeper operating view of the selected reporting period. Ratios use net product sales unless stated otherwise.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(3, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Average order value</s-text><s-heading>{money(averageOrderValue, data.currency)}</s-heading><s-text color="subdued">Net product sales ÷ orders</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Gross profit</s-text><s-heading>{money(grossProfit, data.currency)}</s-heading><s-text color="subdued">{grossMargin.toFixed(1)}% gross margin</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Refund rate</s-text><s-heading>{refundRate.toFixed(1)}%</s-heading><s-text color="subdued">Refunded product sales ÷ gross product sales</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">COGS ratio</s-text><s-heading>{cogsRate.toFixed(1)}%</s-heading><s-text color="subdued">Known COGS ÷ net product sales</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Expense ratio</s-text><s-heading>{expenseRate.toFixed(1)}%</s-heading><s-text color="subdued">Recorded expenses ÷ net product sales</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Orders with losses</s-text><s-heading>{lossMakingOrders.length}</s-heading><s-text color="subdued">Negative estimated contribution</s-text></s-box></s-grid-item>
        </s-grid>
      </s-section>
      <s-section heading="Management insights and next actions">
        {data.insights.length === 0 ? <s-banner tone="info">More Shopify history and recorded costs will make operating insights more useful.</s-banner> : data.insights.map((insight: string, index: number) => <s-banner key={index} tone={insight.toLowerCase().includes("negative") || insight.toLowerCase().includes("exceed") ? "warning" : "info"}>{insight}</s-banner>)}
        <s-stack direction="inline" gap="small">
          <s-button href="/app/expenses">Review operating expenses</s-button>
          <s-button href="/app/products">Review product margins</s-button>
          <s-button href="/app/inventory">Review inventory</s-button>
        </s-stack>
      </s-section>
      <s-section heading="Historical performance trend">
        <s-paragraph>Daily saved snapshots for this reporting window. Each point reflects the dashboard calculation captured on that date; older history appears as daily snapshots accumulate.</s-paragraph>
        {data.trendSnapshots.length < 2 ? <s-banner tone="info">Your trend history is starting. Return after another daily snapshot has been saved to compare performance over time.</s-banner> : <s-table>
          <s-table-header-row>
            <s-table-header listSlot="primary">Snapshot date</s-table-header>
            <s-table-header>Net product sales</s-table-header>
            <s-table-header>Estimated profit</s-table-header>
            <s-table-header>Margin</s-table-header>
            <s-table-header>Refund rate</s-table-header>
          </s-table-header-row>
          <s-table-body>
            {data.trendSnapshots.map((point: { snapshotDate: string; revenue: number; estimatedProfit: number; margin: number; refundRate: number }) => <s-table-row key={point.snapshotDate}>
              <s-table-cell>{new Date(point.snapshotDate).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" })}</s-table-cell>
              <s-table-cell>{money(point.revenue, data.currency)}</s-table-cell>
              <s-table-cell>{money(point.estimatedProfit, data.currency)}</s-table-cell>
              <s-table-cell>{point.margin.toFixed(1)}%</s-table-cell>
              <s-table-cell>{(point.refundRate * 100).toFixed(1)}%</s-table-cell>
            </s-table-row>)}
          </s-table-body>
        </s-table>}
        <s-text color="subdued">Snapshots are stored separately for each selected range (7, 30, 90 or 365 days). This is a history of rolling-window snapshots, not a daily transaction ledger.</s-text>
      </s-section>
      <s-section heading="Expense allocation and cost pressure">
        <s-paragraph>Recorded expenses by category. Percentages compare each category with net product sales; they are not accounting expense ratios when data is incomplete.</s-paragraph>
        {data.expenseBreakdown.length === 0 ? <s-banner tone="info">No expenses are recorded in this period. Add advertising, shipping, payment fees and operating costs to complete the profit picture.</s-banner> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Cost category</s-table-header><s-table-header>Amount</s-table-header><s-table-header>Share of sales</s-table-header></s-table-header-row>
          <s-table-body>{data.expenseBreakdown.map((item: {category: string; amount: number}) => <s-table-row key={item.category}><s-table-cell>{item.category}</s-table-cell><s-table-cell>{money(item.amount, data.currency)}</s-table-cell><s-table-cell>{data.revenue > 0 ? (item.amount / data.revenue * 100).toFixed(1) + "%" : "—"}</s-table-cell></s-table-row>)}</s-table-body>
        </s-table>}
        <s-stack direction="inline" gap="small"><s-button href="/app/expenses">Manage expenses</s-button><s-button href="/app/marketing">Open marketing spend</s-button></s-stack>
      </s-section>
      <s-section heading="Highest-contribution products">
        <s-paragraph>Ranks products by estimated net contribution after allocated recorded store expenses. Products with missing unit costs are excluded from this ranking.</s-paragraph>
        {topProductsByNet.length === 0 ? <s-banner tone="info">No products have complete enough cost data for a net-contribution ranking yet. Add unit costs in Shopify.</s-banner> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Product</s-table-header><s-table-header>Units</s-table-header><s-table-header>Net contribution</s-table-header><s-table-header>Net margin</s-table-header></s-table-header-row>
          <s-table-body>{topProductsByNet.map((product: DashboardProductRow) => <s-table-row key={product.id}><s-table-cell>{product.title}</s-table-cell><s-table-cell>{product.units}</s-table-cell><s-table-cell>{money(product.netProfit ?? 0, data.currency)}</s-table-cell><s-table-cell>{product.netMargin == null ? "—" : product.netMargin.toFixed(1) + "%"}</s-table-cell></s-table-row>)}</s-table-body>
        </s-table>}
        <s-button href="/app/products">Open full product profitability</s-button>
      </s-section>
      <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
        <s-grid-item><s-section heading="Revenue"><s-heading>{money(data.revenue, data.currency)}</s-heading><s-text color="subdued">{data.orderCount} orders loaded</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated profit (recorded costs)"><s-heading>{money(data.estimatedProfit, data.currency)}</s-heading><s-text color="subdued">{margin.toFixed(1)}% estimated margin</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Product costs"><s-heading>{money(data.cogs, data.currency)}</s-heading><s-text color="subdued">Known inventory unit costs</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Refunded product sales"><s-heading>{money(data.refundedProductSales, data.currency)}</s-heading><s-text color="subdued">Refunded product-line subtotals</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Shipping charged"><s-heading>{money(data.shippingRevenue, data.currency)}</s-heading><s-text color="subdued">Shipping charged on orders, before shipping refunds/costs</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Recorded expenses"><s-heading>{money(data.expenseTotal, data.currency)}</s-heading><s-text color="subdued">{data.expenseCount} entries</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Advertising spend"><s-heading>{money(data.adSpend, data.currency)}</s-heading><s-text color="subdued">{adShare.toFixed(1)}% of revenue · {data.adSpendSource}</s-text></s-section></s-grid-item>
        <s-grid-item><s-section heading="Profit after recorded costs"><s-heading>{money(data.estimatedProfit, data.currency)}</s-heading><s-text color="subdued">Net product sales + shipping revenue − known product costs − recorded expenses</s-text></s-section></s-grid-item>
      </s-grid>
      <s-section heading="Pricing what-if simulator">
        <s-paragraph>Estimate the effect of a price increase while holding order volume, product mix, refunds, unit costs and recorded expenses constant. This is a simple sensitivity scenario, not a demand or elasticity forecast.</s-paragraph>
        <Form method="get">
          <input type="hidden" name="range" value={String(data.rangeDays)} />
          <s-stack direction="inline" gap="base" alignItems="end">
            <s-box>
              <label htmlFor="priceUplift">Average price increase (%)</label>
              <input id="priceUplift" name="priceUplift" type="number" defaultValue={data.priceUpliftPercent} min={0} max={50} step={0.5} />
            </s-box>
            <s-button type="submit" variant="primary">Run scenario</s-button>
          </s-stack>
        </Form>
        <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-section heading="Estimated additional revenue"><s-heading>{money(scenarioRevenueLift, data.currency)}</s-heading><s-text>At {data.priceUpliftPercent.toFixed(1)}% higher prices</s-text></s-section></s-grid-item>
          <s-grid-item><s-section heading="Scenario profit"><s-heading>{money(scenarioProfit, data.currency)}</s-heading><s-text>{scenarioMargin.toFixed(1)}% estimated margin</s-text></s-section></s-grid-item>
        </s-grid>
        <s-text color="subdued">Assumes no change in conversion, units sold, discounts, refunds, shipping, payment fees or ad spend. Real outcomes may be materially different.</s-text>
      </s-section>
      <s-section heading="Profit calculation">
        <s-stack direction="block" gap="small">
          <s-text>Gross product sales after discounts: {money(data.grossProductSales, data.currency)}</s-text>
          <s-text>Less successfully processed product refunds: −{money(data.refundedProductSales, data.currency)}</s-text>
          <s-text>Net product sales: {money(data.revenue, data.currency)}</s-text>
          <s-text>Customer-paid shipping after shipping refunds: {money(data.shippingRevenue, data.currency)}</s-text>
          <s-text>Less known product costs: −{money(data.cogs, data.currency)}</s-text>
          <s-text>Less recorded expenses and synced Meta spend: −{money(data.expenseTotal, data.currency)}</s-text>
          <s-divider /><s-heading>Estimated profit from recorded costs: {money(data.estimatedProfit, data.currency)}</s-heading>
        </s-stack>
      </s-section>
      <s-section heading="Profit data coverage">
        <s-stack direction="block" gap="small">
          <s-badge tone={data.profitDataQuality.status === "Good source coverage" ? "success" : "warning"}>{data.profitDataQuality.status}</s-badge>
          <s-text>Known product-cost coverage: {data.profitDataQuality.costCoveragePercent == null ? "Not measurable" : `${data.profitDataQuality.costCoveragePercent.toFixed(1)}%`}</s-text>
          <s-text>Units with known cost: {data.profitDataQuality.knownCostUnits} / {data.profitDataQuality.totalCogsUnits}</s-text>
          <s-text>Refund data: {data.profitDataQuality.refundStatus}</s-text>
          <s-text>Expense data: {data.profitDataQuality.expenseStatus}</s-text>
          {data.profitDataQuality.issues.map((issue: string) => <s-banner key={issue} tone="warning">{issue}</s-banner>)}
          <s-paragraph>{data.profitDataQuality.disclaimer}</s-paragraph>
        </s-stack>
      </s-section>
      <s-section heading="Profit alerts">
        {data.refundDataIncomplete && <s-banner tone="warning" heading="Refund data needs review">Some refunds could not be confirmed as fully processed, or Shopify returned a page limit. They are not silently deducted from sales. Check the affected orders in Shopify before relying on the estimate.</s-banner>}
        {data.alerts.length === 0 ? <s-banner tone="success" heading="No rule-based alerts">No issues were detected from the data currently available. This does not confirm that every business cost has been included.</s-banner> : data.alerts.map((alert: {title: string; severity: string; detail: string}) => <s-banner key={alert.title} tone={alert.severity === "critical" ? "critical" : "warning"} heading={alert.title}>{alert.detail}</s-banner>)}
      </s-section>
      <s-section heading="Profit leak monitor">
        <s-paragraph>Highlights orders with negative estimated contribution and products with negative or under-10% net margin. These are prioritization signals based on currently recorded costs, not accounting adjustments.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(2, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-box border="base" borderRadius="base" padding="base">
            <s-text color="subdued">Loss-making orders</s-text>
            <s-heading>{lossMakingOrders.length}</s-heading>
            <s-text color="subdued">Among {data.orderContributions.length} orders with contribution estimates</s-text>
          </s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base">
            <s-text color="subdued">Combined negative contribution</s-text>
            <s-heading>{money(negativeOrderContribution, data.currency)}</s-heading>
            <s-text color="subdued">Before unallocated operating overhead</s-text>
          </s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base">
            <s-text color="subdued">Products needing margin review</s-text>
            <s-heading>{allProfitLeakProducts.length}</s-heading>
            <s-text color="subdued">Negative or below 10% estimated net margin</s-text>
          </s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base">
            <s-text color="subdued">Products with incomplete costs</s-text>
            <s-heading>{incompleteProductCosts}</s-heading>
            <s-text color="subdued">Profitability may be understated or overstated</s-text>
          </s-box></s-grid-item>
        </s-grid>
        {profitLeakProducts.length === 0 ? <s-banner tone="success">No low-margin or loss-making products were identified among products with complete cost calculations.</s-banner> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Product to review</s-table-header><s-table-header>Estimated net profit</s-table-header><s-table-header>Net margin</s-table-header><s-table-header>Units</s-table-header></s-table-header-row>
          <s-table-body>{profitLeakProducts.map((product: DashboardProductRow) => <s-table-row key={product.id}>
            <s-table-cell>{product.title}</s-table-cell>
            <s-table-cell>{money(product.netProfit ?? 0, data.currency)}</s-table-cell>
            <s-table-cell>{product.netMargin == null ? "Incomplete" : `${product.netMargin.toFixed(1)}%`}</s-table-cell>
            <s-table-cell>{product.units}</s-table-cell>
          </s-table-row>)}</s-table-body>
        </s-table>}
        {lossMakingOrders.length > 0 && <s-banner tone="warning" heading="Review loss-making orders">Some orders have negative estimated contribution after known COGS, linked shipping, allocated advertising and payment fees. Verify missing costs, discounts, returns and allocated costs before taking action.</s-banner>}
      </s-section>
      <s-section heading="Product profit intelligence"><s-paragraph>{data.productProfitMethod} Meta advertising source: {data.adSpendSource}. Store margin comparison becomes available after at least two separate daily snapshots have been recorded for this reporting range.</s-paragraph></s-section>
      <s-section heading="Order-level contribution profit">
        <s-paragraph>{data.orderContributionMethod} General unlinked operating overhead is not included in this order-level view. Advertising and unlinked payment fees are allocated by each order's share of net product revenue.</s-paragraph>
        {data.orderContributions.length === 0 ? <s-paragraph>No order contributions are available for this period.</s-paragraph> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Order</s-table-header><s-table-header>Net sales</s-table-header><s-table-header>COGS</s-table-header><s-table-header>Shipping cost</s-table-header><s-table-header>Ad allocation</s-table-header><s-table-header>Payment fees</s-table-header><s-table-header>Contribution</s-table-header><s-table-header>Margin</s-table-header></s-table-header-row>
          <s-table-body>{data.orderContributions.slice(0, 30).map((order: DashboardOrderRow) => <s-table-row key={order.id}>
            <s-table-cell><s-stack direction="block" gap="none"><s-text>{order.name}</s-text><s-text color="subdued">{new Date(order.createdAt).toLocaleDateString()}</s-text></s-stack></s-table-cell>
            <s-table-cell>{money(order.revenue + order.shippingRevenue, data.currency)}</s-table-cell>
            <s-table-cell>{order.costComplete ? money(order.cogs, data.currency) : `Incomplete · ${order.missingCostUnits} units`}</s-table-cell>
            <s-table-cell>{money(order.linkedShippingCost, data.currency)}</s-table-cell>
            <s-table-cell>{money(order.allocatedAdvertising, data.currency)}</s-table-cell>
            <s-table-cell>{money(order.directPaymentFees + order.allocatedPaymentFees, data.currency)}</s-table-cell>
            <s-table-cell>{money(order.contribution, data.currency)}</s-table-cell>
            <s-table-cell>{order.margin == null ? "—" : `${order.margin.toFixed(1)}%`}</s-table-cell>
          </s-table-row>)}</s-table-body>
        </s-table>}
        <s-paragraph>Orders are sorted by estimated contribution, highest first. The table includes the 30 highest-contribution orders in the selected date range; use the cost-completeness indicator before comparing orders.</s-paragraph>
      </s-section>
      <s-section heading="Top products by sales">
        {data.products.length === 0 ? <s-paragraph>No orders found in the last 30 days.</s-paragraph> : <s-table>
          <s-table-header-row><s-table-header listSlot="primary">Product</s-table-header><s-table-header>Units</s-table-header><s-table-header>Sales</s-table-header><s-table-header>Gross profit</s-table-header><s-table-header>Allocated net profit</s-table-header><s-table-header>Net margin</s-table-header></s-table-header-row>
          <s-table-body>{data.products.slice(0, 8).map((product: DashboardProductRow) => <s-table-row key={product.id}><s-table-cell>{product.title}</s-table-cell><s-table-cell>{product.units}</s-table-cell><s-table-cell>{money(product.revenue, data.currency)}</s-table-cell><s-table-cell>{product.missingCostUnits ? "Incomplete cost" : money(product.profit, data.currency)}</s-table-cell><s-table-cell>{product.netProfit == null ? "Incomplete cost" : money(product.netProfit, data.currency)}</s-table-cell><s-table-cell>{product.netMargin == null ? "Incomplete" : `${product.netMargin.toFixed(1)}%`}</s-table-cell></s-table-row>)}</s-table-body>
        </s-table>}
      </s-section>
      <s-section heading="Refund and return reconciliation">
        <s-stack direction="block" gap="small">
          <s-text>Successfully processed product refunds: {money(data.refundedProductSales, data.currency)}</s-text>
          <s-text>Successfully processed shipping refunds: {money(data.refundedShipping, data.currency)}</s-text>
          <s-text>Refund reconciliation status: {data.refundDataIncomplete ? "Review required" : "No incomplete refunds detected in the loaded orders"}</s-text>
          <s-paragraph>Refunded product quantities marked NO_RESTOCK remain in cost of goods sold because the merchant did not return those units to inventory. Returned/restocked quantities are excluded from retained-unit COGS. Shopify refund transactions must be successful before the refund is deducted from sales.</s-paragraph>
        </s-stack>
      </s-section>
      <s-section heading="Shopify reconciliation check">
        <s-stack direction="block" gap="small">
          <s-text>Our net product sales: {money(data.revenue, data.currency)}</s-text>
          <s-text>Shopify current order subtotal benchmark: {money(data.shopifySubtotalBenchmark, data.currency)}</s-text>
          <s-text>Difference: {money(data.revenueVariance, data.currency)}</s-text>
          <s-paragraph>A difference can occur because Shopify's current subtotal and this app's refunded-line calculation use different refund and order-edit treatment. Compare the same dates and timezone in Shopify Analytics before relying on the estimate.</s-paragraph>
        </s-stack>
      </s-section>
      <s-section heading="Profit data quality">
        <s-stack direction="block" gap="small">
          <s-text>Orders included: {data.orderCount}</s-text>
          <s-text>Cancelled orders excluded: {data.skippedCancelledOrders}</s-text>
          <s-text>Order lines without a known unit cost: {data.missingCostLines}</s-text>
          <s-text>Units without a known unit cost: {data.missingCostUnits}</s-text>
          <s-text>Known-cost unit coverage: {data.profitDataQuality.costCoveragePercent == null ? "Not measurable" : `${data.profitDataQuality.costCoveragePercent.toFixed(1)}%`}</s-text>
          <s-text>Expenses included in this period: {data.expenseCount}</s-text>
          <s-text>Webhook sync jobs waiting: {data.syncQueue.pending ?? 0}</s-text>
          <s-text>Webhook sync jobs failed: {data.syncQueue.failed ?? 0}</s-text>
        </s-stack>
      </s-section>
      <s-section heading="Profit Truth Score">
        <s-heading>{data.profitDataQuality.score}/100 · {data.profitDataQuality.scoreLabel}</s-heading>
        <s-paragraph>This is a transparent source-coverage index, not an accounting accuracy score. Product-cost coverage contributes 65 points, refund completeness 15, order-limit status 10 and the presence of recorded expenses 10. Missing real-world costs can still change actual profit.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(3, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Product cost coverage</s-text><s-heading>{data.profitDataQuality.costCoveragePercent == null ? "—" : data.profitDataQuality.costCoveragePercent.toFixed(1) + "%"}</s-heading></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Refund data</s-text><s-heading>{data.refundDataIncomplete ? "Review" : "Loaded"}</s-heading></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Order coverage</s-text><s-heading>{data.reachedSafetyLimit ? "Capped" : "Within limit"}</s-heading></s-box></s-grid-item>
        </s-grid>
        {data.profitDataQuality.issues.map((issue: string) => <s-banner key={issue} tone="warning">{issue}</s-banner>)}
      </s-section>
      <s-section heading="Real-time Margin Guard">
        <s-paragraph>Rule-based review signals from the selected reporting window. These do not change prices, pause campaigns or modify orders.</s-paragraph>
        <s-grid gridTemplateColumns="repeat(3, minmax(0, 1fr))" gap="base">
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Orders below zero contribution</s-text><s-heading>{lossMakingOrders.length}</s-heading><s-text color="subdued">{money(negativeOrderContribution, data.currency)} combined estimated loss</s-text></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Products below 10% margin</s-text><s-heading>{allProfitLeakProducts.filter((p: DashboardProductRow) => p.netMargin != null && p.netMargin >= 0 && p.netMargin < 10).length}</s-heading></s-box></s-grid-item>
          <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Products with missing costs</s-text><s-heading>{incompleteProductCosts}</s-heading></s-box></s-grid-item>
        </s-grid>
        <s-button href="/app/profit-orders">Review order-level margin</s-button>
        <s-button href="/app/products">Review product margins</s-button>
      </s-section>
      <s-section heading="Profit Evidence Ledger">
        <s-paragraph>Trace estimated order contribution to the loaded Shopify order, captured product costs, linked shipping expenses, allocated advertising and payment fees. Open the ledger to inspect source rows and recorded expenses.</s-paragraph>
        <s-button href="/app/evidence-ledger">Open Profit Evidence Ledger</s-button>
      </s-section>
      <s-section heading="AI Decision Memory">
        <s-paragraph>Review proposed and approved operator actions, then record what happened. Merchant notes are stored with the action; ProfitPilot does not claim an action caused a result.</s-paragraph>
        <s-button href="/app/decision-memory">Open AI Decision Memory</s-button>
      </s-section>
      <s-section heading="Cash Conversion Intelligence">
        <s-paragraph>Review expected settlements, open purchase-order commitments and recorded expense run-rate in the existing 30-day cash-flow outlook. It is a directional movement estimate, not a live bank balance.</s-paragraph>
        <s-button href="/app/forecast">Open cash-flow and conversion outlook</s-button>
        <s-button href="/app/operations-intelligence">Review payouts, inventory and supplier commitments</s-button>
      </s-section>
      <s-section heading="Expense breakdown">
        {data.expenseBreakdown.length === 0 ? <s-paragraph>Add expenses to see where your money is going.</s-paragraph> : <s-table><s-table-header-row><s-table-header listSlot="primary">Category</s-table-header><s-table-header>Amount</s-table-header></s-table-header-row><s-table-body>{data.expenseBreakdown.map((item: {category: string; amount: number}) => <s-table-row key={item.category}><s-table-cell>{item.category}</s-table-cell><s-table-cell>{money(item.amount, data.currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table>}
      </s-section>
      {(data.missingCostLines > 0 || data.reachedSafetyLimit) && <s-section><s-banner tone="warning" heading="Profit data is incomplete">{data.missingCostLines > 0 ? `${data.missingCostLines} order line(s) are missing product costs. ` : ""}{data.reachedSafetyLimit ? "The dashboard reached its 10,000-order safety limit; background syncing is needed for larger stores." : ""}</s-banner></s-section>}
      <s-section slot="aside" heading="Improve accuracy"><s-unordered-list><s-list-item>Enter accurate unit costs for every product in Shopify.</s-list-item><s-list-item>Record actual carrier charges and payment processing fees under Expenses; customer-paid shipping is not the same as carrier cost.</s-list-item><s-list-item>Use the Shipping and Payment fees expense categories for these costs.</s-list-item><s-list-item>Connect Meta Ads and sync ad-level spend; product allocations remain blended until reliable SKU-level attribution is available.</s-list-item><s-list-item>Review the estimate; it is not a reconciled accounting statement.</s-list-item></s-unordered-list></s-section>
    </s-page>
  );
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
