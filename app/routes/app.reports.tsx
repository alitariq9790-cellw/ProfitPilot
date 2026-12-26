import type { ActionFunctionArgs, HeadersFunction, LoaderFunctionArgs } from "react-router";
import { Form, useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import { getProfitSnapshot } from "../lib/profit.server";

const validRanges = ["7", "30", "90", "365"] as const;
type Range = typeof validRanges[number];
function rangeFrom(value: FormDataEntryValue | string | null): Range {
  const text = String(value ?? "30");
  return (validRanges as readonly string[]).includes(text) ? text as Range : "30";
}
function csvCell(value: unknown): string {
  let text = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  // Prevent spreadsheet formula injection in exported merchant-controlled text.
  if (/^[=+@\\-\\t\\r]/.test(text)) text = "'" + text;
  return '"' + text.replace(/"/g, '""') + '"';
}
function csv(rows: unknown[][]) {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n") + "\r\n";
}

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const range = rangeFrom(url.searchParams.get("range"));
  const data = await getProfitSnapshot(admin, session.shop, range);
  return { ...data, shop: session.shop };
};

export const action = async ({ request }: ActionFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const form = await request.formData();
  const range = rangeFrom(form.get("range"));
  const data = await getProfitSnapshot(admin, session.shop, range);
  const rows: unknown[][] = [
    ["ProfitPilot profit and loss export"],
    ["Shop", session.shop],
    ["Period start", data.since.toISOString()],
    ["Period days", data.rangeDays],
    ["Currency", data.currency],
    [],
    ["PROFIT AND LOSS", "Amount", "Currency", "Notes"],
    ["Product revenue", data.revenue, data.currency, "Net product revenue after recorded product refunds"],
    ["Shipping revenue", data.shippingRevenue, data.currency, "Shipping collected from customers, less refunded shipping"],
    ["Cost of goods sold", -data.cogs, data.currency, "Known Shopify unit costs only"],
    ["Recorded operating expenses", -data.expenseTotal, data.currency, "Manual expenses and synced Meta spend where available"],
    ["Estimated profit", data.estimatedProfit, data.currency, "Management estimate; not a reconciled accounting statement"],
    ["Estimated profit margin", data.storeMargin, "%", "Estimated profit divided by product revenue"],
    ["Advertising spend", data.adSpend, data.currency, data.adSpendSource],
    ["Payment fees entered", data.currentPaymentFees, data.currency, "Only manually recorded expenses categorized as payment/processing/gateway"],
    ["Shipping costs entered", data.currentShippingFees, data.currency, "Only manually recorded expenses categorized as shipping/fulfillment"],
    [],
    ["DATA QUALITY", "Value"],
    ["Orders included", data.orderCount],
    ["Known COGS units", data.knownCostUnits],
    ["Units with missing COGS", data.missingCostUnits],
    ["Order lines with missing costs", data.missingCostLines],
    ["Refund reconciliation incomplete", data.refundDataIncomplete],
    ["Order safety limit reached", data.reachedSafetyLimit],
    ["Data quality assessment", data.profitDataQuality],
    [],
    ["EXPENSE BREAKDOWN", "Amount", "Currency"],
    ...data.expenseBreakdown.map((item: any) => [item.category, item.amount, data.currency]),
    [],
    ["PRODUCT PROFITABILITY", "Variant", "Units", "Net sales", "Known COGS", "Gross profit", "Allocated shipping revenue", "Allocated expenses", "Estimated net contribution", "Estimated net margin %", "Missing cost units", "Currency"],
    ...data.products.map((item: any) => [
      item.title, item.variantTitle, item.units, item.revenue, item.cost,
      item.missingCostUnits ? "" : item.profit, item.allocatedShippingRevenue,
      item.allocatedExpenses, item.netProfit, item.netMargin, item.missingCostUnits, data.currency,
    ]),
    [],
    ["ALERTS", "Severity", "Details"],
    ...data.alerts.map((item: any) => [item.title, item.severity, item.detail]),
    [],
    ["CALCULATION LIMITATIONS", data.productProfitMethod],
    ["Important", "Missing product costs are not assumed to be zero. Shipping carrier charges, payment processor fees and taxes are not automatically reconciled unless separately recorded or synced."],
  ];
  const filename = `profitpilot-pnl-${range}d-${new Date().toISOString().slice(0, 10)}.csv`;
  return new Response(csv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
};

function money(value: number, currency: string) {
  return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value);
}

export default function ProfitReports() {
  const data = useLoaderData<typeof loader>();
  return <s-page heading="Profit & loss reports">
    <s-section>
      <s-paragraph>Review a Shopify-backed profit and loss summary, product profitability, expense categories and data-quality warnings. Download the same report as a spreadsheet-friendly CSV.</s-paragraph>
      <s-stack direction="inline" gap="small">
        {validRanges.map((range) => <s-button key={range} href={`/app/reports?range=${range}`} variant={data.rangeDays === Number(range) ? "primary" : "secondary"}>{range === "365" ? "12 months" : `${range} days`}</s-button>)}
      </s-stack>
    </s-section>
    <s-section heading={`Profit & loss · last ${data.rangeDays} days`}>
      <s-grid gridTemplateColumns="repeat(2,minmax(0,1fr))" gap="base">
        <s-grid-item><s-section heading="Product revenue"><s-heading>{money(data.revenue, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Shipping revenue"><s-heading>{money(data.shippingRevenue, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Known COGS"><s-heading>{money(data.cogs, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Recorded expenses"><s-heading>{money(data.expenseTotal, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated profit"><s-heading>{money(data.estimatedProfit, data.currency)}</s-heading></s-section></s-grid-item>
        <s-grid-item><s-section heading="Estimated margin"><s-heading>{data.storeMargin.toFixed(1)}%</s-heading></s-section></s-grid-item>
      </s-grid>
      <Form method="post">
        <input type="hidden" name="range" value={String(data.rangeDays)} />
        <s-button variant="primary" type="submit">Download full CSV report</s-button>
      </Form>
    </s-section>
    <s-section heading="Expense breakdown">
      {data.expenseBreakdown.length ? <s-table><s-table-header-row><s-table-header>Category</s-table-header><s-table-header>Amount</s-table-header></s-table-header-row><s-table-body>{data.expenseBreakdown.map((item: any) => <s-table-row key={item.category}><s-table-cell>{item.category}</s-table-cell><s-table-cell>{money(item.amount, data.currency)}</s-table-cell></s-table-row>)}</s-table-body></s-table> : <s-paragraph>No expenses are recorded for this period.</s-paragraph>}
    </s-section>
    <s-section heading="Data quality">
      <s-paragraph>{data.orderCount} orders · {data.knownCostUnits} units with known costs · {data.missingCostUnits} units with missing costs.</s-paragraph>
      <s-paragraph>Payment fees entered: {money(data.currentPaymentFees, data.currency)} · Shipping costs entered: {money(data.currentShippingFees, data.currency)}.</s-paragraph>
      {data.alerts.map((alert: any, index: number) => <s-banner key={index} tone={alert.severity === "critical" ? "critical" : "warning"} heading={alert.title}>{alert.detail}</s-banner>)}
      <s-banner tone="info" heading="Profit is an estimate">{data.productProfitMethod} Taxes, carrier charges and payment processor fees are not fully reconciled automatically yet. This report must not be treated as audited accounts.</s-banner>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
