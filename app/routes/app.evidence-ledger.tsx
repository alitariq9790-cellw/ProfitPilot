import type { HeadersFunction, LoaderFunctionArgs } from "react-router";
import { useLoaderData } from "react-router";
import { authenticate } from "../shopify.server";
import { boundary } from "@shopify/shopify-app-react-router/server";
import prisma from "../db.server";
import { getProfitSnapshot } from "../lib/profit.server";

export const loader = async ({ request }: LoaderFunctionArgs) => {
  const { admin, session } = await authenticate.admin(request);
  const url = new URL(request.url);
  const daysRaw = Number(url.searchParams.get("days") || 30);
  const days = [7, 30, 90, 365].includes(daysRaw) ? daysRaw : 30;
  const since = new Date(Date.now() - days * 86400000);
  const [snapshot, expenses, shipments] = await Promise.all([
    getProfitSnapshot(admin, session.shop, String(days) as "7" | "30" | "90" | "365"),
    prisma.expense.findMany({ where: { shop: session.shop, incurredAt: { gte: since } }, orderBy: { incurredAt: "desc" }, take: 500 }),
    prisma.shippingShipment.findMany({ where: { shop: session.shop, orderId: { not: null }, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: 300, select: { id: true, orderId: true, orderName: true, amount: true, currency: true, provider: true, status: true, trackingCode: true, createdAt: true } }),
  ]);
  return { shop: session.shop, days, currency: snapshot.currency, orders: snapshot.orderContributions, expenses, shipments, totals: { revenue: snapshot.revenue, cogs: snapshot.cogs, adSpend: snapshot.adSpend, expenseTotal: snapshot.expenseTotal, profit: snapshot.estimatedProfit, missingCostLines: snapshot.missingCostLines } };
};

const money = (value: number, currency: string) => {
  try { return new Intl.NumberFormat("en-US", { style: "currency", currency, maximumFractionDigits: 2 }).format(value); }
  catch { return value.toFixed(2) + " " + currency; }
};

export default function ProfitEvidenceLedger() {
  const data = useLoaderData<typeof loader>();
  return <s-page heading="Profit Evidence Ledger">
    <s-section>
      <s-paragraph>Source-linked review of the current {data.days}-day profit estimate for {data.shop}. Values are shown in {data.currency}; no cross-currency conversion is applied.</s-paragraph>
      <s-stack direction="inline" gap="small">
        <s-button href="/app/evidence-ledger?days=7" variant={data.days === 7 ? "primary" : "secondary"}>7 days</s-button>
        <s-button href="/app/evidence-ledger?days=30" variant={data.days === 30 ? "primary" : "secondary"}>30 days</s-button>
        <s-button href="/app/evidence-ledger?days=90" variant={data.days === 90 ? "primary" : "secondary"}>90 days</s-button>
        <s-button href="/app/evidence-ledger?days=365" variant={data.days === 365 ? "primary" : "secondary"}>12 months</s-button>
      </s-stack>
      <s-grid gridTemplateColumns="repeat(3,minmax(0,1fr))" gap="base">
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Net product sales</s-text><s-heading>{money(data.totals.revenue,data.currency)}</s-heading></s-box></s-grid-item>
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Known product costs</s-text><s-heading>{money(data.totals.cogs,data.currency)}</s-heading></s-box></s-grid-item>
        <s-grid-item><s-box border="base" borderRadius="base" padding="base"><s-text color="subdued">Estimated profit</s-text><s-heading>{money(data.totals.profit,data.currency)}</s-heading></s-box></s-grid-item>
      </s-grid>
      {data.totals.missingCostLines > 0 && <s-banner tone="warning">{data.totals.missingCostLines} order lines are missing known product costs; affected order contribution is not fully costed.</s-banner>}
    </s-section>
    <s-section heading="Order contribution evidence">
      <s-paragraph>Each row is derived from the Shopify order and the cost-allocation method shown below. Advertising and unlinked payment fees are allocated by net product revenue; general unlinked overhead is excluded.</s-paragraph>
      {data.orders.length === 0 ? <s-banner tone="info">No orders are available in this period.</s-banner> : <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Shopify order</s-table-header><s-table-header>Net sales + shipping</s-table-header><s-table-header>COGS</s-table-header><s-table-header>Shipping cost</s-table-header><s-table-header>Ad allocation</s-table-header><s-table-header>Payment fees</s-table-header><s-table-header>Contribution</s-table-header><s-table-header>Cost evidence</s-table-header></s-table-header-row>
        <s-table-body>{data.orders.map((o: any) => <s-table-row key={o.id}>
          <s-table-cell><s-stack direction="block" gap="none"><s-text>{o.name}</s-text><s-text color="subdued">{new Date(o.createdAt).toLocaleDateString()}</s-text></s-stack></s-table-cell>
          <s-table-cell>{money(o.revenue+o.shippingRevenue,data.currency)}</s-table-cell>
          <s-table-cell>{o.costComplete?money(o.cogs,data.currency):"Incomplete · "+o.missingCostUnits+" units"}</s-table-cell>
          <s-table-cell>{money(o.linkedShippingCost,data.currency)}</s-table-cell>
          <s-table-cell>{money(o.allocatedAdvertising,data.currency)}</s-table-cell>
          <s-table-cell>{money(o.directPaymentFees+o.allocatedPaymentFees,data.currency)}</s-table-cell>
          <s-table-cell>{money(o.contribution,data.currency)}</s-table-cell>
          <s-table-cell>{o.costComplete?"Captured line costs":"Missing cost data"}</s-table-cell>
        </s-table-row>)}</s-table-body>
      </s-table>}
    </s-section>
    <s-section heading="Recorded expense evidence">
      <s-paragraph>These are expense records entered or synced into ProfitPilot. A row is not proof that every invoice or bank debit has been imported.</s-paragraph>
      {data.expenses.length === 0 ? <s-banner tone="info">No expenses recorded in this period.</s-banner> : <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Date</s-table-header><s-table-header>Category</s-table-header><s-table-header>Description</s-table-header><s-table-header>Order / tracking reference</s-table-header><s-table-header>Amount</s-table-header></s-table-header-row>
        <s-table-body>{data.expenses.map((e: any) => <s-table-row key={e.id}><s-table-cell>{new Date(e.incurredAt).toLocaleDateString()}</s-table-cell><s-table-cell>{e.category}</s-table-cell><s-table-cell>{e.description}</s-table-cell><s-table-cell>{e.orderName || e.orderId || e.trackingCode || "—"}</s-table-cell><s-table-cell>{money(e.amount,e.currencyCode || data.currency)} {e.currencyCode && e.currencyCode !== data.currency ? " · excluded from store-currency profit" : ""}</s-table-cell></s-table-row>)}</s-table-body>
      </s-table>}
    </s-section>
    <s-section heading="Shipping shipment evidence">
      {data.shipments.length === 0 ? <s-banner tone="info">No linked shipping shipments were recorded in this period.</s-banner> : <s-table>
        <s-table-header-row><s-table-header listSlot="primary">Order</s-table-header><s-table-header>Provider</s-table-header><s-table-header>Shipment status</s-table-header><s-table-header>Tracking</s-table-header><s-table-header>Recorded amount</s-table-header><s-table-header>Created</s-table-header></s-table-header-row>
        <s-table-body>{data.shipments.map((s: any) => <s-table-row key={s.id}><s-table-cell>{s.orderName || s.orderId}</s-table-cell><s-table-cell>{s.provider}</s-table-cell><s-table-cell>{s.status}</s-table-cell><s-table-cell>{s.trackingCode || "—"}</s-table-cell><s-table-cell>{s.amount == null ? "—" : money(s.amount,s.currency || data.currency)}</s-table-cell><s-table-cell>{new Date(s.createdAt).toLocaleDateString()}</s-table-cell></s-table-row>)}</s-table-body>
      </s-table>}
    </s-section>
    <s-section slot="aside" heading="How to read this ledger">
      <s-paragraph>Shopify supplies order sales and line items. Product costs are first-captured snapshots and may be first-seen backfills, not verified historical purchase invoices. Shipping, advertising and payment allocations are estimates where linked source records are unavailable. Use Expenses and Operations to reconcile invoices, payouts and bank transactions.</s-paragraph>
      <s-button href="/app/operations">Open financial operations</s-button>
      <s-button href="/app/forecast">Open cash-flow outlook</s-button>
    </s-section>
  </s-page>;
}
export const headers: HeadersFunction = (args) => boundary.headers(args);
